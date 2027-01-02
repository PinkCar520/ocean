import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile, mkdir, utimes, readdir } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStore } from './session-store.js';

describe('CLI local session store', () => {
  let tempRoot: string;

  afterEach(async () => {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  });

  it('forks a conversation without inheriting the worktree or rewriting the original', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-session-fork-'));
    const store = new SessionStore(path.join(tempRoot, 'sessions'));
    const original = await store.create(tempRoot);
    await store.save(original.id, tempRoot, [{ role: 'user', content: 'Original prompt' }]);
    await store.saveWorktree(original.id, tempRoot, { path: '/fixture/worktree', branch: 'original' });
    const fork = await store.fork(original.id, tempRoot);
    expect(fork.id).not.toBe(original.id);
    expect(fork.worktree).toBeUndefined();
    expect(fork.messages).toEqual([{ role: 'user', content: 'Original prompt' }]);
    await store.save(fork.id, tempRoot, [...fork.messages, { role: 'user', content: 'Follow-up' }]);
    expect((await store.load(original.id, tempRoot)).messages).toEqual(fork.messages);
  });

  it('forks a private plan by value and never overwrites another session plan', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-session-plan-fork-'));
    const root = path.join(tempRoot, 'sessions');
    const store = new SessionStore(root);
    const original = await store.create(tempRoot);
    const source = await store.openPlanFile(original.id, tempRoot);
    await source.write('Inspect source first.', undefined, () => {});
    const fork = await store.fork(original.id, tempRoot, 'forked-plan');
    const destination = await new SessionStore(root).openPlanFile(fork.id, tempRoot);
    expect(destination.path).not.toBe(source.path);
    expect(destination.read()?.content).toBe('Inspect source first.');
    await destination.write('Fork only.', destination.read()?.digest, () => {});
    expect(source.read()?.content).toBe('Inspect source first.');
    await expect(store.fork(original.id, tempRoot, fork.id)).rejects.toThrow('already in use');
    expect(destination.read()?.content).toBe('Fork only.');
    const blank = await store.create(tempRoot);
    const blankFork = await store.fork(blank.id, tempRoot);
    expect((await store.openPlanFile(blankFork.id, tempRoot)).read()).toBeUndefined();
  });

  it('rotates plan document identity on clear and preserves it across resume', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-session-plan-clear-'));
    const root = path.join(tempRoot, 'sessions');
    const store = new SessionStore(root);
    const session = await store.create(tempRoot);
    const before = await store.openPlanFile(session.id, tempRoot);
    await before.write('Previous plan', undefined, () => {});
    await store.save(session.id, tempRoot, [], { resetPlanFile: true });
    const after = await new SessionStore(root).openPlanFile(session.id, tempRoot);
    expect(after.path).not.toBe(before.path);
    expect(after.read()).toBeUndefined();
    expect(before.read()?.content).toBe('Previous plan');
    const fork = await store.fork(session.id, tempRoot);
    expect((await store.openPlanFile(fork.id, tempRoot)).read()).toBeUndefined();
  });

  it('binds a private plan to the root session and rejects child and foreign session access', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-session-plan-'));
    const root = path.join(tempRoot, 'sessions');
    const store = new SessionStore(root);
    const original = await store.create(tempRoot);
    const plan = await store.openPlanFile(original.id, tempRoot);
    await plan.write('Root plan', undefined, () => {});
    const resumed = await new SessionStore(root).openPlanFile(original.id, tempRoot);
    expect(resumed.path).toBe(plan.path);
    expect(resumed.read()?.content).toBe('Root plan');
    const child = await store.create(tempRoot);
    await store.saveSubagent(child.id, tempRoot, {
      parentSessionId: original.id, toolCallId: 'call', agent: 'explore',
      inputDigest: 'fixture', status: 'prepared',
    });
    await expect(store.openPlanFile(child.id, tempRoot)).rejects.toThrow('child sessions');
    await expect(store.openPlanFile(original.id, path.join(tempRoot, 'other'))).rejects.toThrow('different workspace');
  });

  it('rejects duplicate creation of an existing legacy session without changing its workspace or history', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-session-identity-'));
    const root = path.join(tempRoot, 'sessions');
    const store = new SessionStore(root);
    const original = await store.create(tempRoot, 'Original', 'fixed-session');
    await store.save(original.id, tempRoot, [{ role: 'user', content: 'preserve legacy history' }]);
    const file = path.join(root, original.id + '.json');
    const legacy = await store.loadPersisted(original.id, tempRoot);
    delete legacy.transcript; delete legacy.messageChain;
    delete legacy.revision;
    await writeFile(file, JSON.stringify(legacy));
    const before = await readFile(file, 'utf8');
    const other = new SessionStore(root);
    await expect(other.create(path.join(tempRoot, 'other'), 'Replacement', original.id)).rejects.toThrow('already in use');
    expect(() => other.createDraft(tempRoot, 'Replacement', original.id)).toThrow('already in use');
    expect(await readFile(file, 'utf8')).toBe(before);
    await other.save(original.id, tempRoot, [...legacy.messages, { role: 'assistant', content: 'ordinary legacy resume' }]);
    expect((await store.load(original.id, tempRoot)).messages).toHaveLength(2);
  });

  it.each(['save', 'append'] as const)('rejects a competing draft at first %s without overwriting the winner', async mode => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-session-draft-race-'));
    const root = path.join(tempRoot, 'sessions');
    const a = new SessionStore(root), b = new SessionStore(root);
    const draft = b.createDraft(tempRoot, 'Competing draft', 'shared-id');
    expect(() => b.createDraft(tempRoot, 'Duplicate', draft.id)).toThrow('already in use');
    await a.create(tempRoot, 'Winner', draft.id);
    await a.save(draft.id, tempRoot, [{ role: 'user', content: 'winner history' }]);
    const before = await readFile(path.join(root, draft.id + '.json'), 'utf8');
    const messages = [{ role: 'user' as const, content: 'losing draft' }];
    const attempt = mode === 'save' ? b.save(draft.id, tempRoot, messages) : b.appendMessages(draft.id, tempRoot, 0, messages);
    await expect(attempt).rejects.toThrow('already in use');
    expect(await readFile(path.join(root, draft.id + '.json'), 'utf8')).toBe(before);
    expect((await a.load(draft.id, tempRoot)).messages).toEqual([{ role: 'user', content: 'winner history' }]);
  });

  it('persists and resumes complete model/tool messages with private file permissions', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-sessions-'));
    const store = new SessionStore(path.join(tempRoot, 'sessions'));
    const session = await store.create(path.join(tempRoot, 'workspace'));
    const messages = [
      { role: 'user', content: 'Review this change' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call-1', toolName: 'file_read', input: { path: 'a.ts' } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call-1', toolName: 'file_read', output: { content: 'code' } }] },
    ] as any;
    await store.save(session.id, session.workspace, messages);

    const resumed = await store.load(session.id, session.workspace);
    const fileInfo = await stat(path.join(tempRoot, 'sessions', `${session.id}.json`));
    expect(resumed.title).toBe('Review this change');
    expect(resumed.messages).toEqual(messages);
    expect(fileInfo.mode & 0o777).toBe(0o600);
    expect(await store.latestOrCreate(session.workspace)).toMatchObject({ id: session.id });
  });

  it('rejects a restored tool result belonging to another call', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-sessions-'));
    const store = new SessionStore(path.join(tempRoot, 'sessions'));
    const session = await store.create(tempRoot);
    await expect(store.save(session.id, tempRoot, [
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'missing', toolName: 'file_read', output: {} }] },
    ] as any)).rejects.toThrow('tool result');
  });

  it('restores persisted context in a separate Node process', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-sessions-'));
    const root = path.join(tempRoot, 'sessions');
    const store = new SessionStore(root);
    const session = await store.create(tempRoot);
    await store.save(session.id, tempRoot, [{ role: 'user', content: 'remember this' }]);
    const script = `import { SessionStore } from './src/utils/session-store.ts'; const s = await new SessionStore(process.argv[1]).load(process.argv[2], process.argv[3]); console.log(JSON.stringify(s.messages));`;
    const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, root, session.id, tempRoot], { cwd: process.cwd(), encoding: 'utf8' });
    expect(JSON.parse(output)).toEqual([{ role: 'user', content: 'remember this' }]);
  });

  it('scopes session lookup to the workspace and rejects path-shaped ids', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-sessions-'));
    const store = new SessionStore(path.join(tempRoot, 'sessions'));
    const session = await store.create(path.join(tempRoot, 'workspace-a'));
    await expect(store.load(session.id, path.join(tempRoot, 'workspace-b'))).rejects.toThrow('different workspace');
    await expect(store.load('../credentials', session.workspace)).rejects.toThrow('Invalid session id');
    expect(await readFile(path.join(tempRoot, 'sessions', `${session.id}.json`), 'utf-8')).toContain(session.id);
  });
});

