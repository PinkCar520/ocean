import { afterEach, expect, it, vi } from 'vitest';
import { createBufferedWriter } from './bufferedWriter.js';
afterEach(() => vi.useRealTimers());
it('drains deferred overflow and queued records exactly once in order on dispose', async () => {
  vi.useFakeTimers();
  const writes: string[] = [];
  const writer = createBufferedWriter({ writeFn: content => writes.push(content), maxBufferSize: 2 });
  writer.write('a');
  writer.write('b');
  writer.write('c');
  writer.dispose();
  await vi.runAllTimersAsync();
  expect(writes.join('')).toBe('abc');
});
it('flushes by interval and immediate mode without duplicate writes', async () => {
  vi.useFakeTimers();
  const writes: string[] = [];
  const writer = createBufferedWriter({ writeFn: content => writes.push(content), flushIntervalMs: 100 });
  writer.write('a');
  await vi.advanceTimersByTimeAsync(100);
  writer.dispose();
  const immediate = createBufferedWriter({ writeFn: content => writes.push(content), immediateMode: true });
  immediate.write('b');
  immediate.dispose();
  expect(writes).toEqual(['a', 'b']);
});

it('flushes at the UTF-8 byte threshold without splitting multibyte content', async () => {
  vi.useFakeTimers();
  const writes: string[] = [];
  const writer = createBufferedWriter({ writeFn: content => writes.push(content), maxBufferSize: 100, maxBufferBytes: 7, flushIntervalMs: 1000 });
  writer.write('诊');
  writer.write('断');
  expect(writes).toEqual([]);
  writer.write('🙂');
  await vi.advanceTimersByTimeAsync(0);
  expect(writes.join('')).toBe('诊断🙂');
  writer.dispose();
  await vi.runAllTimersAsync();
  expect(writes.join('')).toBe('诊断🙂');
});
