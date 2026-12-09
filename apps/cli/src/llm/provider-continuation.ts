import type { ModelMessage } from 'ai';
import type { AgentModelDecision } from '@ocean/core';
import { normalizeMessagesForAPI, ensureToolResultPairing, projectModelRequestMessages } from './messageNormalization.js';
import { ProviderStreamFailure, providerRetryDelay, isProviderContextOverflow } from './providerRetry.js';

/** SDK exposes response.id (may generate a fallback if the provider omits it).
 * Keep it separate from the local durable group UUID. */
export function providerMessageIdentity(id: unknown): Pick<AgentModelDecision, 'providerMessageId'> {
  return typeof id === 'string' && id.trim() && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id) ? { providerMessageId: id } : {};
}

type AnthropicBlock = NonNullable<AgentModelDecision['anthropicContent']>[number];
export function isNativeAnthropic(model: unknown): boolean {
  return !!model && typeof model === 'object' && 'provider' in model &&
    typeof model.provider === 'string' && model.provider.startsWith('anthropic.');
}

/** SDK 4.0.106 exposes redactedData at reasoning-start and signature at
 * reasoning-delta (empty text); generateText exposes both in providerMetadata.
 * Copy only the exact provider-owned strings, never arbitrary metadata. */
export function anthropicMetadata(metadata: unknown): { signature?: string; redactedData?: string } {
  const value = (metadata as { anthropic?: { signature?: unknown; redactedData?: unknown } } | undefined)?.anthropic;
  return { ...(typeof value?.signature === 'string' && { signature: value.signature }),
    ...(typeof value?.redactedData === 'string' && { redactedData: value.redactedData }) };
}
export function anthropicReasoningBlock(text: string, metadata: unknown): AnthropicBlock {
  const { signature, redactedData } = anthropicMetadata(metadata);
  if (signature && !redactedData) return { type: 'thinking', text, signature };
  if (redactedData && !signature && !text) return { type: 'redacted_thinking', data: redactedData };
  throw new Error('Anthropic reasoning block is missing valid continuation metadata');
}
export function anthropicContinuation(model: unknown, parts: readonly { type: string; text?: string; providerMetadata?: unknown }[] | undefined): Pick<AgentModelDecision, 'anthropicContent'> {
  if (!isNativeAnthropic(model) || !parts?.some(part => part.type === 'reasoning')) return {};
  const blocks: AnthropicBlock[] = [];
  for (const part of parts) {
    if (part.type === 'text') blocks.push({ type: 'text', text: part.text ?? '' });
    if (part.type === 'reasoning') blocks.push(anthropicReasoningBlock(part.text ?? '', part.providerMetadata));
  }
  return { anthropicContent: blocks };
}

/** Only the native DeepSeek provider owns these opaque continuation parts.
 * Never send them to a different model provider after /model switches. */
export function isNativeDeepSeek(model: unknown): boolean {
  return !!model && typeof model === 'object' && 'provider' in model &&
    typeof model.provider === 'string' && model.provider.startsWith('deepseek.');
}
export function providerMessages(model: unknown, messages: readonly ModelMessage[]): ModelMessage[] {
  const anthropic = isNativeAnthropic(model), deepseek = isNativeDeepSeek(model);
  const normalized: ModelMessage[] = [];
  for (const message of normalizeMessagesForAPI(projectModelRequestMessages(messages))) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) {
      normalized.push(message); continue;
    }
    const content = message.content.filter(part => {
      if (part.type !== 'reasoning') return true;
      const { signature, redactedData } = anthropicMetadata(part.providerOptions);
      // Old unsigned reasoning belongs to the original DeepSeek adapter.
      // A signed/redacted block may only return to its native provider.
      if (signature || redactedData) return anthropic;
      return deepseek && !part.providerOptions?.anthropic;
    });
    // Reference orphaned thinking-only normalization: do not turn a removed
    // block into an empty assistant message. No tool calls/results are removed.
    if (!content.length || content.every(part => part.type === 'reasoning')) continue;
    normalized.push({ ...message, content });
  }
  // Reference filterTrailingThinkingFromLastAssistant: request-only trim.
  const last = normalized.at(-1);
  if (anthropic && last?.role === 'assistant' && Array.isArray(last.content)) {
    let end = last.content.length;
    while (end > 0 && last.content[end - 1].type === 'reasoning') end--;
    if (end !== last.content.length) normalized[normalized.length - 1] = { ...last, content: last.content.slice(0, end) };
  }
  ensureToolResultPairing(normalized);
  return normalized;
}

/** Surface the first provider error instead of the SDK's secondary no-output
 * exception. Never print request bodies, headers or response payload objects. */
export function modelStreamError(error: unknown): Error {
  const detail = error && typeof error === 'object' ? error as { statusCode?: unknown; message?: unknown } : {};
  const status = typeof detail.statusCode === 'number' ? ' (HTTP ' + detail.statusCode + ')' : '';
  const message = typeof detail.message === 'string' ? detail.message : typeof error === 'string' ? error : 'Unknown provider error';
  const safe = message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}/gi, '[redacted]').slice(0, 500);
  return new ProviderStreamFailure('Model stream failed' + status + ': ' + safe, providerRetryDelay(error), isProviderContextOverflow(error), typeof detail.statusCode === 'number' && Number.isInteger(detail.statusCode) && detail.statusCode >= 100 && detail.statusCode <= 599 ? detail.statusCode : undefined);
}
