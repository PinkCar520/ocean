import { describe, expect, it } from 'vitest';
import { mergeDisplayMessages } from './display-messages';

describe('display message projection', () => {
  const history = [{ id: 'a', role: 'user', content: 'hello' }];
  it('normalizes streamed text parts without mutating input', () => {
    const live = [{ id: 'b', role: 'assistant', parts: [{ type: 'text', text: 'hi' }, { type: 'reasoning', text: 'private' }, { type: 'text', text: ' there' }] }];
    expect(mergeDisplayMessages(history, live, 'streaming').map(m => m.content)).toEqual(['hello', 'hi there']);
    expect(live[0]).not.toHaveProperty('content');
  });
  it('deduplicates persisted messages after streaming completes', () => {
    const live = [{ id: 'a', role: 'user', content: 'updated' }, { id: 'duplicate', role: 'user', content: 'hello' }, { id: 'b', role: 'assistant', content: 'hello' }];
    expect(mergeDisplayMessages(history, live, 'ready').map(m => m.id)).toEqual(['a', 'b']);
  });
  it('returns normalized history when no live messages remain', () => {
    expect(mergeDisplayMessages([{ id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'saved' }] }], [], 'ready')[0].content).toBe('saved');
  });
});
