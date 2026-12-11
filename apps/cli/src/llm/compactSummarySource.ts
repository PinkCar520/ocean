import type { ModelMessage } from 'ai';
import { contextTokens } from './tokens.js';
import { hasClosedToolPairs } from '../utils/compactBoundary.js';
import { splitsMessageGroup } from './messageNormalization.js';

/** A failed summary must not corrupt history or silently exceed the context budget. */
export class ContextCompactionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ContextCompactionError';
  }
}

/** Reference compact.ts truncateHeadForPTLRetry, adapted to strict Core
 * native message groups and closed durable tool receipts. */
export function truncateHeadForPTLRetry(source: ModelMessage[]): ModelMessage[] | undefined {
  const target = Math.max(1, Math.floor(contextTokens(source) * 0.2));
  for (let cut = 1; cut < source.length; cut++) {
    if (splitsMessageGroup(source, cut) || !hasClosedToolPairs(source.slice(0, cut)) || !hasClosedToolPairs(source.slice(cut))) continue;
    if (contextTokens(source.slice(0, cut)) >= target) return source.slice(cut);
  }
  return undefined;
}

/**
 * Bound the summary prompt itself without breaking tool-call/result pairs.
 * Historical groups are removed only at fully closed boundaries.
 */
export function trimSummarySource(source: ModelMessage[], budget: number): ModelMessage[] {
  if (!Number.isSafeInteger(budget) || budget < 1) {
    throw new ContextCompactionError('Insufficient budget for summary input.');
  }
  const requestTokens = (value: ModelMessage[]): number =>
    contextTokens([{ role: 'user', content: JSON.stringify(value) }]);
  if (requestTokens(source) < budget) return source;
  // The first item may be an existing compacted summary; it can be dropped
  // when it is too large, but only if a later complete boundary exists.
  for (let start = 1; start < source.length; start++) {
    const prefix = source.slice(0, start);
    const suffix = source.slice(start);
    if (splitsMessageGroup(source, prefix.length) || !hasClosedToolPairs(prefix)) continue;
    if (!hasClosedToolPairs(suffix)) continue;
    if (requestTokens(suffix) < budget) return suffix;
  }
  throw new ContextCompactionError('Summary request exceeds budget and no safe historical group can be removed.');
}


/** Summary-request-only media projection. Keep message count, native group
 * metadata, tool identifiers and text evidence intact. Media payloads cannot
 * be interpreted by the text summary model and must not be serialized into
 * its input. Never traverse arbitrary tool JSON or alter durable receipts. */
type RecordValue = Record<string, unknown>;
function record(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mediaMarker(part: unknown): unknown {
  if (!record(part)) return part;
  if (['image', 'image-data', 'image-url'].includes(String(part.type))) {
    return { type: 'text', text: '[Image attachment omitted from text-only compaction; original retained in transcript.]' };
  }
  if (['file', 'document', 'file-data', 'file-url', 'media'].includes(String(part.type))) {
    return { type: 'text', text: '[File or document attachment omitted from text-only compaction; original retained in transcript.]' };
  }
  return part;
}

function projectParts(parts: readonly unknown[]): unknown[] | undefined {
  const projected = parts.map(mediaMarker);
  return projected.some((part, index) => part !== parts[index]) ? projected : undefined;
}

export function prepareCompactSummarySource(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.map(message => {
    if (message.role === 'user' && Array.isArray(message.content)) {
      const content = projectParts(message.content);
      return content ? { ...message, content } as ModelMessage : message;
    }
    if (message.role !== 'tool') return message;
    const content = message.content.map(part => {
      if (part.type !== 'tool-result') return part;
      const output: unknown = part.output;
      if (!record(output) || output.type !== 'content' || !Array.isArray(output.value)) return part;
      const value = projectParts(output.value);
      return value ? { ...part, output: { ...output, value } } as typeof part : part;
    });
    return content.some((part, index) => part !== message.content[index]) ? { ...message, content } : message;
  });
}
