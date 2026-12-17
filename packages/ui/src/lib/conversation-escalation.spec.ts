import { describe, expect, it } from 'vitest';
import { currentScene, latestEscalation, parseEscalationEvent } from './conversation-escalation';

const event = {
  kind: 'escalate', from: 'chat', to: 'work', trigger: 'model',
  sessionId: 's1', runId: 'r1', toolName: 'web_search',
};

describe('conversation escalation', () => {
  it('parses a valid escalation and rejects malformed values', () => {
    expect(parseEscalationEvent(event)?.toolName).toBe('web_search');
    expect(parseEscalationEvent({ ...event, to: 'code' })).toBeNull();
    expect(parseEscalationEvent({ ...event, trigger: 'router' })).toBeNull();
    expect(parseEscalationEvent(null)).toBeNull();
  });

  it('finds the latest escalation in stream data parts', () => {
    const data = [
      { type: 'data-conversation-escalation', data: event },
      { type: 'data-artifact', data: {} },
      { type: 'data-conversation-escalation', data: { ...event, runId: 'r2' } },
    ];
    expect(latestEscalation(data)?.runId).toBe('r2');
    expect(latestEscalation([])).toBeNull();
    expect(latestEscalation(undefined)).toBeNull();
  });

  it('derives scene from switch, escalation and pullback', () => {
    const parsed = parseEscalationEvent(event);
    expect(currentScene(parsed, true, null)).toBe('work');
    expect(currentScene(parsed, false, null)).toBe('chat');
    expect(currentScene(parsed, true, 'r1')).toBe('chat');
    expect(currentScene(null, true, null)).toBe('chat');
  });
});
