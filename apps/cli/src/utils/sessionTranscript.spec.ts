import { expect, it } from 'vitest';
import { appendFile, mkdtemp, readFile, rm, stat, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from './session-store.js';

it('appends only new messages and does not duplicate conversation bodies in the manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-jsonl-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    const manifest = join(root, session.id + '.json'), log = manifest + 'l';
    const first = await store.appendMessages(session.id, root, 0, [{ role: 'user', content: 'unique first' }]);
    const initial = await readFile(log, 'utf8');
    const next = await store.appendMessages(session.id, root, 1, [{ role: 'assistant', content: 'reply' }]);
    const appended = await readFile(log, 'utf8');
    expect(appended.startsWith(initial)).toBe(true);
    expect(appended.trim().split('\n')).toHaveLength(2);
    expect(next.messageChain?.entries[0]).toEqual(first.messageChain?.entries[0]);
    const raw = JSON.parse(await readFile(manifest, 'utf8'));
    expect(raw).not.toHaveProperty('messages');
    expect(raw).not.toHaveProperty('messageChain');
    expect(raw.transcript).toMatchObject({ bytes: Buffer.byteLength(appended), messageCount: 2 });
    await store.saveUsage(session.id, root, { totalTokens: 8, messageCount: 2 });
    expect(await readFile(log, 'utf8')).toBe(appended);
    expect((await new SessionStore(root).loadPersisted(session.id, root)).messages).toEqual(next.messages);
    if (process.platform !== 'win32') expect((await stat(log)).mode & 0o777).toBe(0o600);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('ignores an uncommitted torn tail and never infers a completed turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-jsonl-tail-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    await store.claimCoreTurn(session, 'run', 'inspect');
    const log = join(root, session.id + '.jsonl');
    const committed = await readFile(log, 'utf8');
    await appendFile(log, '{"type":"message","message":{"role":"assistant","content":"fake reply"}}\n{"torn":');
    const fresh = new SessionStore(root);
    const previous = await fresh.loadPersisted(session.id, root);
    expect(previous.messages).toEqual([{ role: 'user', content: 'inspect' }]);
    expect(previous.coreTurn?.finalText).toBeUndefined();
    const saved = await fresh.appendMessages(session.id, root, 1, [{ role: 'assistant', content: 'actual reply' }], {
      runId: 'run', runtimeRevision: 1, checks: ['verified'], previous: previous.messages,
    });
    expect(saved.coreTurn?.finalText).toBeDefined();
    const repaired = await readFile(log, 'utf8');
    expect(repaired.startsWith(committed)).toBe(true);
    expect(repaired).not.toContain('fake reply');
    expect(repaired).not.toContain('torn');
    expect((await fresh.loadPersisted(session.id, root)).messages).toEqual(saved.messages);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('selects the committed head after rewrite and clear', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-jsonl-head-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    await store.save(session.id, root, [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'old answer' }]);
    const rewritten = await store.save(session.id, root, [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'new answer' }]);
    expect((await new SessionStore(root).loadPersisted(session.id, root)).messages).toEqual(rewritten.messages);
    expect((await readFile(join(root, session.id + '.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(3);
    await store.save(session.id, root, []);
    expect((await new SessionStore(root).loadPersisted(session.id, root)).messages).toEqual([]);
    const next = await store.save(session.id, root, [{ role: 'user', content: 'fresh prompt' }]);
    expect(next.messageChain?.entries[0].parentUuid).toBeNull();
    expect((await new SessionStore(root).loadPersisted(session.id, root)).messages).toEqual(next.messages);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects committed content damage, truncation and a symlink', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-jsonl-corrupt-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    await store.appendMessages(session.id, root, 0, [{ role: 'user', content: 'original' }]);
    const log = join(root, session.id + '.jsonl'), original = await readFile(log, 'utf8');
    await writeFile(log, original.replace('original', 'tampered'));
    await expect(store.loadPersisted(session.id, root)).rejects.toThrow('manual recovery is required');
    await writeFile(log, original.slice(0, -1));
    await expect(store.loadPersisted(session.id, root)).rejects.toThrow('manual recovery is required');
    if (process.platform !== 'win32') {
      const other = join(root, 'unrelated');
      await writeFile(other, original, { mode: 0o600 });
      await rm(log);
      await symlink(other, log);
      await expect(store.loadPersisted(session.id, root)).rejects.toThrow('manual recovery is required');
      expect(await readFile(other, 'utf8')).toBe(original);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
