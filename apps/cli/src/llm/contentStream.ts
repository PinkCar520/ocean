/** Provider-neutral view of AI SDK stream boundaries, adapted from
 * restored-src/src/services/api/claude.ts content_block_start/delta/stop.
 * Reasoning and unfinished tool arguments never enter the display transcript.
 * This is observation only: Core remains the tool execution authority. */
export type ContentBlockKind = 'text' | 'thinking' | 'tool-input';
export type ContentStreamEvent =
  | { type: 'request-start' }
  | { type: 'block-start'; id: string; kind: ContentBlockKind; toolName?: string }
  | { type: 'block-delta'; id: string; kind: ContentBlockKind; text?: string; length?: number }
  | { type: 'block-stop'; id: string; kind: ContentBlockKind }
  | { type: 'request-end'; outputTokens?: number };

export type StreamMode = 'requesting' | 'responding' | 'thinking' | 'tool-input' | 'tool-use';

export function observeContentStream(observer: ((event: ContentStreamEvent) => void) | undefined, event: ContentStreamEvent): void {
  try { observer?.(event); } catch { /* UI observers cannot change model or tool execution */ }
}
