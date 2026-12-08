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
  constructor(message: string, readonly retryDelayMs: number | undefined) {
    super(message);
    this.name = 'ProviderStreamFailure';
  }
}

export async function withProviderRetry<T>(request: (markContentStarted: () => void) => Promise<T>,
  eligible: boolean, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    let contentStarted = false;
    try {
      return await traceProviderAttempt('cli', attempt + 1, signal, () => request(() => { contentStarted = true; }));
    } catch (error) {
      signal?.throwIfAborted();
      const delay = error instanceof ProviderStreamFailure ? error.retryDelayMs : providerRetryDelay(error, attempt + 1);
      if (!eligible || contentStarted || attempt >= MAX_RETRIES || delay === undefined) throw error;
      recordProviderRetryScheduled('cli', attempt + 1, delay);
      if (delay > 0) await sleep(delay, undefined, { signal });
    }
  }
}
