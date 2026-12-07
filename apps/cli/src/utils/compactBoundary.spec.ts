import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelMessage } from 'ai';
import { SessionStore } from './session-store.js';
import { compactionDigest, hasClosedToolPairs } from './compactBoundary.js';

it('records a compact boundary without rewriting preserved messages, restores it and appends new history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-compact-boundary-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    const messages: ModelMessage[] = [
      { role: 'user', content: 'old prompt' }, { role: 'assistant', content: 'old reply' },
      { role: 'user', content: 'preserved prompt' }, { role: 'assistant', content: 'preserved reply' },
    ];
    const initial = await store.save(session.id, root, messages);
    const file = join(root, session.id + '.jsonl');
    const prefix = await readFile(file, 'utf8');
    const snapshot = { covered: 2, digest: compactionDigest(messages.slice(0, 2)), summary: 'accepted summary' };
    const compacted = await store.saveCompaction(session.id, root, snapshot);
    const marker = compacted.compactBoundary!;
    expect(marker).toMatchObject({ parentUuid: null, logicalParentUuid: initial.messageChain!.headUuid,
      coveredHeadUuid: initial.messageChain!.entries[1].uuid, preservedSegment: {
        headUuid: initial.messageChain!.entries[2].uuid, anchorUuid: marker.uuid, tailUuid: initial.messageChain!.headUuid,
      } });
    const bytes = await readFile(file, 'utf8');
    expect(bytes.startsWith(prefix)).toBe(true);
    expect(bytes.trim().split('\n')).toHaveLength(5);
    const restored = await new SessionStore(root).loadPersisted(session.id, root);
    expect(restored.compactBoundary).toEqual(marker);
    expect(restored.messages).toEqual(messages);
    expect(restored.messageChain).toEqual(initial.messageChain);
    await store.saveUsage(session.id, root, { totalTokens: 10, messageCount: 4 });
    expect(await readFile(file, 'utf8')).toBe(bytes);
    const next = await store.appendMessages(session.id, root, 4, [{ role: 'user', content: 'continue' }]);
    expect(next.compactBoundary).toEqual(marker);
    const second = await store.saveCompaction(session.id, root, { covered: 4, digest: compactionDigest(messages), summary: 'new summary' });
    expect(second.compactBoundary?.uuid).not.toBe(marker.uuid);
    expect((await new SessionStore(root).loadPersisted(session.id, root)).compaction?.summary).toBe('new summary');
    const fork = await store.fork(session.id, root);
    expect(fork.compactBoundary?.sessionId).toBe(fork.id);
    expect(fork.compactBoundary?.uuid).not.toBe(second.compactBoundary?.uuid);
    await store.save(session.id, root, []);
    const cleared = await store.loadPersisted(session.id, root);
    expect(cleared.compactBoundary).toBeUndefined();
    expect(cleared.compaction).toBeUndefined();
    expect(cleared.messages).toEqual([]);
    const repeated = await store.save(session.id, root, messages);
    expect(repeated.compaction).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects a corrupted active preserved-segment anchor on restore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-compact-invalid-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    const messages: ModelMessage[] = [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'keep' }];
    await store.save(session.id, root, messages);
    const saved = await store.saveCompaction(session.id, root, { covered: 1, digest: compactionDigest(messages.slice(0, 1)), summary: 'summary' });
    const file = join(root, session.id + '.jsonl');
    const content = await readFile(file, 'utf8');
    const marker = saved.compactBoundary!;
    await writeFile(file, content.replace('"anchorUuid":"' + marker.uuid + '"', '"anchorUuid":"' + marker.logicalParentUuid + '"'));
    await expect(new SessionStore(root).loadPersisted(session.id, root)).rejects.toThrow('manual recovery is required');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not mistake repeated IDs or mismatched tool names for closed pairs', () => {
  const call: ModelMessage = { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'id', toolName: 'read', input: {} }] };
  const result: ModelMessage = { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'id', toolName: 'read', output: { type: 'text', value: 'ok' } }] };
  expect(hasClosedToolPairs([call, result, call, result])).toBe(true);
  expect(hasClosedToolPairs([call, result, call])).toBe(false);
  expect(hasClosedToolPairs([call, call, result])).toBe(false);
  expect(hasClosedToolPairs([call, { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'id', toolName: 'wrong', output: { type: 'text', value: 'ok' } }] }])).toBe(false);
});
