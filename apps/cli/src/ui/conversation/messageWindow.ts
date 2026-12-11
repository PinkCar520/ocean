import type { ModelMessage } from 'ai';

// Upstream Ink has no reference ScrollBox. Use its non-virtual fallback
// policy: retain a stable anchor and advance in batches, never remount the
// whole transcript. Ocean keeps its smaller native terminal render budget.
export const MESSAGE_WINDOW_CAP = 20;
export const MESSAGE_WINDOW_STEP = 5;
export type MessageWindowAnchor = { item: ModelMessage; index: number };

export function resolveMessageWindow(messages: readonly ModelMessage[], anchor?: MessageWindowAnchor): {
  start: number; anchor: MessageWindowAnchor | undefined;
} {
  if (!messages.length) return { start: 0, anchor: undefined };
  // Core may reload immutable message objects after a durable append.
  // Prefer object identity, with the reference's clamped index fallback.
  const found = anchor ? messages.indexOf(anchor.item) : -1;
  let start = found >= 0 ? found : anchor
    ? Math.min(anchor.index, Math.max(0, messages.length - MESSAGE_WINDOW_CAP))
    : Math.max(0, messages.length - MESSAGE_WINDOW_CAP);
  if (messages.length - start > MESSAGE_WINDOW_CAP + MESSAGE_WINDOW_STEP) {
    start = messages.length - MESSAGE_WINDOW_CAP;
  }
  return { start, anchor: { item: messages[start]!, index: start } };
}
