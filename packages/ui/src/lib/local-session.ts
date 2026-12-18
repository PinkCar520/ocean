import type { DiffCardData } from './diff-card';

/**
 * Desktop local session wiring (unified entry phase two): types and pure
 * logic for running a conversation on the local Core runtime through the
 * Desktop bridge, plus the metadata-only audit batch reported back to
 * the Gateway when a run ends. Message text and tool input never enter
 * the audit batch.
 */

export interface LocalSandboxStatus {
  enabled: boolean;
  platform: 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown';
  available: boolean;
  reason?: string;
}

export interface LocalWorktreeInfo {
  name: string;
  path: string;
  branch: string;
  created: boolean;
}

export interface LocalWorktreeEntry {
  name: string;
  path: string;
  branch: string | null;
  dirty: boolean;
}

export type LocalClassifierOutcome =
  | 'allow' | 'block' | 'fallback-ask'
  | 'shadow-allow' | 'shadow-block' | 'shadow-fallback';

export type LocalChatEvent =
  | {
      type: 'started';
      model: { id: string; provider: string };
      priceTier: 'peak' | 'offPeak';
      classifier: { wired: true; triggered: boolean };
      tools: string[];
      sandbox: LocalSandboxStatus;
      permissionMode?: 'manual' | 'auto';
      worktree?: LocalWorktreeInfo;
    }
  | { type: 'text'; delta: string }
  | {
      type: 'tool';
      name: string;
      phase: 'call' | 'result';
      toolCallId?: string;
      ok?: boolean;
      structuredDiff?: unknown;
      path?: string;
    }
  | { type: 'approval-request'; approvalId: string; toolName: string; input: unknown }
  | {
      type: 'classifier';
      record: {
        toolName: string;
        outcome: LocalClassifierOutcome;
        reason: string;
        model?: string;
        latencyMs: number;
        paused: boolean;
        consecutiveBlocks: number;
        totalBlocks: number;
        stage?: 1 | 2;
      };
    }
  | { type: 'completed'; text: string; model: { id: string; provider: string }; priceTier: 'peak' | 'offPeak' }
  | { type: 'error'; message: string };

export interface LocalSessionBridge {
  localChat: (request: {
    requestId: string;
    prompt: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    sessionId?: string;
    workspace?: string;
    permissionMode?: 'manual' | 'auto';
    /** Isolate in a managed git worktree; default off. */
    worktree?: boolean;
  }) => Promise<void>;
  cancelLocalChat: (requestId: string) => Promise<void>;
  respondLocalApproval: (
    requestId: string, approvalId: string, approved: boolean,
  ) => Promise<boolean>;
  onLocalChatEvent: (
    listener: (payload: { requestId: string; event: LocalChatEvent }) => void,
  ) => () => void;
  /** Manual worktree cleanup; absent on hosts without worktree support. */
  listLocalWorktrees?: (workspacePath: string) => Promise<LocalWorktreeEntry[]>;
  removeLocalWorktree?: (
    workspacePath: string, name: string,
  ) => Promise<{ name: string; branch: string | null }>;
}

export interface LocalToolActivity {
  toolCallId: string;
  name: string;
  ok?: boolean;
  path?: string;
  card?: DiffCardData;
}

export interface LocalApprovalAsk {
  approvalId: string;
  toolName: string;
  input: unknown;
}

export interface LocalRunState {
  status: 'idle' | 'running' | 'completed' | 'error';
  text: string;
  model?: { id: string; provider: string };
  priceTier?: 'peak' | 'offPeak';
  permissionMode?: 'manual' | 'auto';
  worktree?: LocalWorktreeInfo;
  sandbox?: LocalSandboxStatus;
  toolCount: number;
  tools: LocalToolActivity[];
  approvals: LocalApprovalAsk[];
  classifierOutcomes: Array<{ toolName: string; outcome: LocalClassifierOutcome }>;
  error?: string;
}

export const initialLocalRunState: LocalRunState = {
  status: 'idle', text: '', toolCount: 0, tools: [], approvals: [],
  classifierOutcomes: [],
};

/** Fold one host event into panel state. Pure; approvals stay pending
 * until the user answers (the host denies on timeout). */
