import { it, expect } from 'vitest';
import { detectGateway, logApiAttempt, currentApiAttempt, observeApiResponse, observeFirstToken } from './logging.js';
import { enableDebugLogging, closeDebugLogging } from './debugLog.js';
import { readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

it('retains reference gateway fingerprint and suffix detection', () => {
  expect(detectGateway({ headers: new Headers({ 'x-litellm-key': 'secret' }) })).toBe('litellm');
  expect(detectGateway({ baseUrl: 'https://workspace.cloud.databricks.com/path' })).toBe('databricks');
  expect(detectGateway({ baseUrl: 'not a url' })).toBeUndefined();
});
it('isolates concurrent API attempts and records only response observations', async () => {
  const path = enableDebugLogging()!;
  const first = randomUUID(), second = randomUUID();
  try {
    await Promise.all([first, second].map((id, i) => logApiAttempt(id, 1, performance.now(), i+1, true, undefined, async () => {
      await Promise.resolve();
      expect(currentApiAttempt()?.requestId).toBe(id);
      observeFirstToken();
      observeApiResponse({ usage: { inputTokens: i+5 }, finishReason: 'stop', textLength: i+1 });
    })));
    closeDebugLogging();
    const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const success = rows.filter(row => row.event === 'api_request');
    expect(success).toHaveLength(2);
    expect(success.find(row => row.attributes.request_id === first).attributes.input_tokens).toBe('5');
    expect(success.find(row => row.attributes.request_id === second).attributes.input_tokens).toBe('6');
  } finally { closeDebugLogging(); rmSync(dirname(path), { recursive: true, force: true }); }
});
