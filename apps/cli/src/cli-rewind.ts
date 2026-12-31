import { homedir } from 'node:os';
import * as path from 'node:path';
import type { ModelMessage } from 'ai';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import {
  LocalRewind,
  REWIND_SCOPE_NOTE,
  type RewindList,
  type RewindMode,
  type RewindPreview,
  type RewindResult,
} from './local-rewind.js';
import type { SessionStore, StoredSession } from './utils/session-store.js';

/**
 * CLI rewind wiring (issue 4): the same LocalRewind engine Desktop uses,
 * fed by the CLI's own turn loop. Capture is strict Anthropic scope —
 * only main-session file-tool checkpoints are linked; shell use is
 * marked so the menu states shell changes are not rewound. Capture
 * failures surface as warnings, never silently.
 */

export function createCliRewind(input: {
  userId: string;
  workspace: string;
  home?: string;
  /** Session additional roots the writes ran under. */
  additionalDirectories?: readonly string[];
}): LocalRewind {
  const home = input.home ?? homedir();
  const store = new LocalRewind(home, input.userId);
  try {
    const policy = new PermissionPolicy(input.workspace, home, {
      additionalDirectories: [...(input.additionalDirectories ?? [])],
    });
    const settings = policy.getRewindSettings();
    store.configure({
      enabled: settings.enabled,
      retentionDays: settings.retentionDays,
    });
    // Live re-read on every verification: a revoked exact grant or
    // additional directory stops authorizing immediately.
    const livePolicy = () => new PermissionPolicy(input.workspace, home, {
      additionalDirectories: [...(input.additionalDirectories ?? [])],
    });
    store.setWorkspaceAuthorization(input.workspace, {
      additionalWorkingRoots: () => [
        ...livePolicy().getAdditionalWorkingDirectories().keys(),
      ],
      authorizeExternalEdit: (_lexical, resolved) => {
        const current = livePolicy();
        return ['file_write', 'file_edit', 'file_patch', 'NotebookEdit']
          .some(tool => current.allowsExternalEdit(
            tool, resolved, input.workspace));
      },
    });
  } catch { /* invalid settings deny tools elsewhere; keep defaults */ }
  return store;
}

/** Localized checkpoint-capture banner, same wording as the
 * approval surfaces; status is partial or failed. */
export function checkpointCaptureWarning(
  turnIndex: number,
  status: string,
  locale: string = process.env.LC_ALL ?? process.env.LANG ?? '',
): string {
  const zh = /^zh(?:[-_.;]|$)/i.test(locale.trim());
  const partial = status === 'partial';
  return zh
    ? `⚠ 检查点记录失败：第 ${turnIndex + 1} 回合${partial ? '部分记录' : '记录失败'}，该回合可能无法恢复代码。`
    : `⚠ Checkpoint capture failed: turn ${turnIndex + 1} is ${partial ? 'partially recorded' : 'not recorded'}; its code may not be restorable.`;
}

/** Single-line banner sink for line-oriented surfaces (readline and
 * print hosts), which cannot update a printed line in place: the
 * latest status is held and printed exactly once on flush, so one
 * turn produces one banner carrying its final status instead of a
 * repeated line per failure. */
export function createCheckpointBannerSink(
  write: (message: string) => void,
): { onWarning: (message: string) => void; flush: () => void } {
  let latest: string | undefined;
  let printed: string | undefined;
  return {
    onWarning: message => { latest = message; },
    flush: () => {
      if (latest !== undefined && latest !== printed) {
        printed = latest;
        write(latest);
      }
    },
  };
}

export interface CliTurnCapture {
  onToolCall(name: string, toolInput: unknown, toolCallId?: string): void;
  onToolResult(name: string, toolResult: unknown, toolCallId?: string): void;
  /** Await pending checkpoint records; warnings fire before this resolves. */
  finish(): Promise<void>;
}

/**
 * Begin checkpoint capture for one CLI turn (plus any queued mid-turn
 * prompts, which get no checkpoint and are marked No code restore).
 */
