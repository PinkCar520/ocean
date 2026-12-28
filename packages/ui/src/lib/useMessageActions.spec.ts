import { describe, expect, it } from 'vitest';
import { resendParts, skillNameOf, skillPartsOf } from './useMessageActions';

// Issue 12: regenerate / retry / edit-resend all rebuild the user
// message through resendParts + skillNameOf, so the original skill
// pick rides along and the retry turn restores skill activation.
describe('skill resend parts', () => {
  const withSkill = {
    role: 'user',
    content: 'review this',
    parts: [
      { type: 'skill', name: 'review', provider: 'ocean' },
      { type: 'text', text: 'review this' },
    ],
  };

  it('extracts the skill pick from a composer-shaped message', () => {
    expect(skillPartsOf(withSkill)).toEqual([
      { type: 'skill', name: 'review', provider: 'ocean' },
    ]);
    expect(skillNameOf(withSkill)).toBe('review');
  });

  it('rebuilds skill + edited text for an edit resend', () => {
    expect(resendParts(withSkill, 'review that instead')).toEqual([
      { type: 'skill', name: 'review', provider: 'ocean' },
      { type: 'text', text: 'review that instead' },
    ]);
  });

  it('plain messages resend as text only', () => {
    const plain = { role: 'user', content: 'hi', parts: [{ type: 'text', text: 'hi' }] };
    expect(skillNameOf(plain)).toBeUndefined();
    expect(resendParts(plain, 'hi')).toEqual([{ type: 'text', text: 'hi' }]);
    expect(resendParts({ role: 'user', content: 'hi' }, 'hi'))
      .toEqual([{ type: 'text', text: 'hi' }]);
  });

  it('malformed skill parts never ride a resend', () => {
    const malformed = {
      role: 'user',
      parts: [{ type: 'skill' }, { type: 'skill', name: '' }, null, 'x'],
    };
    expect(skillPartsOf(malformed)).toEqual([]);
    expect(skillNameOf(malformed)).toBeUndefined();
  });
});
