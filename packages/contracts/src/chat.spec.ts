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

  it('accepts owner-bound attachment refs (A1 + issue 2)', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const request = {
      messages: [{
        role: 'user',
        content: 'look at this',
        experimental_attachments: [
          { id, name: 'photo.png', contentType: 'image/png', url: `/api/attachments/${id}/content` },
        ],
      }],
    };
    expect(chatRequestSchema.parse(request)).toEqual(request);
  });

  it.each([
    'https://evil.example/steal.png',
    '//evil.example/steal.png',
    '/public/uploads/11111111-1111-4111-8111-111111111111.png',
    '/public/uploads/../secret.txt',
    '/etc/passwd',
    'data:image/png;base64,aGVsbG8=',
    // url id must match the ref id
    '/api/attachments/22222222-2222-4222-8222-222222222222/content',
  ])('rejects legacy/external/mismatched attachment url %s', (url) => {
    const request = {
      messages: [{
        role: 'user',
        content: 'x',
        experimental_attachments: [{
          id: '11111111-1111-4111-8111-111111111111',
          name: 'a.png', contentType: 'image/png', url,
        }],
      }],
    };
    expect(chatRequestSchema.safeParse(request).success).toBe(false);
  });

  it('rejects more than 10 attachments and malformed refs', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const ref = { id, name: 'a.png', contentType: 'image/png', url: `/api/attachments/${id}/content` };
    const many = { messages: [{ role: 'user', content: 'x', experimental_attachments: Array(11).fill(ref) }] };
    expect(chatRequestSchema.safeParse(many).success).toBe(false);
    const malformed = { messages: [{ role: 'user', content: 'x', experimental_attachments: [{ url: `/api/attachments/${id}/content` }] }] };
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