export async function beginCliTurnCapture(input: {
  store: LocalRewind;
  sessionId: string;
  workspace: string;
  turnIndex: number;
  prompt: string;
  followingPrompts?: readonly string[];
  onWarning: (message: string) => void;
}): Promise<CliTurnCapture> {
  const { store, sessionId, workspace, turnIndex } = input;
  // One banner per turn, localized, no raw error or internal path
  // (docs/specs/permissions-and-approval.md); a later failure outcome re-emits only when
  // the status actually changes, so the surface updates the same
  // banner's status in place instead of repeating it.
  let warnedStatus: string | undefined;
  const warn = (status: string, _error?: string) => {
    if (status === 'captured' || status === warnedStatus) return;
    warnedStatus = status;
    input.onWarning(checkpointCaptureWarning(turnIndex, status));
  };
  const begun = await store.beginTurn({
    sessionId,
    workspace,
    effectiveWorkspace: workspace,
    turnIndex,
    prompt: input.prompt,
  });
  warn(begun.status, begun.error);
  const following = input.followingPrompts ?? [];
  for (let i = 0; i < following.length; i++) {
    await store.beginTurn({
      sessionId,
      workspace,
      effectiveWorkspace: workspace,
      turnIndex: turnIndex + 1 + i,
      prompt: following[i],
      noCheckpointReason: 'Queued mid-turn prompt has no checkpoint; '
        + 'No code restore for this prompt.',
    });
  }
  const toolPaths = new Map<string, string>();
  const pending: Promise<unknown>[] = [];
  return {
    onToolCall(name, toolInput, toolCallId) {
      const rawPath = (toolInput as { path?: unknown; file_path?: unknown } | null)?.path
        ?? (toolInput as { file_path?: unknown } | null)?.file_path;
      if (toolCallId && typeof rawPath === 'string') {
        toolPaths.set(toolCallId, path.isAbsolute(rawPath)
          ? path.relative(workspace, rawPath) : rawPath);
      }
      if (name === 'bash' || name === 'powershell') {
        pending.push(store.markShellUsed({ sessionId, workspace, turnIndex }));
      }
    },
    onToolResult(_name, toolResult, toolCallId) {
      const rawCheckpointId = (toolResult as {
        data?: { checkpointId?: unknown };
      } | null)?.data?.checkpointId;
      const checkpointId = typeof rawCheckpointId === 'string'
        && /^[a-f0-9-]{36}$/.test(rawCheckpointId) ? rawCheckpointId : undefined;
      if (!checkpointId) return;
      pending.push(store.recordCheckpoint({
        sessionId,
        workspace,
        turnIndex,
        checkpointId,
        filePath: toolCallId ? toolPaths.get(toolCallId) : undefined,
      }).then(outcome => warn(outcome.status, outcome.error))
        .catch(error => warn('failed',
          `Checkpoint could not be recorded: ${
            error instanceof Error ? error.message : String(error)}`)));
    },
    async finish() {
      await Promise.all(pending);
    },
  };
}

export interface ParsedRewindCommand {
  /** 1-based turn number as shown in the list; undefined = list. */
  turn?: number;
  mode: RewindMode;
  confirm: boolean;
}

/** `/rewind [turn] [both|code|conversation] [confirm]` (alias /undo). */
export function parseRewindCommand(args: string): ParsedRewindCommand {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const parsed: ParsedRewindCommand = { mode: 'both', confirm: false };
  for (const token of tokens) {
    if (/^\d+$/.test(token) && parsed.turn === undefined) {
      parsed.turn = Number(token);
    } else if (token === 'both' || token === 'code' || token === 'conversation') {
      parsed.mode = token;
    } else if (token === 'confirm' || token === '--yes') {
      parsed.confirm = true;
    } else {
      throw new Error(
        `Unknown /rewind argument: ${token}. `
        + 'Usage: /rewind [turn] [both|code|conversation] [confirm]');
    }
  }
  if (parsed.turn !== undefined && parsed.turn < 1) {
    throw new Error('Turn numbers start at 1; run /rewind to list turns.');
  }
  return parsed;
}

export function formatRewindList(list: RewindList): string {
  const lines = ['Rewind checkpoints (by prompt):'];
  if (list.turns.length === 0) {
    lines.push('  (no checkpointed turns in this session)');
  }
  for (const turn of list.turns) {
    const marks: string[] = [];
    if (turn.expired) marks.push('expired — No code restore');
    else if (turn.captureStatus === 'failed') {
      marks.push(`No code restore: ${turn.captureError ?? 'capture failed'}`);
    } else if (turn.captureStatus === 'partial') {
      marks.push(`partial capture: ${turn.captureError ?? 'some edits untracked'}`);
    }
    if (turn.shellUsed) marks.push('shell used — shell changes not tracked');
    const files = turn.files.length > 0
      ? ` [${turn.files.join(', ')}]` : ' [no file edits]';
    lines.push(
      `  ${turn.turnIndex + 1}. ${turn.promptPreview || '(prompt not recorded)'}`
      + files
      + (marks.length > 0 ? ` — ${marks.join('; ')}` : ''));
  }
  if (list.fork) {
    lines.push(`  (forked at turn ${list.fork.turnIndex + 1})`);
  }
  lines.push(list.scopeNote);
  lines.push(
    `Retention: newest ${list.limits.maxCheckpointsRetained} checkpoints, `
    + `${list.limits.retentionDays} days.`);
  lines.push('Preview: /rewind <turn> [both|code|conversation]; '
    + 'apply by adding confirm.');
  return lines.join('\n');
}

