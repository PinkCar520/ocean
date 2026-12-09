import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDebugLogging, diagnosticProviderFetch, enableDebugLogging, flushDebugLogs } from './debugLog.js';

let dir: string | undefined;
function file() {
  dir = mkdtempSync(join(tmpdir(), 'ocean-diagnostics-test-'));
  return join(dir, 'debug.jsonl');
}
afterEach(() => {
  closeDebugLogging();
  vi.unstubAllGlobals();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

it('pairs actual HTTP metadata without capturing secrets or consuming response', async () => {
  const path = file();
  expect(enableDebugLogging(path)).toBe(path);
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  const response = new Response('private-response', { status: 429 });
  const fetch = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetch);
  const init = { method: 'POST', headers: { Authorization: 'private-key' }, body: '{"prompt":"private-prompt"}' };
  expect(await diagnosticProviderFetch('openai', 'agent', 'https://example.invalid/private-url', init)).toBe(response);
  expect(fetch).toHaveBeenCalledExactlyOnceWith('https://example.invalid/private-url', init);
  expect(response.bodyUsed).toBe(false);
  flushDebugLogs();
  const raw = readFileSync(path, 'utf8');
  const [request, headers] = raw.trim().split('\n').map(line => JSON.parse(line));
  expect(request).toMatchObject({ event: 'provider.request', provider: 'openai', bodyBytes: Buffer.byteLength(init.body) });
  expect(headers).toMatchObject({ event: 'provider.headers', status: 429, requestId: request.requestId });
  expect(raw).not.toContain('private-');
});

it('preserves original errors, including abort, without logging their messages', async () => {
  const path = file();
  enableDebugLogging(path);
  const error = new Error('private-error');
  const controller = new AbortController();
  controller.abort();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error));
  await expect(diagnosticProviderFetch('deepseek', 'summary', 'https://example.invalid', { signal: controller.signal })).rejects.toBe(error);
  flushDebugLogs();
  const raw = readFileSync(path, 'utf8');
  const [request, failure] = raw.trim().split('\n').map(line => JSON.parse(line));
  expect(failure).toMatchObject({ event: 'provider.fetch_failed', cancelled: true, requestId: request.requestId });
  expect(raw).not.toContain('private-error');
});

it('does not overwrite an existing file and remains a transparent fetch when disabled', async () => {
  const path = file();
  writeFileSync(path, 'keep');
  expect(enableDebugLogging(path)).toBeUndefined();
  const response = new Response('ok');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  expect(await diagnosticProviderFetch('gemini', 'agent', 'https://example.invalid')).toBe(response);
  expect(readFileSync(path, 'utf8')).toBe('keep');
});

it('flushes buffered evidence on close and never mixes a pending request into a replacement file', async () => {
  const path = file();
  const next = join(dir!, 'next.jsonl');
  enableDebugLogging(path);
  let complete!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { complete = resolve; })));
  const pending = diagnosticProviderFetch('openai', 'agent', 'https://example.invalid');
  closeDebugLogging();
  expect(readFileSync(path, 'utf8')).toContain('provider.request');
  enableDebugLogging(next);
  complete(new Response('ok'));
  await pending;
  closeDebugLogging();
  expect(readFileSync(next, 'utf8')).toBe('');
});

it('filters categories with the reference inclusive/exclusive semantics', async () => {
  const path = file();
  enableDebugLogging(path, '!deepseek');
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('ok')));
  await diagnosticProviderFetch('deepseek', 'agent', 'https://example.invalid');
  await diagnosticProviderFetch('openai', 'agent', 'https://example.invalid');
  closeDebugLogging();
  const raw = readFileSync(path, 'utf8');
  expect(raw).not.toContain('deepseek');
  expect(raw).toContain('openai');
});
