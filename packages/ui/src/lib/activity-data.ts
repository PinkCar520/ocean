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
  attachmentNames?: string[];
}

export interface SideChat {
  id: string;
  title: string;
  messages: SideChatMessage[];
  /** Local only: extra folders added through the "+" menu. */
  additionalDirectories: string[];
}

/**
 * One chunk of the cloud chat UI-message stream (SSE `data:` lines):
 * returns the text delta and any tool name that started, so the side
 * chat can stream text and show tool activity without entering the
 * main session.
 */
export function parseSideChatChunk(line: string): {
  textDelta?: string;
  toolName?: string;
  error?: string;
} {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return {};
  const payload = trimmed.slice('data:'.length).trim();
  if (!payload || payload === '[DONE]') return {};
  let part: {
    type?: unknown; delta?: unknown; toolName?: unknown;
    errorText?: unknown;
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
 * Local context estimate when the Gateway has no measured usage for
 * the session (local turns): ~4 chars per token over message text.
 * Callers label it as an estimate, never as measured usage.
 */
export function estimateContextTokens(
  messages: readonly { content?: unknown; parts?: unknown }[],
): number {
  let chars = 0;
  for (const message of messages) {
    if (typeof message.content === 'string') chars += message.content.length;
    if (Array.isArray(message.parts)) {
      for (const part of message.parts as Array<{ text?: unknown }>) {
        if (typeof part?.text === 'string') chars += part.text.length;
      }
    }
  }
  return Math.ceil(chars / 4);
}
