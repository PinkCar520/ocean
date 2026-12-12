import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDebugLogging, diagnosticProviderFetch, enableDebugLogging, flushDebugLogs, getDebugLogPath, getMinDebugLogLevel, isDebugMode, enableSessionDebugLogging, debugCaptureToken, recordPermissionDenial, observeCliToolExecution, recordShellSettlement } from './debugLog.js';

let dir: string | undefined;
function file() {
  dir = mkdtempSync(join(tmpdir(), 'ocean-diagnostics-test-'));
  return join(dir, 'debug.jsonl');
}
afterEach(() => {
  closeDebugLogging();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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

it('uses reference level ordering and safe fallback for invalid configuration', async () => {
  const path = file();
  vi.stubEnv('OCEAN_DEBUG_LOG_LEVEL', ' WARN ');
  expect(getMinDebugLogLevel()).toBe('warn');
  enableDebugLogging(path);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('ok')).mockResolvedValueOnce(new Response('rate limited', { status: 429 })));
  await diagnosticProviderFetch('openai', 'agent', 'https://example.invalid');
  await diagnosticProviderFetch('openai', 'agent', 'https://example.invalid');
  flushDebugLogs();
  const lines = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ event: 'provider.headers', level: 'warn', status: 429 });
  vi.stubEnv('OCEAN_DEBUG_LOG_LEVEL', 'invalid');
  expect(getMinDebugLogLevel()).toBe('debug');
});

it('runtime enable is idempotent and never replaces the existing sink', () => {
  const path = file();
  expect(isDebugMode()).toBe(false);
  enableDebugLogging(path);
  expect(getDebugLogPath()).toBe(path);
  expect(enableSessionDebugLogging()).toEqual({ path, alreadyActive: true });
  closeDebugLogging();
  expect(isDebugMode()).toBe(false);
  expect(getDebugLogPath()).toBeUndefined();
});

it('registers a synchronous exit drain and removes it on close', async () => {
  const path = file();
  const before = new Set(process.listeners('exit'));
  enableDebugLogging(path);
  const added = process.listeners('exit').filter(listener => !before.has(listener));
  expect(added).toHaveLength(1);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok')));
  await diagnosticProviderFetch('openai', 'agent', 'https://example.invalid');
  added[0]!(0);
  expect(readFileSync(path, 'utf8')).toContain('provider.headers');
  expect(process.listeners('exit')).not.toContain(added[0]);
});


it('records bounded permission denial evidence without exposing model arguments or custom tool identities',()=>{
  const path=file();
  const stale=debugCaptureToken();
  enableDebugLogging(path);
  const token=debugCaptureToken();
  recordPermissionDenial(stale,'not-recorded','bash','policy');
  recordPermissionDenial(token,'provider-private-call-id','bash','plan_guard');
  recordPermissionDenial(token,'provider-private-mcp-call','mcp__private-server__private-tool','additional_permission');
  flushDebugLogs();
  const raw=readFileSync(path,'utf8');
  const entries=raw.trim().split('\n').map(line=>JSON.parse(line));
  expect(entries).toHaveLength(2);
  expect(entries[0]).toMatchObject({event:'permission.denied',tool:'bash',stage:'plan_guard',invocationDigest:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(entries[1]).toMatchObject({event:'permission.denied',tool:'mcp',stage:'additional_permission'});
  expect(raw).not.toMatch(/provider-private|private-server|private-tool|not-recorded/);
});

it('records opaque tool settlement and true shell status without leaking results or exception text', async () => {
  const path = file();
  enableDebugLogging(path);
  const result = { data: { stdout: 'private-output', exitCode: 7 }, error: 'private-failure', errorCode: 'execution' };
  expect(await observeCliToolExecution('bash', 'private-call-id', async () => {
    recordShellSettlement(debugCaptureToken(), 'bash', 'private-call-id', 7, { stdout: 'private-output' });
    return result;
  })).toBe(result);
  const error = new Error('private-exception');
  await expect(observeCliToolExecution('mcp__private_server__tool', 'private-id', async () => { throw error; })).rejects.toBe(error);
  flushDebugLogs();
  const raw = readFileSync(path, 'utf8');
  const rows = raw.trim().split('\n').map(line => JSON.parse(line));
  expect(rows[0]).toMatchObject({ event: 'shell.settlement', tool: 'bash', exitCode: 7 });
  expect(rows[1]).toMatchObject({ event: 'tool.execution', tool: 'bash', outcome: 'failed', reason: 'execution', invocationDigest: rows[0].invocationDigest });
  expect(rows[1].durationMs).toBeGreaterThanOrEqual(0);
  expect(rows[2]).toMatchObject({ event: 'tool.execution', tool: 'mcp', outcome: 'failed', reason: 'exception' });
  expect(raw).not.toContain('private-');
});
