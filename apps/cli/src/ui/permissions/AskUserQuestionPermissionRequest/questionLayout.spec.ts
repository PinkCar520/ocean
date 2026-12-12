import { describe, expect, it } from 'vitest';
import { safeQuestionText, truncateToWidth } from './questionLayout.js';
import { cursorWidth } from '../../../utils/input/cursorWidth.js';

describe('reference question layout adapters', () => {
  it('keeps wide and joined graphemes intact', () => {
    expect(truncateToWidth('中文标题', 5)).toBe('中文…');
    expect(truncateToWidth('👨‍👩‍👧‍👦 abc', 2, '')).toBe('👨‍👩‍👧‍👦');
    expect(truncateToWidth('abc', 0)).toBe('');
    expect(cursorWidth(truncateToWidth('中文emoji🙂', 6))).toBeLessThanOrEqual(6);
  });
  it('does not render escape sequences or directional overrides as active controls', () => {
    expect(safeQuestionText('a\x1b[31mb\u202e')).not.toMatch(/[\x1b\u202e]/);
  });
});
