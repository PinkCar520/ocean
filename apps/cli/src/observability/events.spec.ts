import { describe, it, expect } from 'vitest';
import { readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { enableDebugLogging, closeDebugLogging } from './debugLog.js';
import { logOTelEvent, redactIfDisabled } from './events.js';

describe('API lifecycle event migration', () => {
  it('records ordered allowlisted metadata without arbitrary provider content', async () => {
    const path = enableDebugLogging()!;
    try {
      await logOTelEvent('api_query', { attempt: '1', secret: 'private', message_count: '2' });
      await logOTelEvent('api_error', { attempt: '1', outcome: 'failed', status_code: '503', duration_ms: '10' });
      closeDebugLogging();
      const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(rows.map(row => row.event)).toEqual(['api_query', 'api_error']);
      expect(rows[1].attributes['event.sequence']).toBe(rows[0].attributes['event.sequence'] + 1);
      expect(JSON.stringify(rows)).not.toContain('private');
      expect(rows[1].attributes.status_code).toBe('503');
      expect(redactIfDisabled('private')).toBe('<REDACTED>');
    } finally { closeDebugLogging(); rmSync(dirname(path), { recursive: true, force: true }); }
  });
});
