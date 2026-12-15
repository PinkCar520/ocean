import { expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { messagesFromDecision } from './messages.js';
import { providerMessages } from './provider-continuation.js';
import { ensureToolResultPairing, splitsMessageGroup, projectToolResultsForModel, projectModelRequestMessages } from './messageNormalization.js';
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

it('projects only presentation metadata from historical tool receipts without mutating them', () => {
  const receipt = { data: { checkpointId: 'cp', path: 'a.ts', replaced: true, ui: { domain: 'keep' } },
    ui: { uiType: 'file_preview', props: { content: 'UI_ONLY'.repeat(10000) } },
    persistedOutput: { filepath: 'result.json', digest: 'abc', originalSize: 70000 } };
  const history = messagesFromDecision({ kind: 'tools', calls: [{ id: 'edit', name: 'file_edit', input: {} }] }, receipt);
  const original = structuredClone(history);
  const projected = providerMessages({}, history);
  expect(projected[1]).toMatchObject({ content: [{ toolCallId: 'edit', output: { type: 'json', value: {
    data: receipt.data, persistedOutput: receipt.persistedOutput,
  } } }] });
  expect(JSON.stringify(projected)).not.toContain('UI_ONLY');
  expect(history).toEqual(original);
  expect(projectToolResultsForModel(projected)).toEqual(projected);
});

it('preserves errors and actual read content, and leaves non-envelope results unchanged', () => {
  const actual = { data: { content: 'actual source' }, error: 'read warning', ui: { uiType: 'file_preview', props: { content: 'duplicate' } } };
  const history = messagesFromDecision({ kind: 'tools', calls: [{ id: 'read', name: 'file_read', input: {} }] }, actual);
  expect(providerMessages({}, history)[1]).toMatchObject({ content: [{ output: { value: { data: actual.data, error: actual.error } } }] });
  const raw = messagesFromDecision({ kind: 'tools', calls: [{ id: 'raw', name: 'mcp_test', input: {} }] }, { ui: { uiType: 'custom', props: {} } });
  expect(projectToolResultsForModel(raw)).toEqual(raw);
});

it('deduplicates identical reads only while their actual content anchor survives in the request', () => {
  const source = 'actual source '.repeat(3000);
  const read = (id: string, content: string, offset = 0) => messagesFromDecision({
    kind: 'tools', calls: [{ id, name: 'file_read', input: { path: 'file.ts', offset } }],
  }, { data: { path: '/workspace/file.ts', content, offset, linesRead: 20, totalLines: 20, truncated: false },
    ui: { uiType: 'file_preview', props: { content } } });
  const first = read('a', source), second = read('b', source);
  const stored = [...first, ...second];
  const original = structuredClone(stored);
  const projected = providerMessages({}, stored);
  expect(projected[3]).toMatchObject({ content: [{ output: { value: { data: { unchangedFromToolCallId: 'a' } } } }] });
  expect(JSON.stringify(projected[3])).not.toContain(source);
  expect(JSON.stringify(projected[1])).toContain(source);
  expect(stored).toEqual(original);
  expect(projectModelRequestMessages(projected)).toEqual(projected);
  expect(JSON.stringify(providerMessages({}, second))).toContain(source);
  expect(JSON.stringify(providerMessages({}, [...first, ...read('changed', source + 'modified')]))).not.toContain('unchangedFromToolCallId');
  expect(JSON.stringify(providerMessages({}, [...first, ...read('range', source, 1)]))).not.toContain('unchangedFromToolCallId');
  // The summary source must not contain a stub whose anchor can be trimmed.
  expect(JSON.stringify(projectToolResultsForModel(stored)[3])).toContain(source);
});
