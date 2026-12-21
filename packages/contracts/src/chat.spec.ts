import { describe, expect, it } from 'vitest';

import { chatRequestSchema } from './index.js';

describe('chat compatibility contract', () => {
  it('accepts the current AI SDK request shape', () => {
    const request = {
      id: 'session_1',
      messages: [{ id: 'message_1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] }],
      modelId: 'gpt-5',
      sessionId: 'session_1',
      search: false,
      knowledge: true,
      parentId: null,
    };

    expect(chatRequestSchema.parse(request)).toEqual(request);
  });

  it('keeps unknown transport metadata during the compatibility window', () => {
    const request = { text: 'Hello', transportVersion: 2 };

    expect(chatRequestSchema.parse(request)).toEqual(request);
  });

  it('rejects an empty request', () => {
    expect(chatRequestSchema.safeParse({ messages: [] }).success).toBe(false);
  });

  it('accepts local upload attachment refs (A1)', () => {
    const request = {
      messages: [{
        role: 'user',
        content: 'look at this',
        experimental_attachments: [
          { name: 'photo.png', contentType: 'image/png', url: '/public/uploads/9f2c-uuid.png' },
          { name: 'notes.md', contentType: 'text/markdown', url: '/public/uploads/abc123.md' },
        ],
      }],
    };
    expect(chatRequestSchema.parse(request)).toEqual(request);
  });

  it.each([
    'https://evil.example/steal.png',
    '//evil.example/steal.png',
    '/public/uploads/../secret.txt',
    '/public/uploads/sub/dir.png',
    '/etc/passwd',
    'data:image/png;base64,aGVsbG8=',
  ])('rejects non-upload attachment url %s', (url) => {
    const request = {
      messages: [{
        role: 'user',
        content: 'x',
        experimental_attachments: [{ name: 'a.png', contentType: 'image/png', url }],
      }],
    };
    expect(chatRequestSchema.safeParse(request).success).toBe(false);
  });

  it('rejects more than 10 attachments and malformed refs', () => {
    const ref = { name: 'a.png', contentType: 'image/png', url: '/public/uploads/a.png' };
    const many = { messages: [{ role: 'user', content: 'x', experimental_attachments: Array(11).fill(ref) }] };
    expect(chatRequestSchema.safeParse(many).success).toBe(false);
    const malformed = { messages: [{ role: 'user', content: 'x', experimental_attachments: [{ url: '/public/uploads/a.png' }] }] };
    expect(chatRequestSchema.safeParse(malformed).success).toBe(false);
  });
});

it('accepts independent planning and interaction values, rejects internal policy names', () => {
  for (const interactionMode of ['manual', 'auto', 'bypass']) {
    expect(chatRequestSchema.safeParse({ text: 'inspect', interactionMode, planOnly: true }).success).toBe(true);
  }
  for (const interactionMode of ['plan', 'acceptEdits', 'dontAsk', 'bypassPermissions']) {
    expect(chatRequestSchema.safeParse({ text: 'inspect', interactionMode }).success).toBe(false);
  }
  expect(chatRequestSchema.safeParse({ text: 'inspect', planOnly: 'false' }).success).toBe(false);
});
