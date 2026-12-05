import { expect, it } from 'vitest';
import { RecentDenials } from './recentDenials.js';
it('retains twenty real denied operations, deduplicates and avoids retaining arbitrary tool arguments', () => {
  const store = new RecentDenials();
  for (let i = 0; i < 25; i++) store.record({ invocationId: String(i), toolName: 'bash', input: { command: 'echo ' + i }, reason: 'denied' });
  expect(store.list()).toHaveLength(20);
  expect(store.list()[0].retryCommand).toBe('echo 24');
  store.record({ invocationId: '24', toolName: 'bash', input: { command: 'echo 24' }, reason: 'denied again' });
  expect(store.list()).toHaveLength(20);
  store.record({ invocationId: 'file', toolName: 'file_write', input: { content: 'secret' }, reason: 'denied' });
  expect(JSON.stringify(store.list())).not.toContain('secret');
  expect(store.list()[0].retryCommand).toBeUndefined();
  store.clear();
  expect(store.list()).toEqual([]);
});
