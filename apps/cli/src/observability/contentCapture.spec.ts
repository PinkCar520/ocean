import { it, expect, vi } from 'vitest';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { enableContentCapture, closeContentCapture, captureProviderContent } from './contentCapture.js';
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
