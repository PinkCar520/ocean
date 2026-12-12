import { createHash } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { countTextTokens, type TokenEncoding } from '@ocean/core';
import { projectModelRequestMessages } from './messageNormalization.js';

export const contextTokens = (messages: readonly ModelMessage[]) =>
  countTextTokens(JSON.stringify(projectModelRequestMessages(messages)), (process.env.OCEAN_TOKEN_ENCODING ?? 'o200k_base') as TokenEncoding);

/** Legacy persisted snapshots do not identify the actual wire request. */
export interface TokenUsageSnapshot {
  totalTokens: number;
  messageCount: number;
}

export function tokenCountWithEstimation(messages: ModelMessage[], usage?: TokenUsageSnapshot): number {
  if (!usage || !Number.isSafeInteger(usage.totalTokens) || usage.totalTokens < 0
      || !Number.isSafeInteger(usage.messageCount) || usage.messageCount < 0
      || usage.messageCount > messages.length) return contextTokens(messages);
  return usage.totalTokens + contextTokens(messages.slice(usage.messageCount));
}

const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function tokenValue(value: unknown): number | undefined {
  const n = value && typeof value === 'object' && 'total' in value ? value.total : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/** A per-run observation of the exact normalized input. No prompt content,
 * provider IDs, or tool data are persisted by this accounting path.
 * AI SDK inputTokens is the total input, including cached input when known;
 * do not add cache read/write counts a second time. */
export interface ProviderContextAnchor {
  prefixDigest: string;
  messageCount: number;
  systemDigest: string;
  inputTokens: number;
  outputTokens?: number;
  additionalOverheadTokens: number;
}

export interface ProviderContextEstimate {
  totalTokens: number;
  additionalOverheadTokens: number;
}

export type ProviderContextEstimator = (
  messages: readonly ModelMessage[], systemPrompt: string,
) => ProviderContextEstimate | undefined;

export function captureProviderContext(
  usage: unknown, messages: readonly ModelMessage[], systemPrompt: string,
): ProviderContextAnchor | undefined {
  if (!usage || typeof usage !== 'object') return;
  const value = usage as Record<string, unknown>;
  const inputTokens = tokenValue(value.inputTokens);
  const outputTokens = tokenValue(value.outputTokens);
  if (inputTokens === undefined || inputTokens === 0 || !messages.length) return;
  const estimatedInput = contextTokens([{ role: 'system', content: systemPrompt }, ...messages]);
  return {
    prefixDigest: digest(messages), messageCount: messages.length, systemDigest: digest(systemPrompt),
    inputTokens, outputTokens, additionalOverheadTokens: Math.max(0, inputTokens - estimatedInput),
  };
}

/** Reference tokens.ts accounting contract: previous API usage plus new
 * messages. Compare the actual normalized prefix, not array identity or the
 * length of the durable transcript. The native provider projection merges
 * siblings of a parallel tool response before this function runs, so its
 * output usage is counted once. Unknown/replaced prefixes must use local
 * estimation; never subtract arbitrary old token counts from a new request. */
export function estimateProviderContext(
  anchor: ProviderContextAnchor | undefined, messages: readonly ModelMessage[], systemPrompt: string,
): ProviderContextEstimate | undefined {
  if (!anchor || messages.length < anchor.messageCount || digest(systemPrompt) !== anchor.systemDigest ||
      digest(messages.slice(0, anchor.messageCount)) !== anchor.prefixDigest) return;
  const added = messages.slice(anchor.messageCount);
  // A synthetic/user-first append is not a proven continuation of this
  // model round. A Skill activation can also change the exposed tool schema.
  if (added.length && added[0].role !== 'assistant') return;
  if (added.some(message => Array.isArray(message.content) && message.content.some(part =>
      part.type === 'tool-call' && part.toolName === 'activate_skill'))) return;
  const output = added[0];
  const responseTokens = output ? Math.max(anchor.outputTokens ?? 0, contextTokens([output])) : 0;
  const appendedTokens = added.length > 1 ? contextTokens(added.slice(1)) : 0;
  const totalTokens = anchor.inputTokens + responseTokens + appendedTokens;
  if (!Number.isSafeInteger(totalTokens)) return;
  return { totalTokens, additionalOverheadTokens: anchor.additionalOverheadTokens };
}