export function formatRewindPreview(
  turn: number, mode: RewindMode, preview: RewindPreview,
): string {
  const lines = [`Rewind to before turn ${turn} (${mode}):`];
  const section = (label: string, files: string[]) => {
    if (files.length > 0) lines.push(`  ${label}: ${files.join(', ')}`);
  };
  section('restore', preview.restore);
  section('delete (created since)', preview.remove);
  section('skip (already at target)', preview.skipped);
  for (const entry of preview.failed) {
    lines.push(`  cannot restore: ${entry.file} — ${entry.reason}`);
  }
  for (const file of preview.conflicts) {
    lines.push(`  conflict: ${file} — ${preview.conflictReasons[file] ?? ''}`);
  }
  for (const warning of preview.warnings) lines.push(`  ⚠ ${warning}`);
  lines.push(
    `  counts: restored ${preview.counts.restored}, `
    + `skipped ${preview.counts.skipped}, failed ${preview.counts.failed}`);
  lines.push(preview.scopeNote);
  if (preview.conflicts.length > 0 && mode !== 'conversation') {
    lines.push('Blocked by conflicts; nothing will be overwritten. '
      + 'Resolve them, pick an earlier turn, or use conversation mode.');
  } else {
    lines.push(`Apply with: /rewind ${turn} ${mode} confirm`);
  }
  return lines.join('\n');
}

export function formatRewindResult(
  turn: number, result: RewindResult,
): string {
  const lines: string[] = [];
  if (result.counts.restored === 0 && !result.conversationTruncated) {
    lines.push(
      `No files were restored (skipped ${result.counts.skipped}, `
      + `failed ${result.counts.failed}).`);
  } else {
    lines.push(
      `Rewound to before turn ${turn} (${result.mode}): `
      + `restored ${result.counts.restored}, `
      + `skipped ${result.counts.skipped}, `
      + `failed ${result.counts.failed}.`);
  }
  for (const entry of result.failed) {
    lines.push(`  cannot restore: ${entry.file} — ${entry.reason}`);
  }
  for (const warning of result.warnings) lines.push(`  ⚠ ${warning}`);
  lines.push(result.scopeNote);
  return lines.join('\n');
}

/** Message index where the 1-based user turn starts, or messages.length. */
export function retainedMessagesForTurn(
  messages: readonly ModelMessage[], turnIndex: number,
): number {
  let userTurns = 0;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role !== 'user') continue;
    if (userTurns === turnIndex) return i;
    userTurns++;
  }
  return messages.length;
}

export interface CliRewindCommandResult {
  message: string;
  /** Present when conversation was truncated; host refreshes its view. */
  session?: StoredSession;
}

/**
 * Shared /rewind handling for both CLI hosts. Conversation restore
 * truncates the stored session at the target prompt (existing session
 * store capability); code restore rolls back file-tool checkpoints.
 */
export async function runCliRewindCommand(input: {
  store: LocalRewind;
  sessionStore: SessionStore;
  workspace: string;
  sessionId: string;
  args: string;
}): Promise<CliRewindCommandResult> {
  const parsed = parseRewindCommand(input.args);
  if (parsed.turn === undefined) {
    const list = await input.store.list(input.sessionId, input.workspace);
    return { message: formatRewindList(list) };
  }
  const turnIndex = parsed.turn - 1;
  if (!parsed.confirm) {
    const preview = await input.store.previewTurn(
      input.sessionId, input.workspace, turnIndex);
    return { message: formatRewindPreview(parsed.turn, parsed.mode, preview) };
  }
  const session = await input.sessionStore.load(
    input.sessionId, input.workspace);
  const retained = retainedMessagesForTurn(session.messages, turnIndex);
  const result = await input.store.applyTurn({
    sessionId: input.sessionId,
    workspace: input.workspace,
    turnIndex,
    retainedTurns: retained,
    mode: parsed.mode,
  });
  let updated: StoredSession | undefined;
  if (result.conversationTruncated) {
    updated = await input.sessionStore.save(
      input.sessionId, input.workspace, session.messages.slice(0, retained));
  }
  return {
    message: formatRewindResult(parsed.turn, result),
    session: updated,
  };
}

export { REWIND_SCOPE_NOTE };
