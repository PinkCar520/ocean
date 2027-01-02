import { describe, expect, it } from 'vitest';
import { turnRailVisible } from './ConversationThumbnails';

describe('turnRailVisible', () => {
  const base = { width: 1200, height: 800, scrollHeight: 2400 };

  it('a single turn draws no lone tick on the left edge', () => {
    expect(turnRailVisible({ ...base, turnCount: 1 })).toBe(false);
    expect(turnRailVisible({ ...base, turnCount: 0 })).toBe(false);
  });

  it('two or more turns in a scrollable wide conversation show the rail', () => {
    expect(turnRailVisible({ ...base, turnCount: 2 })).toBe(true);
    expect(turnRailVisible({ ...base, turnCount: 9 })).toBe(true);
  });

  it('narrow or non-scrollable conversations hide the rail', () => {
    expect(turnRailVisible({ ...base, turnCount: 3, width: 800 })).toBe(false);
    expect(turnRailVisible({ ...base, turnCount: 3, scrollHeight: 800 }))
      .toBe(false);
  });
});
