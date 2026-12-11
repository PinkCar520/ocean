import { expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { groupMessagesByApiRound, selectCompactionBoundary } from './grouping.js';

it('keeps interleaved siblings and settled receipts in their native API round', () => {
  const rows: ModelMessage[] = [{ role: 'user', content: 'inspect' }];
  for (let i = 0; i < 2; i++) rows.push(
    { role: 'assistant', providerOptions: { ocean: { messageGroupId: 'round', messageGroupIndex: i, messageGroupSize: 2 } },
      content: [{ type: 'tool-call', toolCallId: 'call-'+i, toolName: 'file_read', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call-'+i, toolName: 'file_read', output: { type: 'text', value: 'ok' } }] },
  );
  rows.push({ role: 'assistant', content: 'finished' });
  expect(groupMessagesByApiRound(rows).map(group => group.length)).toEqual([1,4,1]);
  expect(selectCompactionBoundary(rows, { floor: 1, maxCut: 5, preferred: 3, userBoundary: false, suffixFits: () => true })).toBe(5);
  expect(selectCompactionBoundary(rows, { floor: 1, maxCut: 4, preferred: 3, userBoundary: false, suffixFits: () => true })).toBe(-1);
});
