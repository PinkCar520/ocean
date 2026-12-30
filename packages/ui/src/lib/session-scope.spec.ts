import { describe, expect, it } from 'vitest';
import {
  activityPanelAvailable, shouldResetSessionScopedState,
} from './session-scope';

describe('session-scoped state isolation', () => {
  it('resets when moving to another conversation or a new draft', () => {
    expect(shouldResetSessionScopedState('a', 'b')).toBe(true);
    expect(shouldResetSessionScopedState('a', null)).toBe(true);
  });

  it('keeps draft state across the first send (null to id)', () => {
    expect(shouldResetSessionScopedState(null, 'a')).toBe(false);
    expect(shouldResetSessionScopedState(null, null)).toBe(false);
    expect(shouldResetSessionScopedState('a', 'a')).toBe(false);
  });
});

describe('activity panel availability', () => {
  it('hides in a new-chat draft', () => {
    expect(activityPanelAvailable({
      sessionId: null, messageCount: 0, submitted: false,
    })).toBe(false);
  });

  it('shows after the first message, on submit, and for sessions', () => {
    expect(activityPanelAvailable({
      sessionId: null, messageCount: 1, submitted: false,
    })).toBe(true);
    expect(activityPanelAvailable({
      sessionId: null, messageCount: 0, submitted: true,
    })).toBe(true);
    expect(activityPanelAvailable({
      sessionId: 's1', messageCount: 0, submitted: false,
    })).toBe(true);
  });
});
