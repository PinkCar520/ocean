import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, mkdir, symlink } from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { acquireProcessLock, withProcessFileLock } from './file-system.js';
import { FileRuntimeEventStore } from './runtime-event-store.js';
import { SessionStore } from './session-store.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'ocean-process-lock-')); roots.push(dir); return dir;
}
function exitedOwner(file: string): { token: string; pid: number } {
  const token = randomUUID();
  const child = spawnSync(process.execPath, ['-e',
    "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({version:1, token:process.argv[2],pid:process.pid,host:require('node:os').hostname()}), {mode:0o600,flag:'wx'})",
    file, token], { timeout: 10000 });
  if (child.error || child.status !== 0 || !child.pid) throw new Error('Cannot create exited lock owner fixture');
  return { token, pid: child.pid };
}
it('fences concurrent writers and refuses a live owner, including a second release', async () => {
  const file = join(await root(), 'writer.lock');
  const release = await acquireProcessLock(file);
  await expect(acquireProcessLock(file)).rejects.toMatchObject({ code: 'EEXIST' });
  await release();
  const successor = await acquireProcessLock(file);
  await expect(release()).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(acquireProcessLock(file)).rejects.toMatchObject({ code: 'EEXIST' });
  await successor();
});
it('reclaims an exited owner once without deleting a concurrent successor', async () => {
  const file = join(await root(), 'writer.lock');
  const old = exitedOwner(file);
  const results = await Promise.allSettled([acquireProcessLock(file), acquireProcessLock(file)]);
  const wins = results.filter((x): x is PromiseFulfilledResult<() => Promise<void>> => x.status === 'fulfilled');
  expect(wins).toHaveLength(1);
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ pid: process.pid });
  expect(JSON.parse(await readFile(file, 'utf8')).token).not.toBe(old.token);
  await expect(acquireProcessLock(file)).rejects.toMatchObject({ code: 'EEXIST' });
  await wins[0].value();
});
it('shares the same lock protocol with the existing callback API', async () => {
  const file = join(await root(), 'writer');
  const lock = file + '.lock';
  exitedOwner(lock);
  await expect(withProcessFileLock(file, async () => {
    // Both entry points use the identical on-disk owner identity.
    await expect(acquireProcessLock(lock)).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(withProcessFileLock(file, async () => 'must not enter', { timeoutMs: 30, staleMs: 0 })).rejects.toThrow('conflict');
    return 'recovered';
  })).resolves.toBe('recovered');
  const release = await acquireProcessLock(lock);
  await expect(withProcessFileLock(file, async () => 'must not enter', { timeoutMs: 0 })).rejects.toThrow('conflict');
  await release();
});
it('preserves legacy, foreign-host, damaged and interrupted reclamation locks', async () => {
  const dir = await root();
  const empty = join(dir, 'empty.lock');
  await writeFile(empty, '', { mode: 0o600 });
  await expect(acquireProcessLock(empty)).rejects.toMatchObject({ code: 'EEXIST' });
  const legacy = join(dir, 'legacy.lock');
  await mkdir(legacy);
  await expect(acquireProcessLock(legacy)).rejects.toMatchObject({ code: 'EEXIST' });
  const foreign = join(dir, 'foreign.lock');
  const { pid } = exitedOwner(foreign);
  await writeFile(foreign, JSON.stringify({ version: 1, token: randomUUID(), pid, host: hostname() + '-other' }));
  await expect(acquireProcessLock(foreign)).rejects.toMatchObject({ code: 'EEXIST' });
  const interrupted = join(dir, 'interrupted.lock');
  const { token } = exitedOwner(interrupted);
  await writeFile(interrupted + '.reap-' + token, '', { mode: 0o600 });
  await expect(acquireProcessLock(interrupted)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(JSON.parse(await readFile(interrupted, 'utf8')).token).toBe(token);
  if (process.platform !== 'win32') {
    const link = join(dir, 'link.lock');
    await symlink(foreign, link);
    await expect(acquireProcessLock(link)).rejects.toMatchObject({ code: 'EEXIST' });
  }
});
it('recovers the real Session and Runtime writer paths without discarding data or CAS', async () => {
  const dir = await root();
  const sessions = new SessionStore(dir);
  const session = await sessions.create(dir);
  await sessions.save(session.id, dir, [{ role: 'user', content: 'original prompt' }]);
  exitedOwner(join(dir, session.id + '.json.lock'));
  await sessions.appendMessages(session.id, dir, 1, [{ role: 'assistant', content: 'saved reply' }]);
  expect((await sessions.loadPersisted(session.id, dir)).messages.map(m => m.content)).toEqual(['original prompt', 'saved reply']);
  await expect(sessions.appendMessages(session.id, dir, 1, [])).rejects.toThrow('revision conflict');

  const events = new FileRuntimeEventStore(dir);
  const runId = 'lock-recovery';
  const at = new Date().toISOString();
  await events.append(runId, 0, [{ type: 'run.created', runId, at }]);
  exitedOwner(join(dir, 'runtime-' + createHash('sha256').update(runId).digest('hex') + '.json.lock'));
  await expect(events.append(runId, 1, [{ type: 'run.transitioned', runId, at, from: 'created', to: 'preparing_context' }])).resolves.toBe(2);
  await expect(events.append(runId, 1, [])).rejects.toThrow('revision conflict');
  expect(await events.read(runId)).toHaveLength(2);
});
it('recovers a query-only reconciliation lock without repeating the original tool effect', async () => {
  const dir = await root();
  const sessions = new SessionStore(dir);
  const session = await sessions.create(dir);
  let calls = 0;
  await expect(sessions.executeToolCall(session.id, dir, 'effect', 'remote', {}, async () => {
    calls++; throw new Error('lost response');
  })).rejects.toThrow('lost response');
  const key = createHash('sha256').update(JSON.stringify([session.id, 'effect'])).digest('hex');
  exitedOwner(join(dir, 'journal-' + key + '.json.reconcile-lock'));
  await expect(sessions.reconcileToolCall(session.id, dir, 'effect', async identity => ({ ...identity, state: 'unknown' }))).resolves.toBe(false);
  await expect(sessions.reconcileToolCall(session.id, dir, 'effect', async identity => ({ ...identity, state: 'succeeded', output: { verified: true } }))).resolves.toBe(true);
  await expect(sessions.executeToolCall(session.id, dir, 'effect', 'remote', {}, async () => { calls++; throw new Error('replayed'); })).resolves.toEqual({ verified: true });
  expect(calls).toBe(1);
});
