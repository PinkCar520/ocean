import type { ModelMessage } from 'ai';

/** Only the native DeepSeek provider owns these opaque continuation parts.
 * Never send them to a different model provider after /model switches. */
export function isNativeDeepSeek(model: unknown): boolean {
  return !!model && typeof model === 'object' && 'provider' in model &&
    typeof model.provider === 'string' && model.provider.startsWith('deepseek.');
}
export function providerMessages(model: unknown, messages: readonly ModelMessage[]): ModelMessage[] {
  if (isNativeDeepSeek(model)) return [...messages];
  return messages.map(message => message.role === 'assistant' && Array.isArray(message.content)
    ? { ...message, content: message.content.filter(part => part.type !== 'reasoning') } : message);
}

/** Surface the first provider error instead of the SDK's secondary no-output
 * exception. Never print request bodies, headers or response payload objects. */
export function modelStreamError(error: unknown): Error {
  const detail = error && typeof error === 'object' ? error as { statusCode?: unknown; message?: unknown } : {};
  const status = typeof detail.statusCode === 'number' ? ' (HTTP ' + detail.statusCode + ')' : '';
  const message = typeof detail.message === 'string' ? detail.message : typeof error === 'string' ? error : 'Unknown provider error';
  const safe = message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}/gi, '[redacted]').slice(0, 500);
  return new Error('Model stream failed' + status + ': ' + safe);
}
