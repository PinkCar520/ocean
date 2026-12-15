import type { ModelMessage } from 'ai';
import { hasClosedToolPairs } from '../utils/compactBoundary.js';
import { splitsMessageGroup } from './messageNormalization.js';

/** Reference grouping.ts works at API rounds, not human turns. Ocean's
 * transactionally settled tool receipts carry trusted local group IDs.
 * Never infer sibling membership from a provider response ID alone. */
export function groupMessagesByApiRound(messages: readonly ModelMessage[]): ModelMessage[][] {
  const groups: ModelMessage[][] = [];
  let current: ModelMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (current.length && message.role === 'assistant' && !splitsMessageGroup(messages, i)) {
      groups.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length) groups.push(current);
  return groups;
}

export interface CompactionBoundaryOptions {
  floor: number;
  maxCut: number;
  preferred: number;
  userBoundary: boolean;
  suffixFits: (cut: number) => boolean;
}

/** Find a closed, host-approved cut without ever splitting a native API
 * response group, an outstanding tool pair, or a reserved user batch.
 * The caller provides the durable floor, upper limit and actual budget. */
export function selectCompactionBoundary(
  messages: readonly ModelMessage[], options: CompactionBoundaryOptions,
): number {
  const { floor, maxCut, preferred, userBoundary, suffixFits } = options;
  if (!Number.isSafeInteger(floor) || !Number.isSafeInteger(maxCut) || !Number.isSafeInteger(preferred)
      || floor < 0 || maxCut > messages.length || maxCut <= floor) return -1;
  const safe = (cut: number) => cut > floor && cut <= maxCut &&
    (!userBoundary || messages[cut]?.role === 'user') &&
    !splitsMessageGroup(messages, cut) && hasClosedToolPairs(messages.slice(0, cut));
  let cut = Math.min(preferred, maxCut);
  while (cut > floor && !safe(cut)) cut--;
  if (safe(cut) && suffixFits(cut)) return cut;
  for (let next = Math.max(floor + 1, cut + 1); next <= maxCut; next++)
    if (safe(next) && suffixFits(next)) return next;
  return -1;
}
