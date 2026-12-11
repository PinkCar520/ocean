import type { ModelMessage } from 'ai';

export type MessageWindowAnchor = { item: ModelMessage; index: number };

/** Native Ink fallback: budget terminal rows, not transcript messages.
 * Keep a stable anchor until the row overscan is exhausted. The main
 * conversation history viewport can navigate the entire transcript. */
export function resolveMessageWindow(messages: readonly ModelMessage[], anchor: MessageWindowAnchor | undefined,
  budget: number, height: (index: number) => number, overscan = 20): {
  start: number; anchor: MessageWindowAnchor | undefined;
} {
  if (!messages.length) return { start: 0, anchor: undefined };
  const rowBudget = Math.max(1, budget);
  let tail = messages.length - 1;
  let rows = Math.max(0,height(tail));
  while (tail > 0 && rows < rowBudget) {
    tail--;
    rows += Math.max(0,height(tail));
  }
  const found = anchor ? messages.indexOf(anchor.item) : -1;
  let start = found >= 0 ? found : anchor ? Math.min(anchor.index,tail) : tail;
  if (start < tail) {
    for (let i = tail - 1; i >= start && rows <= rowBudget + overscan; i--) rows += Math.max(0,height(i));
    if (rows > rowBudget + overscan) start = tail;
  }
  // Widened viewport may need more history; do not keep a too-small window.
  if (start > tail) start = tail;
  return { start, anchor: {item:messages[start]!,index:start} };
}