it('persists provider usage and drops it when the transcript shrinks', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-usage-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  const messages = [{ role: 'user', content: 'first' }] as any;
  await store.save(session.id, root, messages);
  await store.saveUsage(session.id, root, { totalTokens: 120, messageCount: 1 });
  expect((await store.load(session.id, root)).usage).toEqual({ totalTokens: 120, messageCount: 1 });
  await expect(store.saveUsage(session.id, root, { totalTokens: -1, messageCount: 1 })).rejects.toThrow('usage');
  await expect(store.saveUsage(session.id, root, { totalTokens: 1, messageCount: 2 })).rejects.toThrow('usage');
  await store.save(session.id, root, []);
  expect((await store.load(session.id, root)).usage).toBeUndefined();
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects a corrupt persisted usage snapshot', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-usage-bad-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  const file = path.join(root, `${session.id}.json`);
  const raw = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...raw, usage: { totalTokens: 1, messageCount: 99 } }));
  await expect(store.load(session.id, root)).rejects.toThrow('usage');
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps the in-memory revision current after compaction and usage writes', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-meta-rev-'));
 try {
  const store = new SessionStore(root); let session = await store.create(root);
  session = await store.save(session.id, root, [{ role: 'user', content: 'one' }] as any);
  session = await store.saveCompaction(session.id, root, { covered: 0, digest: 'x', summary: 's' });
  session = await store.saveUsage(session.id, root, { totalTokens: 5, messageCount: 1 });
  await expect(store.save(session.id, root, [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }] as any)).resolves.toBeDefined();
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('recovers a completed tool journal when the turn snapshot was lost', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-journal-recover-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await store.save(session.id, root, [{ role: 'user', content: 'write it' }] as any);
  await store.executeToolCall(session.id, root, 'call-1', 'file_write', { path: 'a.txt' }, async () => ({ ok: true, path: 'a.txt' }));
  const recovered = await new SessionStore(root).load(session.id, root);
  expect(recovered.messages).toHaveLength(3);
  expect(recovered.messages[1]).toMatchObject({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call-1', toolName: 'file_write', input: { path: 'a.txt' } }] });
  expect(recovered.messages[2]).toMatchObject({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call-1', toolName: 'file_write', output: { ok: true, path: 'a.txt' } }] });
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not synthesize a result from an unknown journal and prunes only terminal old entries', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-journal-prune-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await store.save(session.id, root, [{ role: 'user', content: 'write it' }] as any);
  await expect(store.executeToolCall(session.id, root, 'call-unknown', 'file_write', { path: 'a' }, async () => { throw new Error('interrupted'); })).rejects.toThrow('interrupted');
  expect((await new SessionStore(root).load(session.id, root)).messages).toHaveLength(1);
  await store.executeToolCall(session.id, root, 'call-done', 'file_write', { path: 'b' }, async () => ({ ok: true }));
  const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
  for (const name of await readdir(root)) {
    if (name.startsWith('journal-')) await utimes(path.join(root, name), new Date(old), new Date(old));
  }
  expect(await store.pruneJournal()).toBe(1);
  expect((await readdir(root)).filter((name) => name.startsWith('journal-'))).toHaveLength(1);
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('marks a running subagent unknown when its heartbeat is stale despite a live PID', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-subagent-stale-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await store.saveSubagent(session.id, root, {
   ownerPid: process.pid, parentSessionId: 'parent', toolCallId: 'call', agent: 'review',
   inputDigest: 'digest', status: 'running',
  });
  const file = path.join(root, `${session.id}.json`);
  const raw = JSON.parse(await readFile(file, 'utf8'));
  raw.subagent.updatedAt = new Date(Date.now() - 60_000).toISOString();
  await writeFile(file, JSON.stringify(raw));
  expect((await store.load(session.id, root)).subagent?.status).toBe('unknown');
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects stale snapshot writes instead of silently losing another update', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-cas-'));
 try {
  const a = new SessionStore(root), b = new SessionStore(root);
  const s = await a.create(root);
  const stale = await b.load(s.id, root);
  await a.save(s.id, root, [{ role: 'user', content: 'first' }]);
  await expect((b as any).write({ ...stale, title: 'stale' })).rejects.toThrow('conflict');
  expect((await a.load(s.id, root)).messages).toEqual([{ role: 'user', content: 'first' }]);
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('loads legacy snapshots and ignores interrupted temporary and corrupt records', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-recovery-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  const legacy = { ...session }; delete legacy.revision; delete legacy.transcript; delete legacy.messageChain;
  await writeFile(path.join(root, `${session.id}.json`), JSON.stringify(legacy));
  await writeFile(path.join(root, `${session.id}.json.crash.ocean-tmp`), '{');
  await writeFile(path.join(root, 'broken.json'), '{');
  await mkdir(path.join(root, `${session.id}.json.lock`));
  expect((await store.load(session.id, root)).messages).toEqual([]);
  expect(await store.list(root)).toHaveLength(1);
  await expect(store.save(session.id, root, [])).rejects.toThrow('conflict');
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('applies configured retention and rejects invalid retention values', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-retention-'));
 try {
  const store = new SessionStore(root, { journalRetentionMs: 1000 });
  const session = await store.create(root);
  await store.executeToolCall(session.id, root, 'done', 'write', {}, async () => ({ ok: true }));
  for (const file of await readdir(root)) if (file.startsWith('journal-')) {
   const old = new Date(Date.now() - 2000); await utimes(path.join(root, file), old, old);
  }
  expect(await store.pruneJournal()).toBe(1);
  expect(() => new SessionStore(root, { journalRetentionMs: -1 })).toThrow('retention');
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('reconciles unknown journals only from an exact terminal provider result without executing again', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-reconcile-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await expect(store.executeToolCall(session.id, root, 'call', 'write', { a: 1 }, async () => { throw new Error('lost result'); })).rejects.toThrow();
  expect(await store.reconcileToolCall(session.id, root, 'call', async identity => ({ ...identity, state: 'unknown' }))).toBe(false);
  await expect(store.reconcileToolCall(session.id, root, 'call', async identity => ({ ...identity, inputDigest: 'wrong', state: 'succeeded', output: { ok: true } }))).rejects.toThrow('identity');
  expect(await store.reconcileToolCall(session.id, root, 'call', async identity => ({ ...identity, state: 'succeeded', output: { ok: true } }))).toBe(true);
  expect(await store.executeToolCall(session.id, root, 'call', 'write', { a: 1 }, async () => { throw new Error('must not execute'); })).toEqual({ ok: true });
 } finally { await rm(root, { recursive: true, force: true }); }
});


it('recovers a persisted failed terminal tool result without replaying its side effect', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-failed-journal-recover-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await store.save(session.id, root, [{ role: 'user', content: 'attempt tool' }] as any);
  let calls = 0;
  const result = { error: 'permission denied' };
  expect(await store.executeToolCall(session.id, root, 'failed-call', 'file_write', { path: 'blocked' }, async () => { calls++; return result; })).toEqual(result);
  const restored = await new SessionStore(root).load(session.id, root);
  expect(restored.messages).toHaveLength(3);
  expect(restored.messages[2]).toMatchObject({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'failed-call', toolName: 'file_write', output: result }] });
  expect(await store.executeToolCall(session.id, root, 'failed-call', 'file_write', { path: 'blocked' }, async () => { calls++; throw new Error('replayed'); })).toEqual(result);
  expect(calls).toBe(1);
 } finally { await rm(root, { recursive: true, force: true }); }
});


it('does not let a corrupt terminal receipt authorize Core recovery', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-terminal-receipt-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await store.save(session.id, root, [{ role: 'user', content: 'run tool' }] as any);
  await store.executeToolCall(session.id, root, 'integrity', 'fixture', { text: 'valid' }, async () => ({ ok: true }));
  const file = path.join(root, (await readdir(root)).find(name => name.startsWith('journal-'))!);
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  expect(await store.readToolCallJournal(session.id, root, 'integrity')).toMatchObject({ state: 'succeeded', output: { ok: true } });
  const { output, ...missingOutput } = receipt;
  await writeFile(file, JSON.stringify(missingOutput));
  await expect(store.readToolCallJournal(session.id, root, 'integrity')).rejects.toThrow('Invalid terminal tool journal');
  await writeFile(file, JSON.stringify({ ...receipt, input: { text: 'changed' } }));
  await expect(store.readToolCallJournal(session.id, root, 'integrity')).rejects.toThrow('Invalid terminal tool journal');
  await writeFile(file, JSON.stringify({ ...receipt, state: 'unknown', output: undefined }));
  await expect(store.readToolCallJournal(session.id, root, 'integrity')).resolves.toMatchObject({ state: 'unknown' });

  const large = { text: '界'.repeat(23000) }; // above 64 KiB in UTF-8
  await store.executeToolCall(session.id, root, 'digest-only', 'fixture', large, async () => ({ ok: 'large' }));
  const secondFile = (await readdir(root)).find(name => name.startsWith('journal-') && path.join(root, name) !== file)!;
  const digestOnly = JSON.parse(await readFile(path.join(root, secondFile), 'utf8'));
  expect(digestOnly).not.toHaveProperty('input');
  expect(await store.readToolCallJournal(session.id, root, 'digest-only')).toMatchObject({
   inputDigest: digestOnly.inputDigest, state: 'succeeded', output: { ok: 'large' },
  });
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('reconstructs a reconciled failed journal after a lost tool result', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-reconciled-failed-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await store.save(session.id, root, [{ role: 'user', content: 'run tool' }] as any);
  await expect(store.executeToolCall(session.id, root, 'failed-reconciled', 'remote_tool', { id: 1 }, async () => { throw new Error('connection lost'); })).rejects.toThrow('connection lost');
  expect(await store.reconcileToolCall(session.id, root, 'failed-reconciled', async identity => ({ ...identity, state: 'failed', output: { error: 'remote rejected' } }))).toBe(true);
  const recovered = await new SessionStore(root).load(session.id, root);
  expect(recovered.messages).toHaveLength(3);
  expect(recovered.messages[2]).toMatchObject({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'failed-reconciled', toolName: 'remote_tool', output: { error: 'remote rejected' } }] });
 } finally { await rm(root, { recursive: true, force: true }); }
});


