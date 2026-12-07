import { expect, it, vi } from 'vitest';
import { canRetryInitialRequest, providerRetryDelay, withProviderRetry } from './providerRetry.js';

it('honors HTTP status, explicit opt-out, and bounded server cooldown', () => {
  for (const statusCode of [400, 401, 403, 404, 499]) expect(providerRetryDelay({ statusCode })).toBeUndefined();
  for (const statusCode of [408, 409, 429, 500, 529]) expect(providerRetryDelay({ statusCode, responseHeaders: { 'Retry-After': '1' } })).toBe(1000);
  expect(providerRetryDelay({ statusCode: 429, responseHeaders: { 'retry-after': '3600' } })).toBeUndefined();
  expect(providerRetryDelay({ statusCode: 500, responseHeaders: { 'x-should-retry': 'false' } })).toBeUndefined();
  expect(providerRetryDelay(new Error('HTTP 500'))).toBeUndefined();
});
it('limits attempts, leaves tool continuation recovery to Core, and honors abort', async () => {
  const error = { statusCode: 503, responseHeaders: { 'retry-after': '0' } };
  const request = vi.fn(async () => { throw error; });
  await expect(withProviderRetry(request, true)).rejects.toBe(error);
  expect(request).toHaveBeenCalledTimes(2);
  request.mockClear();
  await expect(withProviderRetry(request, false)).rejects.toBe(error);
  expect(request).toHaveBeenCalledOnce();
  expect(canRetryInitialRequest([{ role: 'tool', content: [] }])).toBe(false);
  const controller = new AbortController();
  const cancelled = vi.fn(async () => { controller.abort(); throw error; });
  await expect(withProviderRetry(cancelled, true, controller.signal)).rejects.toThrow();
  expect(cancelled).toHaveBeenCalledOnce();
});
