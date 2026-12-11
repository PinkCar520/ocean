import type { ModelMessage } from 'ai';
import { expect, it } from 'vitest';
import { MESSAGE_WINDOW_CAP, MESSAGE_WINDOW_STEP, resolveMessageWindow } from './messageWindow.js';

const records = (n: number): ModelMessage[] => Array.from({length:n}, (_, i) => ({role:'user',content:'message '+i}));

it('keeps the live fallback anchored until the reference-style batch threshold', () => {
  const messages = records(1000);
  const first = resolveMessageWindow(messages);
  expect(first.start).toBe(1000 - MESSAGE_WINDOW_CAP);
  const grown = [...messages, ...records(MESSAGE_WINDOW_STEP)];
  const stable = resolveMessageWindow(grown, first.anchor);
  expect(stable.start).toBe(first.start);
  const advanced = resolveMessageWindow([...grown, ...records(1)], stable.anchor);
  expect(advanced.start).toBe(1001 + MESSAGE_WINDOW_STEP - MESSAGE_WINDOW_CAP);
});

it('recovers from cloned transcripts, compaction and empty sessions', () => {
  const messages = records(100);
  const first = resolveMessageWindow(messages);
  expect(resolveMessageWindow(messages.map(item=>({...item})), first.anchor).start).toBe(first.start);
  expect(resolveMessageWindow(messages.slice(95), first.anchor).start).toBe(0);
  expect(resolveMessageWindow([], first.anchor)).toEqual({start:0,anchor:undefined});
});
