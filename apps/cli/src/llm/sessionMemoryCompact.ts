import type { ModelMessage } from 'ai';
import type { Compaction } from './compaction.js';
import { contextTokens } from './tokens.js';
import { hasClosedToolPairs, isValidSessionMemory } from '../utils/compactBoundary.js';

/** Reference retained-segment targets. Ocean's durable digest covers an
 * exact prefix, so overlapping memory and retained history are not invented. */
export const DEFAULT_SESSION_MEMORY_RETENTION = Object.freeze({
  minTokens: 10000, minTextMessages: 5, maxTokens: 40000,
});
function hasText(message: ModelMessage): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') return false;
  return typeof message.content === 'string' ? !!message.content.trim() :
    message.content.some(part => part.type === 'text' && Boolean(part.text.trim()));
}

export function calculateMessagesToKeepIndex(messages: readonly ModelMessage[], options: {
  floor: number; start: number; availableTokens: number;
}): number {
  const { floor, start, availableTokens } = options;
  const { minTokens, minTextMessages, maxTokens } = DEFAULT_SESSION_MEMORY_RETENTION;
  // A smaller compatible-model budget cannot honor a 10K verbatim target.
  // Retain the previous preferred cut and let the actual budget gate decide.
  if (availableTokens < minTokens + 1024 || start <= floor || start > messages.length) return start;
  const cap = Math.min(maxTokens, availableTokens);
  let cut = start;
  let tokens = contextTokens(messages.slice(cut));
  let textCount = messages.slice(cut).filter(hasText).length;
  while (cut > floor + 1 && tokens < cap && (tokens < minTokens || textCount < minTextMessages)) {
    const next = cut - 1;
    const cost = contextTokens([messages[next]]);
    if (tokens + cost > cap) break;
    cut = next;
    tokens += cost;
    if (hasText(messages[cut])) textCount++;
  }
  // Caller adjusts to an actual closed group and verifies exact retained size.
  return cut;
}

export interface SessionMemoryCompactionOptions {
  maxCut: number;
  floor: number;
  safe: (cut: number) => boolean;
  manual: boolean;
  restore: (snapshot: Compaction) => ModelMessage[];
  systemTokens: number;
  budget: number;
  originalEstimate: number;
  requestSource: readonly ModelMessage[];
}

/** Prefer verified proactive memory when its exact covered prefix fits.
 * If a larger model can preserve additional recent evidence, summarize
 * at that safe earlier boundary instead of relabeling a memory digest. */
export function selectSessionMemoryCompaction(messages: readonly ModelMessage[], candidate: Compaction | undefined,
  options: SessionMemoryCompactionOptions): Compaction | undefined {
  if (!isValidSessionMemory(messages, candidate) || candidate.covered > options.maxCut ||
      !options.safe(candidate.covered) || (options.manual && candidate.covered !== options.maxCut)) return;
  const desired = calculateMessagesToKeepIndex(options.requestSource, {
    floor: options.floor, start: candidate.covered,
    availableTokens: options.budget - options.systemTokens - 256,
  });
  if (!options.manual && desired < candidate.covered && desired > options.floor &&
      options.safe(desired)) return;
  const restored = options.restore(candidate);
  if (contextTokens(restored) + options.systemTokens >= Math.min(options.budget, options.originalEstimate) ||
      !hasClosedToolPairs(restored)) return;
  return candidate;
}
