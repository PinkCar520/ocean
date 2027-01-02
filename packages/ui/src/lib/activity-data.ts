/**
 * Pure derivations behind the activity panel sections (DESIGN.md
 * §5.1) and the side-chat surface: connector status from the Gateway
 * MCP server list, source files from this session's attachments and
 * tool file references, and the cloud side-chat stream parser.
 * No placeholder data: empty input derives an empty section.
 */

export interface ConnectorStatus {
  id?: string;
  name: string;
  status: string;
  enabled: boolean;
}

/** Parse GET /api/mcp-servers ({ success, data: [...] }). */
export function parseConnectors(payload: unknown): ConnectorStatus[] {
  const data = (payload as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const connectors: ConnectorStatus[] = [];
  for (const raw of data) {
    const server = raw as {
      id?: unknown; name?: unknown; status?: unknown; enabled?: unknown;
    };
    if (typeof server?.name !== 'string' || !server.name) continue;
    connectors.push({
      id: typeof server.id === 'string' ? server.id : undefined,
      name: server.name,
      status: typeof server.status === 'string' ? server.status : 'unknown',
      enabled: server.enabled !== false,
    });
  }
  return connectors.sort((a, b) =>
    Number(b.enabled) - Number(a.enabled)
    || a.name.localeCompare(b.name));
}

export interface SourceFile {
  name: string;
  kind: 'attachment' | 'tool';
}

interface MessageLike {
  experimental_attachments?: Array<{ name?: unknown }>;
  attachments?: Array<{ name?: unknown }>;
  parts?: Array<{ type?: unknown; name?: unknown; path?: unknown }>;
}

interface ToolLike {
  path?: string;
  card?: { files?: Array<{ path: string }> } | null;
}

/**
 * Source files for this session: files the user attached to messages
 * plus files tool calls referenced (read/edited paths). Deduped,
 * attachments first, capped so the panel stays a summary.
 */
export function deriveSources(
  messages: readonly MessageLike[],
  tools: readonly ToolLike[],
  limit = 20,
): SourceFile[] {
  const seen = new Set<string>();
  const sources: SourceFile[] = [];
  const add = (name: unknown, kind: SourceFile['kind']) => {
    if (typeof name !== 'string' || !name || seen.has(name)) return;
    seen.add(name);
    sources.push({ name, kind });
  };
  for (const message of messages) {
    for (const attachment of message.experimental_attachments
        ?? message.attachments ?? []) {
      add(attachment?.name, 'attachment');
    }
  }
  for (const tool of tools) {
    add(tool.path, 'tool');
    for (const file of tool.card?.files ?? []) add(file.path, 'tool');
  }
  return sources.slice(0, limit);
}

/** Side-chat list title: first user line, trimmed to one row. */
export function sideChatTitle(firstPrompt: string): string {
  const line = firstPrompt.trim().split('\n')[0]?.trim() ?? '';
  if (!line) return '';
  return line.length > 48 ? `${line.slice(0, 48)}…` : line;
}

export interface SideChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Ordered display parts for a stored rich turn
   *  (docs/specs/session-reliability.md §5); absent on plain turns. */
  parts?: import('./local-session').LocalTurnPart[];
  attachmentNames?: string[];
  /** Composer skill pick on this turn, so edit/retry resends in
   *  the side chat carry it like the main chat does. */
  skillName?: string;
  /** Failed assistant turn: the flow offers retry on it. */
  error?: string;
}

/**
 * One side chat (docs/specs/workspace-panels.md): an independent persisted session
 * owned by the main session. `id` is the tab/chat identity; for a
 * persisted chat it is the session id itself (cloud session row or
 * local session file). An empty draft has a client id and
 * `persisted: false` until its first question creates the session —
 * empty drafts never become session rows.
 */
export interface SideChat {
  /** Stable tab/chat identity across the draft-to-session step. */
  id: string;
  /** Persisted session id; null for a cloud draft not yet sent.
   *  Local drafts use their own id as the future session id. */
  sessionId: string | null;
  title: string;
  messages: SideChatMessage[];
  /** Local only: extra folders added through the "+" menu. */
  additionalDirectories: string[];
  persisted: boolean;
  /** Cloud only: messages load lazily on first open. */
  messagesLoaded: boolean;
  loadError?: string;
  /** A turn is streaming in this chat's tab; deletion waits. */
  running?: boolean;
}

export function newSideChatDraft(id: string): SideChat {
  return {
    id, sessionId: null, title: '', messages: [],
    additionalDirectories: [], persisted: false, messagesLoaded: true,
  };
}

/** The one reusable empty draft, if any: creating a side chat
 *  reuses it instead of stacking empty chats. A persisted chat with
 *  cleared messages is not a draft and is never reused. */
export function findEmptySideChatDraft(
  chats: readonly SideChat[],
): SideChat | undefined {
  return chats.find((chat) => !chat.persisted && chat.messages.length === 0);
}

/** Map stored session messages (cloud message rows) to side chat
 *  messages. Only user/assistant text turns restore; attachment
 *  names ride along. */
