import { createHash } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { enableContentCapture, closeContentCapture, captureProviderContent, captureModelResponse } from './contentCapture.js';
import { diagnosticProviderFetch, enableDebugLogging, closeDebugLogging, readDebugSnapshot } from './debugLog.js';

it('keeps explicit sensitive payload capture out of ordinary diagnostics and preserves provider fetch', async () => {
  const metadata = enableDebugLogging()!;
  const path = enableContentCapture()!;
  try {
    const response = new Response('response');
    const fetch = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetch);
    const init = { body: '{"prompt":"private-content"}', headers: { Authorization: 'private-header' } };
    expect(await diagnosticProviderFetch('openai', 'agent', 'https://example.invalid/private-url', init)).toBe(response);
    expect(response.bodyUsed).toBe(false);
    captureProviderContent('response.text', 'private-answer');
    closeContentCapture();
    const raw = readFileSync(path, 'utf8');
    expect(raw).toContain('private-content');
    expect(raw).toContain('private-answer');
    expect(raw).not.toContain('private-header');
    expect(raw).not.toContain('private-url');
    expect(readDebugSnapshot()?.content).not.toContain('private-content');
    expect(readDebugSnapshot()?.content).not.toContain('private-answer');
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally { vi.unstubAllGlobals(); closeContentCapture(); closeDebugLogging(); rmSync(dirname(path), { recursive: true, force: true }); rmSync(dirname(metadata), { recursive: true, force: true }); }
});
it('does not retain content without explicit opt-in', () => {
  captureProviderContent('response.text', 'discard');
  const path = enableContentCapture()!;
  try { closeContentCapture(); expect(readFileSync(path, 'utf8')).toBe(''); }
  finally { closeContentCapture(); rmSync(dirname(path), { recursive: true, force: true }); }
});

it('captures complete large Unicode values with ordered chunks, length and hash', () => {
  const path = enableContentCapture()!;
  const original = 'a'.repeat(8191) + '😀' + '中\n\u0000'.repeat(30000);
  try {
    captureProviderContent('request.body', original, 'fixture-block');
    captureProviderContent('response.text', '');
    closeContentCapture();
    const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const chunks = rows.filter(row => row.kind === 'request.body');
    expect(chunks.length).toBeGreaterThan(1);
    expect(new Set(chunks.map(row => row.captureId)).size).toBe(1);
    expect(chunks.map(row => row.chunkIndex)).toEqual(chunks.map((_, index) => index));
    expect(chunks.every(row => row.chunkCount === chunks.length && row.blockId === 'fixture-block' &&
      row.contentBytes === Buffer.byteLength(original) &&
      row.contentSha256 === createHash('sha256').update(original).digest('hex') &&
      row.truncated === false)).toBe(true);
    expect(chunks.map(row => row.content).join('')).toBe(original);
    expect(rows.at(-1)).toMatchObject({ kind: 'response.text', content: '', chunkIndex: 0, chunkCount: 1 });
  } finally { closeContentCapture(); rmSync(dirname(path), { recursive: true, force: true }); }
});

it('rejects a logical value atomically when its encoded chunks exceed the total file budget', () => {
  const path = enableContentCapture()!;
  try {
    captureProviderContent('response.text', 'first');
    // Raw bytes fit the budget, but JSON escaping expands the encoded records.
    captureProviderContent('request.body', '\u0000'.repeat(2 * 1024 * 1024));
    captureProviderContent('response.text', 'after-limit');
    closeContentCapture();
    const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: 'response.text', content: 'first' });
    expect(rows[1]).toMatchObject({ kind: 'capture.truncated', reason: 'byte_limit', contentBytes: 2 * 1024 * 1024 });
    expect(statSync(path).size).toBeLessThanOrEqual(8 * 1024 * 1024);
  } finally { closeContentCapture(); rmSync(dirname(path), { recursive: true, force: true }); }
});

it('captures the shared decoded response shape, including empty tool call arrays', () => {
  const path = enableContentCapture()!;
  try {
    captureModelResponse('visible', [{ toolCallId: 'call-1', toolName: 'Bash', input: { command: 'echo fixture' }, reasoning: 'not captured' } as { toolCallId: string; toolName: string; input: unknown }]);
    captureModelResponse('done', []);
    closeContentCapture();
    const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => row.kind)).toEqual(['response.text', 'response.tool_calls', 'response.text', 'response.tool_calls']);
    expect(JSON.parse(rows[1].content)).toEqual([{ id: 'call-1', name: 'Bash', input: { command: 'echo fixture' } }]);
    expect(JSON.parse(rows[3].content)).toEqual([]);
    expect(JSON.stringify(rows)).not.toContain('not captured');
  } finally { closeContentCapture(); rmSync(dirname(path), { recursive: true, force: true }); }
});
