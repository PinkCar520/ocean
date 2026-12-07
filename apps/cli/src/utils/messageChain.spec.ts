import { expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { advanceMessageChain, assertMessageChain } from './messageChain.js';
import { SessionStore } from './session-store.js';

const user = (content: string): ModelMessage => ({ role: 'user', content });
const assistant = (content: string): ModelMessage => ({ role: 'assistant', content });

it('preserves committed prefix identities, but equal content at distinct positions is not deduplicated', () => {
  const messages = [user('same'), assistant('reply'), user('same')];
  const original = advanceMessageChain('session', undefined, messages);
  const appended = advanceMessageChain('session', original, [...messages, assistant('reply')]);
  expect(appended.entries.slice(0, 3)).toEqual(original.entries);
  expect(new Set(appended.entries.map(entry => entry.uuid)).size).toBe(4);
  expect(appended.entries[3].parentUuid).toBe(original.headUuid);
  expect(() => assertMessageChain('session', [...messages, assistant('reply')], appended)).not.toThrow();
  const rewound = advanceMessageChain('session', appended, messages.slice(0, 1));
  expect(rewound.entries).toEqual(original.entries.slice(0, 1));
  const replaced = advanceMessageChain('session', original, [messages[0], assistant('summary'), messages[2]]);
  expect(replaced.entries[0]).toEqual(original.entries[0]);
  expect(replaced.entries[2].uuid).not.toBe(original.entries[2].uuid);
  expect(replaced.entries[2].parentUuid).toBe(replaced.entries[1].uuid);
  expect(() => assertMessageChain('session', [messages[0], assistant('summary'), messages[2]], replaced)).not.toThrow();
});

it('rejects duplicate IDs, a broken parent, a wrong session, a stale head and changed content', () => {
  const messages = [user('inspect'), assistant('reply')];
  const good = advanceMessageChain('session', undefined, messages);
  for (const mutate of [
    (chain: typeof good) => { chain.entries[1].uuid = chain.entries[0].uuid; },
    (chain: typeof good) => { chain.entries[1].parentUuid = null; },
    (chain: typeof good) => { chain.sessionId = 'another'; },
    (chain: typeof good) => { chain.headUuid = null; },
  ]) {
    const broken = structuredClone(good); mutate(broken);
    expect(() => assertMessageChain('session', messages, broken)).toThrow('manual recovery is required');
  }
  expect(() => assertMessageChain('session', [messages[0], assistant('changed')], good)).toThrow('manual recovery is required');
});

it('persists identity with a Core reservation and tool pair, resumes across stores and isolates forks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-message-chain-'));
  try {
    const store = new SessionStore(root);
    const session = await store.create(root);
    await store.claimCoreTurn(session, 'run', 'inspect');
    const first = await store.loadPersisted(session.id, root);
    const pair: ModelMessage[] = [
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'one', toolName: 'peek', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'one', toolName: 'peek', output: { type: 'text', value: 'evidence' } }] },
    ];
    const next = await store.appendMessages(session.id, root, 1, pair);
    expect(next.messageChain?.entries[0]).toEqual(first.messageChain?.entries[0]);
    expect(next.messageChain?.entries[2].parentUuid).toBe(next.messageChain?.entries[1].uuid);
    const final: ModelMessage = { role: 'assistant', content: [{ type: 'reasoning', text: 'opaque continuation' }, { type: 'text', text: 'reply' }] };
    const saved = await store.appendMessages(session.id, root, 3, [final], { runId: 'run', runtimeRevision: 1, checks: ['verified'], previous: next.messages });
    await store.releaseCoreTurn(session.id, root, 'run');
    const restored = await new SessionStore(root).loadPersisted(session.id, root);
    expect(restored.messageChain).toEqual(saved.messageChain);
    expect(restored.messages).toEqual([user('inspect'), ...pair, final]);
    expect(restored.coreTurn?.finalText?.messageIndex).toBe(3);
    const fork = await store.fork(session.id, root);
    expect(fork.messageChain?.sessionId).toBe(fork.id);
    expect(fork.messageChain?.headUuid).not.toBe(restored.messageChain?.headUuid);
    expect(fork.messages).toEqual(restored.messages);
    expect(fork.coreTurn).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('reads a legacy session without mutation and materializes the chain on its first committed update', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-message-chain-legacy-'));
  try {
    const store = new SessionStore(root);
    const session = await store.create(root);
    const file = join(root, session.id + '.json');
    const legacy = JSON.parse(await readFile(file, 'utf8'));
    delete legacy.messageChain; delete legacy.transcript;
    legacy.messages = [user('legacy')];
    await writeFile(file, JSON.stringify(legacy));
    const before = await readFile(file, 'utf8');
    expect((await store.loadPersisted(session.id, root)).messageChain).toBeUndefined();
    expect(await readFile(file, 'utf8')).toBe(before);
    const migrated = await store.appendMessages(session.id, root, 1, [assistant('reply')]);
    expect(migrated.messageChain?.entries).toHaveLength(2);
    expect((await new SessionStore(root).loadPersisted(session.id, root)).messageChain).toEqual(migrated.messageChain);
  } finally { await rm(root, { recursive: true, force: true }); }
});
