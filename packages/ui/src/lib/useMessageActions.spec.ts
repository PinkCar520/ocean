import { describe, expect, it } from 'vitest';
import {
  editableTextOf, resendParts, retrySourceOf, skillNameOf, skillPartsOf,
} from './useMessageActions';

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

// Edit/retry (docs/architecture/composer-message-flow.md): composer
// messages carry parts, and a failed turn leaves an assistant
// error last — both must still resolve to the user question.
describe('edit and retry source resolution', () => {
  it('editable text comes from text parts, not the skill pick', () => {
    expect(editableTextOf({
      role: 'user', content: 'stale',
      parts: [
        { type: 'skill', name: 'review', provider: 'ocean' },
        { type: 'text', text: 'review this' },
      ],
    })).toBe('review this');
    expect(editableTextOf({ role: 'user', content: 'plain' }))
      .toBe('plain');
    expect(editableTextOf({ role: 'user' })).toBe('');
  });

  it('retry finds the latest user message behind an assistant error', () => {
    const messages = [
      { id: 'u1', role: 'user', content: 'first' },
      { id: 'a1', role: 'assistant', content: 'ok' },
      { id: 'u2', role: 'user', content: 'second' },
      { id: 'a2', role: 'assistant', content: 'boom', error: 'boom' },
    ];
    expect(retrySourceOf(messages)?.id).toBe('u2');
    expect(retrySourceOf([])).toBeUndefined();
    expect(retrySourceOf([{ role: 'assistant', content: 'x' }]))
      .toBeUndefined();
  });
});
