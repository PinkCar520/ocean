import { describe, expect, it, vi } from 'vitest';
import { getBashTimeouts } from '@ocean/local-tools/utils/timeouts.js';
import { createBashTool } from '@ocean/local-tools/tools/core-tools.js';

describe('Bash timeout configuration', () => {
  it('defaults to two minutes with a ten-minute maximum', () => {
    expect(getBashTimeouts({})).toEqual({ defaultMs: 120_000, maxMs: 600_000 });
  });
  it('supports configured bounds and keeps the maximum at least the default', () => {
    expect(getBashTimeouts({ BASH_DEFAULT_TIMEOUT_MS: '300000', BASH_MAX_TIMEOUT_MS: '900000' })).toEqual({ defaultMs: 300_000, maxMs: 900_000 });
    expect(getBashTimeouts({ BASH_DEFAULT_TIMEOUT_MS: '300000', BASH_MAX_TIMEOUT_MS: '100000' })).toEqual({ defaultMs: 300_000, maxMs: 300_000 });
  });
  it.each(['0', '-1', '1.5', '300000ms', 'Infinity', '2147483648'])('rejects invalid timeout configuration %s', value => {
    expect(getBashTimeouts({ BASH_DEFAULT_TIMEOUT_MS: value, BASH_MAX_TIMEOUT_MS: value })).toEqual({ defaultMs: 120_000, maxMs: 600_000 });
  });
  it('accepts the real RS01 timeout and rejects excessive direct calls before dispatch', async () => {
    vi.stubEnv('BASH_DEFAULT_TIMEOUT_MS', '120000');
    vi.stubEnv('BASH_MAX_TIMEOUT_MS', '600000');
    try {
      const bash = createBashTool();
      expect(bash.inputSchema.safeParse({ command: 'echo ok', timeout_ms: 300_000 }).success).toBe(true);
      expect(bash.inputSchema.safeParse({ command: 'echo ok', timeout_ms: 600_001 }).success).toBe(false);
      const result = await bash.execute({ command: 'echo should-not-run', timeout_ms: 600_001 }, { cwd: '/unused', userId: 'test', sessionId: 'test' });
      expect(result).toEqual({ data: null, error: expect.stringContaining('600000') });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