export function applyLocalEvent(state: LocalRunState, event: LocalChatEvent): LocalRunState {
  switch (event.type) {
    case 'started':
      return {
        ...initialLocalRunState, status: 'running',
        model: event.model, priceTier: event.priceTier,
        permissionMode: event.permissionMode, sandbox: event.sandbox,
        worktree: event.worktree,
        toolCount: event.tools.length,
      };
    case 'text':
      return { ...state, text: state.text + event.delta };
    case 'tool': {
      if (event.phase === 'call') {
        return { ...state, tools: [...state.tools, {
          toolCallId: event.toolCallId ?? `${event.name}-${state.tools.length}`,
          name: event.name,
        }] };
      }
      const card = diffCardFromStructuredDiff(event.path, event.structuredDiff);
      let matched = false;
      const tools = state.tools.map((tool) => {
        if (!matched && tool.ok === undefined
          && (event.toolCallId ? tool.toolCallId === event.toolCallId : tool.name === event.name)) {
          matched = true;
          return { ...tool, ok: event.ok === true, path: event.path, card: card ?? undefined };
        }
        return tool;
      });
      return { ...state, tools: matched ? tools : [...tools, {
        toolCallId: event.toolCallId ?? `${event.name}-${tools.length}`,
        name: event.name, ok: event.ok === true, path: event.path,
        card: card ?? undefined,
      }] };
    }
    case 'approval-request':
      return { ...state, approvals: [...state.approvals, {
        approvalId: event.approvalId, toolName: event.toolName, input: event.input,
      }] };
    case 'classifier':
      return { ...state, classifierOutcomes: [...state.classifierOutcomes, {
        toolName: event.record.toolName, outcome: event.record.outcome,
      }] };
    case 'completed':
      return { ...state, status: 'completed', text: event.text || state.text,
        model: event.model, priceTier: event.priceTier, approvals: [] };
    case 'error':
      return { ...state, status: 'error', error: event.message, approvals: [] };
  }
}

export function answerApproval(state: LocalRunState, approvalId: string): LocalRunState {
  return { ...state, approvals: state.approvals.filter((a) => a.approvalId !== approvalId) };
}

interface StructuredDiffRow {
  kind: 'context' | 'addition' | 'deletion';
  oldLine?: number;
  newLine?: number;
  text: string;
}

/** Local write-tool structured diff rows to the shared diff-card shape.
 * No diffId: local cards are review display only, revert is not wired. */
export function diffCardFromStructuredDiff(
  path: string | undefined, structuredDiff: unknown,
): DiffCardData | null {
  if (!structuredDiff || typeof structuredDiff !== 'object') return null;
  const diff = structuredDiff as {
    status?: unknown; rows?: unknown; added?: unknown; removed?: unknown; omitted?: unknown;
  };
  if (diff.status !== 'ready' || !Array.isArray(diff.rows)) return null;
  const rows = diff.rows.filter((row): row is StructuredDiffRow => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return (r.kind === 'context' || r.kind === 'addition' || r.kind === 'deletion')
      && typeof r.text === 'string';
  });
  const additions = typeof diff.added === 'number' ? diff.added
    : rows.filter((r) => r.kind === 'addition').length;
  const deletions = typeof diff.removed === 'number' ? diff.removed
    : rows.filter((r) => r.kind === 'deletion').length;
  return {
    files: [{
      path: path && path.length > 0 ? path : 'local file',
      status: 'modified',
      additions,
      deletions,
      hunks: rows.length > 0 ? [{
        header: '',
        lines: rows.map((row) => ({
          lineNumber: row.newLine ?? row.oldLine ?? 0,
          type: row.kind,
          content: row.text,
        })),
      }] : [],
      truncated: typeof diff.omitted === 'number' && diff.omitted > 0,
    }],
    totalAdditions: additions,
    totalDeletions: deletions,
    truncated: typeof diff.omitted === 'number' && diff.omitted > 0,
  } as DiffCardData;
}

export interface LocalAuditEvent {
  kind: 'run-started' | 'tool' | 'classifier' | 'approval' | 'run-completed' | 'run-error';
  [key: string]: unknown;
}

/** Host events to the Gateway audit batch. Whitelist by construction:
 * prompt, reply text, tool input and file paths never leave Desktop. */
export function localAuditEvents(
  events: LocalChatEvent[],
  approvalAnswers: Array<{ toolName: string; approved: boolean }>,
): LocalAuditEvent[] {
  const batch: LocalAuditEvent[] = [];
  for (const event of events) {
    if (event.type === 'started') {
      batch.push({ kind: 'run-started', model: event.model.id,
        priceTier: event.priceTier, permissionMode: event.permissionMode,
        sandboxAvailable: event.sandbox.available, toolCount: event.tools.length,
        worktree: event.worktree !== undefined });
    } else if (event.type === 'tool' && event.phase === 'result') {
      batch.push({ kind: 'tool', toolName: event.name, ok: event.ok === true });
    } else if (event.type === 'classifier') {
      const r = event.record;
      batch.push({ kind: 'classifier', toolName: r.toolName, outcome: r.outcome,
        reason: r.reason.slice(0, 500), model: r.model, latencyMs: r.latencyMs,
        stage: r.stage, paused: r.paused,
        consecutiveBlocks: r.consecutiveBlocks, totalBlocks: r.totalBlocks });
    } else if (event.type === 'completed') {
      batch.push({ kind: 'run-completed', model: event.model.id, priceTier: event.priceTier });
    } else if (event.type === 'error') {
      batch.push({ kind: 'run-error' });
    }
  }
  for (const answer of approvalAnswers) {
    batch.push({ kind: 'approval', toolName: answer.toolName, approved: answer.approved });
  }
  return batch.slice(0, 100);
}

export const LOCAL_AUDIT_PATH = '/api/audit/local-run';