it('ignores forged terminal journals with mismatched filenames or absent outputs', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-journal-integrity-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await store.save(session.id, root, [{ role: 'user', content: 'safe recovery' }] as any);
  await store.executeToolCall(session.id, root, 'real-call', 'file_read', { path: 'a' }, async () => ({ ok: true }));
  const journalName = (await readdir(root)).find(name => name.startsWith('journal-') && name.endsWith('.json'))!;
  const journal = JSON.parse(await readFile(path.join(root, journalName), 'utf8'));
  await writeFile(path.join(root, 'journal-forged.json'), JSON.stringify({ ...journal, toolCallId: 'forged-call', output: { ok: false } }));
  await writeFile(path.join(root, journalName), JSON.stringify({ ...journal, output: undefined }));
  const restored = await new SessionStore(root).load(session.id, root);
  expect(restored.messages).toEqual([{ role: 'user', content: 'safe recovery' }]);
 } finally { await rm(root, { recursive: true, force: true }); }
});


it('rejects a terminal journal whose persisted input no longer matches its digest', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-journal-digest-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await store.save(session.id, root, [{ role: 'user', content: 'run' }] as any);
  await store.executeToolCall(session.id, root, 'digest-call', 'file_write', { path: 'safe.txt' }, async () => ({ ok: true }));
  const journalName = (await readdir(root)).find(name => name.startsWith('journal-') && name.endsWith('.json'))!;
  const journal = JSON.parse(await readFile(path.join(root, journalName), 'utf8'));
  journal.input = { path: 'tampered.txt' };
  await writeFile(path.join(root, journalName), JSON.stringify(journal));
  expect((await new SessionStore(root).load(session.id, root)).messages).toEqual([{ role: 'user', content: 'run' }]);
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses to reuse a corrupted terminal result without executing the side effect', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-terminal-reuse-'));
 try {
  const store = new SessionStore(root);
  const session = await store.create(root);
  await store.save(session.id, root, [{ role: 'user', content: 'write once' }] as any);
  const input = { path: 'safe.txt' };
  await store.executeToolCall(session.id, root, 'terminal-call', 'file_write', input, async () => ({ ok: true }));
  const journalName = (await readdir(root)).find(name => name.startsWith('journal-') && name.endsWith('.json'))!;
  const journalPath = path.join(root, journalName);
  const journal = JSON.parse(await readFile(journalPath, 'utf8'));
  let executions = 0;
  for (const tampered of [
   { ...journal, output: undefined },
   { ...journal, input: { path: 'changed.txt' } },
   { ...journal, workspace: '/untrusted/workspace' },
  ]) {
   await writeFile(journalPath, JSON.stringify(tampered));
   await expect(store.executeToolCall(session.id, root, 'terminal-call', 'file_write', input, async () => {
    executions++;
    return { ok: false };
   })).rejects.toThrow('Invalid terminal tool journal');
  }
  expect(executions).toBe(0);
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('persists the original multimodal user input with the Core turn reservation', async () => {
 const root = await mkdtemp(path.join(os.tmpdir(),'ocean-reference-turn-'));
 try {
  const store = new SessionStore(root);
  const session = await store.create(root);
  const content = [{type:'text' as const,text:'inspect @a.png'}, {type:'image' as const,image:'data:image/png;base64,iVBORw0KGgo=',mediaType:'image/png'}];
  const runId = 'reference-reservation';
  await store.claimCoreTurn(session,runId,content);
  const loaded = await new SessionStore(root).loadPersisted(session.id,root);
  expect(loaded.messages).toEqual([{role:'user',content}]);
  expect(loaded.coreTurn).toMatchObject({runId,promptIndex:0});
  await store.releaseCoreTurn(session.id,root,runId);
 } finally { await rm(root,{recursive:true,force:true}); }
});


it('never resurrects an old terminal journal after clear or an equal-content rewrite', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-journal-branch-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    const messages = [{ role: 'user' as const, content: 'same prompt' }];
    await store.save(session.id, root, messages);
    await store.executeToolCall(session.id, root, 'old-call', 'fixture', {}, async () => ({ ok: true }));
    expect((await store.load(session.id, root)).messages).toHaveLength(3);
    await store.save(session.id, root, []);
    expect((await store.load(session.id, root)).messages).toEqual([]);
    await store.save(session.id, root, messages);
    expect((await store.load(session.id, root)).messages).toEqual(messages);
    expect((await store.loadPersisted(session.id, root)).messages).toEqual(messages);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('restores a parallel tail group in original call order only when all results have terminal evidence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-journal-parallel-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    const messages: import('ai').ModelMessage[] = [
      { role: 'user', content: 'read both' },
      { role: 'assistant', content: [
        { type: 'tool-call', toolCallId: 'first', toolName: 'file_read', input: { path: 'a' } },
        { type: 'tool-call', toolCallId: 'second', toolName: 'file_read', input: { path: 'b' } },
      ] },
    ];
    await store.save(session.id, root, messages);
    await store.executeToolCall(session.id, root, 'second', 'file_read', { path: 'b' }, async () => ({ data: 'B' }));
    expect((await store.load(session.id, root)).messages).toEqual(messages);
    await store.executeToolCall(session.id, root, 'first', 'file_read', { path: 'a' }, async () => ({ data: 'A' }));
    const restored = await new SessionStore(root).load(session.id, root);
    expect(restored.messages.slice(2)).toMatchObject([
      { role: 'tool', content: [{ toolCallId: 'first', output: { data: 'A' } }] },
      { role: 'tool', content: [{ toolCallId: 'second', output: { data: 'B' } }] },
    ]);
    expect((await store.loadPersisted(session.id, root)).messages).toEqual(messages);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not attach a terminal journal to a different call input', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-journal-mismatch-'));
  try {
    const store = new SessionStore(root), session = await store.create(root);
    const messages: import('ai').ModelMessage[] = [
      { role: 'user', content: 'read' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'read', toolName: 'file_read', input: { path: 'expected' } }] },
    ];
    await store.save(session.id, root, messages);
    await store.executeToolCall(session.id, root, 'read', 'file_read', { path: 'different' }, async () => ({ data: 'wrong' }));
    expect((await store.load(session.id, root)).messages).toEqual(messages);
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe('side chat sessions (docs/specs/workspace-panels.md)', () => {
  it('persists ownership, lists by parent, clears and deletes only side chats', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-side-chat-'));
    try {
      const store = new SessionStore(path.join(root, 'sessions'));
      const main = await store.create(root);
      await store.save(main.id, root, [{ role: 'user', content: 'main q' }]);
      const side = store.createDraft(root, 'Side chat', 'side-1');
      await store.save(side.id, root, [
        { role: 'user', content: 'side q' },
        { role: 'assistant', content: 'side a' },
      ], {
        sideChat: { parentSessionId: main.id, additionalDirectories: [root] },
        title: 'side q',
        turnSkills: ['review', null],
      });
      const other = store.createDraft(root, 'Side chat', 'side-2');
      await store.save(other.id, root, [{ role: 'user', content: 'other' }], {
        sideChat: { parentSessionId: 'someone-else' },
      });

      const listed = await new SessionStore(path.join(root, 'sessions'))
        .listSideChats(main.id);
      expect(listed.map((row) => row.id)).toEqual(['side-1']);
      expect(listed[0].title).toBe('side q');
      expect(listed[0].sideChat?.additionalDirectories).toEqual([root]);
      expect(listed[0].messages).toHaveLength(2);
      // Skill pick survives reload for edit/retry resend.
      expect(listed[0].turnSkills).toEqual(['review', null]);

      // Root-session surfaces refuse side chats.
      await expect(store.fork('side-1', root)).rejects.toThrow('child');
      await expect(store.saveSyncState('side-1', root, { enabled: true }))
        .rejects.toThrow('cannot be synced');
      const catalog = await store.listResumeCatalog(root, [], false);
      expect(catalog.map((row) => row.id)).not.toContain('side-1');
      expect(catalog.map((row) => row.id)).toContain(main.id);

      // Identity guards: wrong parent and main session are refused.
      await expect(store.deleteSideChat('side-1', 'someone-else'))
        .rejects.toThrow('not a side chat');
      await expect(store.deleteSideChat(main.id, main.id))
        .rejects.toThrow('not a side chat');
      await expect(store.save('side-1', root, [], {
        sideChat: { parentSessionId: 'someone-else' },
      })).rejects.toThrow('different main session');

      // /clear keeps the session and ownership, drops messages.
      expect(await store.clearSideChat('side-1', main.id)).toBe(true);
      const cleared = await store.listSideChats(main.id);
      expect(cleared).toHaveLength(1);
      expect(cleared[0].messages).toEqual([]);
      expect(cleared[0].turnSkills).toBeUndefined();

      expect(await store.deleteSideChat('side-1', main.id)).toBe(true);
      expect(await store.deleteSideChat('side-1', main.id)).toBe(false);
      expect(await store.listSideChats(main.id)).toEqual([]);
      // The main session is untouched throughout.
      expect((await store.load(main.id, root)).messages)
        .toEqual([{ role: 'user', content: 'main q' }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('main /clear (docs/specs/composer-message-flow.md)', () => {
  it('clears messages and pending record, keeps session and workspace', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-clear-'));
    try {
      const store = new SessionStore(path.join(root, 'sessions'));
      const main = await store.create(root);
      await store.save(main.id, root, [
        { role: 'user', content: 'q' },
        { role: 'assistant', content: 'a' },
      ]);
      await store.writePendingHistory({
        version: 1, sessionId: main.id, workspace: root,
        workspaceBound: true,
        turns: [{ role: 'user', content: 'unsaved' }],
        message: 'save failed',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      expect(await store.clearLocalMain(main.id)).toBe(true);
      const cleared = await new SessionStore(path.join(root, 'sessions'))
        .load(main.id, root);
      expect(cleared.messages).toEqual([]);
      expect(cleared.workspace).toBe(root);
      expect(await store.readPendingHistory(main.id)).toBeNull();

      // The next turn saves into the same session identity.
      await store.save(main.id, root, [
        { role: 'user', content: 'fresh start' },
      ]);
      expect((await store.load(main.id, root)).messages)
        .toEqual([{ role: 'user', content: 'fresh start' }]);

      // Missing is already clear; a side chat target is refused.
      expect(await store.clearLocalMain('missing-1')).toBe(false);
      const side = store.createDraft(root, 'Side chat', 'side-clear');
      await store.save(side.id, root, [{ role: 'user', content: 's' }], {
        sideChat: { parentSessionId: main.id },
      });
      await expect(store.clearLocalMain('side-clear'))
        .rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('session reliability (docs/specs/session-reliability.md)', () => {
  it('loads by id alone, lists/searches main sessions, archives, pins, renames, deletes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-reliability-'));
    try {
      const dir = path.join(root, 'sessions');
      const store = new SessionStore(dir);
      const main = store.createDraft(root, 'Alpha title', 'main-1');
      await store.save(main.id, root, [
        { role: 'user', content: 'find the needle here' },
        { role: 'assistant', content: 'found it' },
      ], { title: 'Alpha title' });
      const unbound = store.createDraft(root, 'Unbound', 'main-2');
      await store.save(unbound.id, root, [
        { role: 'user', content: 'no folder yet' },
      ], { title: 'Unbound', workspaceBound: false });
      const side = store.createDraft(root, 'Side', 'side-9');
      await store.save(side.id, root, [
        { role: 'user', content: 'needle in side chat' },
      ], { sideChat: { parentSessionId: 'main-1' }, title: 'Side' });
      await writeFile(path.join(dir, 'broken-1.json'), '{not json');
      await writeFile(path.join(dir, 'journal-tool.json'), '{}');

      // By id alone, whatever folder the caller guesses.
      const fresh = new SessionStore(dir);
      expect((await fresh.loadById('main-1')).workspace).toBe(root);
      await expect(fresh.loadById('missing-1')).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(fresh.loadById('broken-1')).rejects.toThrow();

      const scan = await fresh.listLocalMainSessions();
      expect(scan.sessions.map((row) => row.id).sort())
        .toEqual(['main-1', 'main-2']);
      expect(scan.unreadableCount).toBe(1);
      expect(scan.sessions.find((row) => row.id === 'main-1')?.workspacePath)
        .toBe(root);
      expect(scan.sessions.find((row) => row.id === 'main-2')?.workspacePath)
        .toBeNull();

      const bodyHit = await fresh.searchLocalMainSessions('needle');
      expect(bodyHit.hits.map((hit) => hit.id)).toEqual(['main-1']);
      expect(bodyHit.hits[0].matchIn).toBe('body');
      expect(bodyHit.hits[0].snippet).toContain('needle');
      expect(bodyHit.unreadableCount).toBe(1);
      const titleHit = await fresh.searchLocalMainSessions('alpha');
      expect(titleHit.hits[0].matchIn).toBe('title');

      expect(await fresh.setLocalPinned('main-1', true)).toBe(true);
      expect(await fresh.renameLocalMain('main-1', 'Renamed')).toBe(true);
      expect(await fresh.setLocalArchived('main-1', true)).toBe(true);
      const archivedScan = await fresh.listLocalMainSessions();
      const archivedRow = archivedScan.sessions
        .find((row) => row.id === 'main-1');
      expect(archivedRow?.archivedAt).toBeTruthy();
      expect(archivedRow?.pinned).toBe(true);
      expect(archivedRow?.title).toBe('Renamed');
      // Archived still searchable, with the archive mark on the row.
      const archivedHit = await fresh.searchLocalMainSessions('needle');
      expect(archivedHit.hits[0].archivedAt).toBeTruthy();
      expect(await fresh.setLocalArchived('main-1', false)).toBe(true);

      // Child sessions and missing files: refuse / already-there.
      await expect(fresh.setLocalArchived('side-9', true)).rejects.toThrow();
      await expect(fresh.deleteLocalMain('side-9')).rejects.toThrow();
      expect(await fresh.setLocalArchived('missing-1', true)).toBe(false);
      expect(await fresh.deleteLocalMain('missing-1')).toBe(false);

      expect(await fresh.deleteLocalMain('main-2')).toBe(true);
      await expect(fresh.loadById('main-2')).rejects.toMatchObject({
        code: 'ENOENT',
      });
      const remaining = await readdir(dir);
      expect(remaining.some((name) => name.startsWith('main-2'))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('session reliability repairs (docs/specs/session-reliability.md)', () => {
  it('unbound attribution upgrades on later bind; bound never re-homes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-rehome-'));
    try {
      const dir = path.join(root, 'sessions');
      const store = new SessionStore(dir);
      const draft = store.createDraft(root, 'Later bound', 'main-late');
      await store.save(draft.id, root, [
        { role: 'user', content: 'before folder' },
      ], { workspaceBound: false });
      expect((await store.loadById('main-late')).workspaceBound).toBe(false);

      const bound = path.join(root, 'project');
      await mkdir(bound, { recursive: true });
      const fresh = new SessionStore(dir);
      await fresh.save('main-late', bound, [
        { role: 'user', content: 'before folder' },
        { role: 'assistant', content: 'answer' },
        { role: 'user', content: 'after folder' },
      ], { workspaceBound: true });
      const upgraded = await fresh.loadById('main-late');
      expect(upgraded.workspace).toBe(bound);
      expect(upgraded.workspaceBound).toBe(true);
      const scan = await fresh.listLocalMainSessions();
      expect(scan.sessions[0].workspacePath).toBe(bound);

      // Once bound, a different folder is refused, not re-homed.
      await expect(fresh.save('main-late', root, [
        { role: 'user', content: 'elsewhere' },
      ], { workspaceBound: true })).rejects.toThrow('different workspace');
      expect((await fresh.loadById('main-late')).workspace).toBe(bound);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('deleting a main session cascades its local side chats', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-cascade-'));
    try {
      const dir = path.join(root, 'sessions');
      const store = new SessionStore(dir);
      const main = store.createDraft(root, 'Main', 'main-del');
      await store.save(main.id, root, [
        { role: 'user', content: 'main q' },
      ]);
      const side = store.createDraft(root, 'Side', 'side-del');
      await store.save(side.id, root, [
        { role: 'user', content: 'side q' },
      ], { sideChat: { parentSessionId: 'main-del' }, title: 'Side' });
      await store.writePendingHistory({
        version: 1, sessionId: 'side-del', workspace: root,
        workspaceBound: true,
        sideChat: { parentSessionId: 'main-del' },
        turns: [{ role: 'user', content: 'unsaved side' }],
        message: 'disk full',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      expect(await store.deleteLocalMain('main-del')).toBe(true);
      await expect(store.loadById('main-del')).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(store.loadById('side-del')).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(await store.listSideChats('main-del')).toEqual([]);
      expect(await store.readPendingHistory('side-del')).toBeNull();
      const remaining = await readdir(dir);
      expect(remaining.some((name) => name.startsWith('side-del')))
        .toBe(false);
      expect(remaining.some((name) => name.startsWith('main-del')))
        .toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('pending records persist, split scan counts, and mark truncation', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-pending-'));
    try {
      const dir = path.join(root, 'sessions');
      const store = new SessionStore(dir);
      const stamp = new Date().toISOString();
      await store.writePendingHistory({
        version: 1, sessionId: 'pend-1', workspace: root,
        workspaceBound: false,
        turns: [{ role: 'user', content: 'unsaved needle' }],
        message: 'disk full', archivedAt: stamp, pinned: true,
        createdAt: stamp, updatedAt: stamp,
      });
      // Pending files are not sessions and never count unreadable.
      const scan = await store.listLocalMainSessions();
      expect(scan.sessions).toEqual([]);
      expect(scan.unreadableCount).toBe(0);
      const recovered = await new SessionStore(dir).listPendingHistory();
      expect(recovered.records).toHaveLength(1);
      expect(recovered.records[0]).toMatchObject({
        sessionId: 'pend-1', archivedAt: stamp, pinned: true,
      });
      expect(recovered.unreadableCount).toBe(0);

      // Corrupt main vs corrupt side-chat manifest count apart.
      await writeFile(path.join(dir, 'broken-main.json'), '{not json');
      await writeFile(path.join(dir, 'broken-side.json'), JSON.stringify({
        version: 1, id: 'broken-side', workspace: root,
        sideChat: { parentSessionId: 'pend-1' },
        messages: 'not-an-array',
      }));
      const split = await store.listLocalMainSessions();
      expect(split.unreadableCount).toBe(1);
      expect(split.sideUnreadableCount).toBe(1);

      // Search truncation is explicit.
      for (let index = 0; index < 3; index += 1) {
        const draft = store.createDraft(root, `Hit ${index}`, `hit-${index}`);
        await store.save(draft.id, root, [
          { role: 'user', content: 'needle here' },
        ]);
      }
      const search = await store.searchLocalMainSessions('needle', 2);
      expect(search.hits).toHaveLength(2);
      expect(search.truncated).toBe(true);
      expect(search.sideUnreadableCount).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('unreadable local session files (docs/specs/session-reliability.md §2)', () => {
  it('names each unreadable file with its reason category, split main vs child', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-unreadable-'));
    try {
      const dir = path.join(root, 'sessions');
      const store = new SessionStore(dir);
      const good = store.createDraft(root, 'Good', 'good-1');
      await store.save(good.id, root, [{ role: 'user', content: 'hi' }]);
      await writeFile(path.join(dir, 'bad-json.json'), '{not json');
      await writeFile(path.join(dir, 'bad-format.json'), JSON.stringify({
        version: 99, id: 'bad-format', workspace: root, messages: [],
      }));
      await writeFile(path.join(dir, 'bad-record.json'), JSON.stringify({
        version: 1, id: 'bad-record', workspace: root,
        title: 'x', createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        messages: [{ role: 'tool', content: [{
          type: 'tool-result', toolCallId: 'orphan', toolName: 'bash',
          output: { type: 'text', value: 'x' },
        }] }],
      }));
      await writeFile(path.join(dir, 'bad-side.json'), JSON.stringify({
        version: 1, id: 'bad-side', workspace: root,
        sideChat: { parentSessionId: 'good-1' }, messages: 'nope',
      }));
      // Oversized: sparse content past the 20MiB cap.
      await writeFile(path.join(dir, 'too-big.json'),
        ' '.repeat(20 * 1024 * 1024 + 1));
      await writeFile(path.join(dir, 'bad-pending.pending.json'), '{nope');

      const scan = await new SessionStore(dir).listLocalMainSessions();
      expect(scan.sessions.map((row) => row.id)).toEqual(['good-1']);
      expect(scan.unreadableCount).toBe(4);
      expect(scan.sideUnreadableCount).toBe(1);
      const byName = Object.fromEntries(
        scan.unreadableFiles.map((file) => [file.fileName, file]));
      expect(byName['bad-json.json']).toMatchObject({
        reason: 'invalid-json', child: false });
      expect(byName['bad-format.json']).toMatchObject({
        reason: 'invalid-format', child: false });
      expect(byName['bad-record.json']).toMatchObject({
        reason: 'invalid-record', child: false });
      expect(byName['too-big.json']).toMatchObject({
        reason: 'too-large-or-unsafe', child: false });
      expect(byName['bad-side.json'].child).toBe(true);

      const pending = await new SessionStore(dir).listPendingHistory();
      expect(pending.unreadableCount).toBe(1);
      expect(pending.unreadableFiles).toEqual([{
        fileName: 'bad-pending.pending.json',
        reason: 'invalid-json', child: false,
      }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
