import { expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { messagesFromDecision } from './messages.js';
import { providerMessages } from './provider-continuation.js';
import { ensureToolResultPairing, splitsMessageGroup } from './messageNormalization.js';
import { isValidCompaction, compactionDigest } from '../utils/compactBoundary.js';

const first = messagesFromDecision({ kind: 'tools', calls: [{ id: 'a', name: 'read', input: { path: 'a' } }], text: 'inspect',
  anthropicContent: [{ type: 'thinking', text: 'opaque', signature: 'signed' }, { type: 'text', text: 'inspect' }] }, { data: 'A' }, { id: 'group', index: 0, size: 2 });
const second = messagesFromDecision({ kind: 'tools', calls: [{ id: 'b', name: 'read', input: { path: 'b' } }] }, { data: 'B' }, { id: 'group', index: 1, size: 2 });
const user: ModelMessage = { role: 'user', content: 'inspect both' };

it('reassembles one native assistant and ordered tool results without changing durable pairs', () => {
  const stored = JSON.parse(JSON.stringify([user, ...first, ...second])) as ModelMessage[];
  const original = structuredClone(stored);
  const result = providerMessages({ provider: 'anthropic.messages' }, stored);
  expect(result.map(message => message.role)).toEqual(['user', 'assistant', 'tool']);
  expect(result[1]).toMatchObject({ content: [
    { type: 'reasoning', text: 'opaque', providerOptions: { anthropic: { signature: 'signed' } } },
    { type: 'text', text: 'inspect' }, { type: 'tool-call', toolCallId: 'a' }, { type: 'tool-call', toolCallId: 'b' },
  ] });
  expect(result[2]).toMatchObject({ content: [{ toolCallId: 'a' }, { toolCallId: 'b' }] });
  expect(JSON.stringify(result)).not.toContain('messageGroupId');
  expect(stored).toEqual(original);
  expect(providerMessages({ provider: 'deepseek.chat' }, stored)[1]).not.toEqual(result[1]);
  expect(JSON.stringify(providerMessages({ provider: 'deepseek.chat' }, stored))).not.toContain('signed');
});

it('does not guess untagged historical groups or add unexecuted calls to a committed prefix', () => {
  expect(providerMessages({ provider: 'anthropic.messages' }, [user, ...first])).toHaveLength(3);
  const untagged = messagesFromDecision({ kind: 'tools', calls: [{ id: 'c', name: 'read', input: {} }] }, 'ok');
  expect(providerMessages({ provider: 'anthropic.messages' }, [user, ...first, ...untagged])).toHaveLength(5);
  expect(() => providerMessages({}, [user, ...second])).toThrow('missing its original assistant prefix');
});

it('rejects missing, orphaned, duplicated and wrong-name tool results', () => {
  expect(() => ensureToolResultPairing([first[0]])).toThrow('pairing conflict');
  expect(() => ensureToolResultPairing([first[1]])).toThrow('pairing conflict');
  expect(() => ensureToolResultPairing([...first, ...first])).toThrow('pairing conflict');
  const wrong = messagesFromDecision({ kind: 'tools', calls: [{ id: 'a', name: 'different', input: {} }] }, 'wrong');
  expect(() => ensureToolResultPairing([first[0], wrong[1]])).toThrow('pairing conflict');
});

it('does not permit compaction to split siblings even though the first tool pair is closed', () => {
  const messages = [user, ...first, ...second];
  expect(splitsMessageGroup(messages, 3)).toBe(true);
  expect(isValidCompaction(messages, { covered: 3, summary: 'old', digest: compactionDigest(messages.slice(0, 3)) })).toBe(false);
  expect(splitsMessageGroup(messages, 5)).toBe(false);
});
