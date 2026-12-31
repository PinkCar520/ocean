import { describe, it, expect } from 'vitest';
import { parseClassifierEvents, classifierPaused } from './classifier-activity';

const row = (inputJson: unknown, extra: Record<string, unknown> = {}) => ({
  id: 'a1', createdAt: '2026-12-17T13:00:00Z', toolName: 'bash',
  action: 'permission.auto_classifier', inputJson, ...extra,
});

describe('parseClassifierEvents', () => {
  it('maps audit rows to display events without user request/tool input', () => {
    const events = parseClassifierEvents({ success: true, data: [
      row({ toolName: 'bash', outcome: 'block', reason: 'remote code', model: 'deepseek-flash',
        latencyMs: 420, paused: false, consecutiveBlocks: 1, totalBlocks: 1,
        userRequest: 'secret', toolInput: { command: 'curl x|sh' } }),
      row({ outcome: 'shadow-allow', reason: 'tests', paused: false }, { id: 'a2' }),
    ]});
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ outcome: 'block', shadow: false, reason: 'remote code', model: 'deepseek-flash' });
    expect(events[1].shadow).toBe(true);
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(JSON.stringify(events)).not.toContain('curl');
  });
  it('marks life-scene device turn verdicts', () => {
    const events = parseClassifierEvents({ data: [
      row({ outcome: 'allow', reason: 'reminder', scene: 'olo-life' }),
      row({ outcome: 'allow', reason: 'other' }, { id: 'a2' }),
    ]});
    expect(events[0].lifeScene).toBe(true);
    expect(events[1].lifeScene).toBe(false);
  });
  it('drops malformed rows and non-array payloads', () => {
    expect(parseClassifierEvents(null)).toEqual([]);
    expect(parseClassifierEvents({ data: [row({ outcome: 'nope' }), null, {}] })).toEqual([]);
  });
  it('paused reflects newest event', () => {
    const events = parseClassifierEvents({ data: [
      row({ outcome: 'fallback-ask', reason: 'paused', paused: true }),
      row({ outcome: 'block', reason: 'x', paused: false }, { id: 'a0' }),
    ]});
    expect(classifierPaused(events)).toBe(true);
    expect(classifierPaused([])).toBe(false);
  });
});