export function sideChatMessagesFromStored(
  rows: unknown,
): SideChatMessage[] {
  if (!Array.isArray(rows)) return [];
  const messages: SideChatMessage[] = [];
  for (const raw of rows) {
    const row = raw as {
      role?: unknown; content?: unknown;
      experimental_attachments?: unknown; attachments?: unknown;
      parts?: unknown;
    };
    if (row?.role !== 'user' && row?.role !== 'assistant') continue;
    let content = typeof row.content === 'string' ? row.content : '';
    if (!content && Array.isArray(row.parts)) {
      content = row.parts
        .filter((part): part is { type: 'text'; text: string } =>
          Boolean(part) && typeof part === 'object'
          && (part as { type?: unknown }).type === 'text'
          && typeof (part as { text?: unknown }).text === 'string')
        .map((part) => part.text)
        .join('');
    }
    const attachments = Array.isArray(row.experimental_attachments)
      ? row.experimental_attachments
      : Array.isArray(row.attachments) ? row.attachments : [];
    const attachmentNames = attachments
      .map((entry) => (entry as { name?: unknown })?.name)
      .filter((name): name is string =>
        typeof name === 'string' && name.length > 0);
    // The skill pick rides the stored parts; reload keeps it so
    // edit/retry resends with the original skill.
    const skillName = Array.isArray(row.parts)
      ? row.parts.flatMap((part) => {
          const entry = part as { type?: unknown; name?: unknown };
          return entry?.type === 'skill'
            && typeof entry.name === 'string' && entry.name
            ? [entry.name] : [];
        })[0]
      : undefined;
    messages.push({
      role: row.role,
      content,
      ...(attachmentNames.length ? { attachmentNames } : {}),
      ...(skillName ? { skillName } : {}),
    });
  }
  return messages;
}

import type { UIInquiryStep } from '../types/ui-protocol';

export interface SideChatApproval {
  id: string;
  runId: string;
  toolName: string;
  args: Record<string, unknown>;
  expiresAt?: number;
  rulePattern?: string;
  forcedConfirmation?: 'payment' | 'message';
}

export interface SideChatInquiry {
  runId: string;
  toolCallId: string;
  description?: string;
  inquiries: UIInquiryStep[];
  planReview?: { text: string; digest: string };
  interactionMode?: 'manual' | 'auto' | 'bypass';
}

/**
 * One chunk of the cloud chat UI-message stream (SSE `data:` lines).
 * Approval and inquiry chunks are system interactions: they parse
 * into the same shapes the main surface renders as approval /
 * inquiry cards, never dropped. A null data payload clears the
 * pending interaction (the run settled it).
 */
export function parseSideChatChunk(line: string): {
  textDelta?: string;
  toolName?: string;
  error?: string;
  approval?: SideChatApproval | null;
  inquiry?: SideChatInquiry | null;
} {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return {};
  const payload = trimmed.slice('data:'.length).trim();
  if (!payload || payload === '[DONE]') return {};
  let part: {
    type?: unknown; delta?: unknown; toolName?: unknown;
    errorText?: unknown; data?: unknown;
  };
  try {
    part = JSON.parse(payload) as typeof part;
  } catch {
    return {};
  }
  if (part.type === 'text-delta' && typeof part.delta === 'string') {
    return { textDelta: part.delta };
  }
  if ((part.type === 'tool-input-start'
      || part.type === 'tool-input-available')
      && typeof part.toolName === 'string') {
    return { toolName: part.toolName };
  }
  if (part.type === 'error' && typeof part.errorText === 'string') {
    return { error: part.errorText };
  }
  if (part.type === 'data-run-approval') {
    if (part.data === null || part.data === undefined) {
      return { approval: null };
    }
    const data = part.data as Partial<SideChatApproval>;
    if (typeof data.id === 'string' && typeof data.runId === 'string'
        && typeof data.toolName === 'string') {
      return {
        approval: {
          id: data.id,
          runId: data.runId,
          toolName: data.toolName,
          args: data.args && typeof data.args === 'object'
            ? data.args : {},
          ...(typeof data.expiresAt === 'number'
            ? { expiresAt: data.expiresAt } : {}),
          ...(typeof data.rulePattern === 'string'
            ? { rulePattern: data.rulePattern } : {}),
          ...(data.forcedConfirmation === 'payment'
            || data.forcedConfirmation === 'message'
            ? { forcedConfirmation: data.forcedConfirmation } : {}),
        },
      };
    }
    return {};
  }
  if (part.type === 'data-run-inquiry') {
    if (part.data === null || part.data === undefined) {
      return { inquiry: null };
    }
    const data = part.data as Partial<SideChatInquiry>;
    if (typeof data.runId === 'string'
        && typeof data.toolCallId === 'string'
        && Array.isArray(data.inquiries)) {
      return {
        inquiry: {
          runId: data.runId,
          toolCallId: data.toolCallId,
          inquiries: data.inquiries as UIInquiryStep[],
          ...(typeof data.description === 'string'
            ? { description: data.description } : {}),
          ...(data.planReview ? { planReview: data.planReview } : {}),
          ...(data.interactionMode
            ? { interactionMode: data.interactionMode } : {}),
        },
      };
    }
    return {};
  }
  return {};
}

/** Normalize a user-typed preview URL; null when not http(s). */
export function normalizePreviewUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Local context estimate when no measured usage exists for the
 * session (docs/specs/composer-message-flow.md §9): ~4 chars per
 * token over the whole message — text, reasoning, tool input
 * and tool output — not message text alone. System prompt and
 * tool definitions are not in the messages and are not claimed.
 * Callers label it as an estimate, never as measured usage.
 */
export function estimateContextTokens(
  messages: readonly { content?: unknown; parts?: unknown }[],
): number {
  let chars = 0;
  for (const message of messages) {
    if (Array.isArray(message.parts) && message.parts.length > 0) {
      // Parts are the whole turn; content repeats their text.
      try {
        chars += JSON.stringify(message.parts)?.length ?? 0;
      } catch { /* unserializable part: skip, never throw */ }
    } else if (typeof message.content === 'string') {
      chars += message.content.length;
    } else if (message.content !== undefined) {
      try {
        chars += JSON.stringify(message.content)?.length ?? 0;
      } catch { /* skip */ }
    }
  }
  return Math.ceil(chars / 4);
}
