import { randomUUID } from 'node:crypto';
import { logOTelEvent } from '../observability/events.js';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ModelMessage } from 'ai';
import { traceProviderAttempt, recordProviderRetryScheduled } from '@ocean/core';

/** Adapt reference withRetry.ts: explicit, bounded HTTP retries, with the SDK
 * retry loop disabled. Never retry a stream after its first content block.
 * Ocean deliberately leaves tool-result continuation recovery to Core. */
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 32000;
const MAX_RETRIES = 1;

export function canRetryInitialRequest(messages: readonly ModelMessage[]): boolean {
  return messages.at(-1)?.role === 'user';
}

type ErrorMetadata = { statusCode?: unknown; responseHeaders?: unknown };
function header(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && typeof value === 'string') return value;
  }
  return undefined;
}

/** Honor explicit opt-out and server delay. Never shorten a long server
 * cooldown to our local budget, and never retry authentication or invalid
 * requests. Retry only actual HTTP errors, not arbitrary message strings. */
export function providerRetryDelay(error: unknown, attempt = 1): number | undefined {
  const detail = error && typeof error === 'object' ? error as ErrorMetadata : {};
  const status = detail.statusCode;
  if (typeof status !== 'number' || !Number.isInteger(status) ||
      !(status === 408 || status === 409 || status === 429 || (status >= 500 && status <= 599))) return undefined;
  if (header(detail.responseHeaders, 'x-should-retry')?.toLowerCase() === 'false') return undefined;
  const retryAfter = header(detail.responseHeaders, 'retry-after');
  if (retryAfter !== undefined) {
    const seconds = Number(retryAfter.trim());
    const delay = retryAfter.trim() && Number.isFinite(seconds) && seconds >= 0
      ? seconds * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now());
    if (!Number.isFinite(delay) || delay > MAX_DELAY_MS) return undefined;
    return delay;
  }
  const base = Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS);
  return Math.min(MAX_DELAY_MS, base + Math.random() * base * 0.25);
}

/** Only retain the numeric retry decision when sanitizing a streaming error.
 * Raw SDK request/response bodies and headers are not retained. */
export class ProviderStreamFailure extends Error {
  constructor(message: string, readonly retryDelayMs: number | undefined, readonly contextOverflow = false) {
    super(message);
    this.name = 'ProviderStreamFailure';
  }
}

export async function withProviderRetry<T>(request: (markContentStarted: () => void) => Promise<T>,
  eligible: boolean, signal?: AbortSignal): Promise<T> {
  const requestId = randomUUID();
  const started = performance.now();
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    let contentStarted = false;
    try {
      return await traceProviderAttempt('cli', attempt + 1, signal, async () => {
        const attemptStarted = performance.now();
        let ttft: number | undefined;
        const metadata = { request_id: requestId, attempt: String(attempt + 1) };
        void logOTelEvent('api_query', metadata);
        const timing = () => ({ ...metadata, duration_ms: String(Math.round(performance.now() - attemptStarted)), duration_including_retries_ms: String(Math.round(performance.now() - started)), ...(ttft !== undefined && { ttft_ms: String(ttft) }) });
        try {
          const result = await request(() => {
            if (!contentStarted) ttft = Math.round(performance.now() - attemptStarted);
            contentStarted = true;
          });
          void logOTelEvent('api_request', { ...timing(), outcome: 'success' });
          return result;
        } catch (error) {
          const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined;
          void logOTelEvent('api_error', { ...timing(), outcome: signal?.aborted ? 'cancelled' : 'failed', ...(typeof status === 'number' && { status_code: String(status) }) });
          throw error;
        }
      });
    } catch (error) {
      signal?.throwIfAborted();
      const delay = error instanceof ProviderStreamFailure ? error.retryDelayMs : providerRetryDelay(error, attempt + 1);
      if (!eligible || contentStarted || attempt >= MAX_RETRIES || delay === undefined) throw error;
      recordProviderRetryScheduled('cli', attempt + 1, delay);
      void logOTelEvent('api_retry', { request_id: requestId, attempt: String(attempt + 1), delay_ms: String(Math.round(delay)) });
      if (delay > 0) await sleep(delay, undefined, { signal });
    }
  }
}

/** Recognize structured SDK context-limit failures before sanitizing stream
 * errors. Never preserve request bodies, response bodies or raw provider data. */
export function isProviderContextOverflow(error: unknown): boolean {
  const codePattern = /^(?:context_length_exceeded|prompt_too_long|input_tokens_exceeded|context_window_exceeded)$/i;
  const messagePattern = /(?:prompt|context|input|request).{0,48}(?:too long|too large|exceeds?|overflow|maximum (?:context|tokens)|token limit)|(?:context_length_exceeded|maximum context length|prompt_too_long|input_tokens_exceeded)/i;
  const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let i = 0; current !== undefined && current !== null && i < 4 && !seen.has(current); i++) {
    seen.add(current);
    const detail = record(current);
    if (current instanceof ProviderStreamFailure && current.contextOverflow) return true;
    if (detail.statusCode === 413) return true;
    const nested = record(record(detail.data).error);
    if ([detail.code, nested.code, record(detail.data).code].some(code => typeof code === 'string' && codePattern.test(code))) return true;
    if ([typeof current === 'string' ? current : detail.message, nested.message].some(message =>
      typeof message === 'string' && messagePattern.test(message.slice(0, 4000)))) return true;
    current = detail.cause;
  }
  return false;
}
