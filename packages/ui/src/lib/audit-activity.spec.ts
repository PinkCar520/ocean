import { describe, expect, it } from 'vitest';
import { filterAuditEvents, parseAuditEvents } from './audit-activity';

describe('generic audit view mapping (A10)', () => {
  it('surfaces metadata only, never tool input content', () => {
    const events = parseAuditEvents({ data: [
      { id: '1', action: 'tool.execute', toolName: 'notify.send',
        authorization: 'approval:mode:manual', createdAt: '2026-12-22T00:00:00.000Z',
        inputJson: { source: 'gateway', argsHash: 'abcdef0123456789', inputKeys: ['to'],
          text: 'secret content must not surface' } },
      { id: '2', action: 'local.approval', toolName: 'bash', createdAt: '2026-12-22T01:00:00.000Z',
        inputJson: { approved: true, source: 'desktop-local' } },
      { id: '3', createdAt: '2026-12-22T02:00:00.000Z' },
    ] });
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      action: 'tool.execute', toolName: 'notify.send', argsHashPrefix: 'abcdef012345',
    });
    expect(JSON.stringify(events)).not.toContain('secret content');
    expect(filterAuditEvents(events, 'local.approval')).toHaveLength(1);
    expect(filterAuditEvents(events, 'all')).toHaveLength(2);
  });

  it('tolerates malformed payloads', () => {
    expect(parseAuditEvents(null)).toEqual([]);
    expect(parseAuditEvents({ data: 'nope' })).toEqual([]);
  });
});
