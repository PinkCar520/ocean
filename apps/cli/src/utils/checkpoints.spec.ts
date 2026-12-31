import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
let checkpointHome: string;
beforeEach(async () => {
  checkpointHome = await mkdtemp(join(tmpdir(), 'ocean-history-home-'));
  vi.stubEnv('HOME', checkpointHome);
  vi.stubEnv('USERPROFILE', checkpointHome);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(checkpointHome, { recursive: true, force: true }); });
import { Checkpoints, isCheckpointExempt } from '@ocean/local-tools/utils/checkpoints.js';
describe('file checkpoints', () => {
  it('rolls back create/modify/delete and protects subsequent user edits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-cp-'));
    try {
      const cp = new Checkpoints({ cwd: root, userId: 'u', sessionId: 's' });
      await writeFile(join(root, 'a'), 'old');
      const id = await cp.change([{ path: 'a', content: 'new' }, { path: 'b', content: 'created' }]);
      await writeFile(join(root, 'b'), 'user');
      await expect(cp.rollback(id)).rejects.toThrow('conflict');
      expect(await readFile(join(root, 'a'), 'utf8')).toBe('new');
      await writeFile(join(root, 'b'), 'created');
      await cp.rollback(id);
      expect(await readFile(join(root, 'a'), 'utf8')).toBe('old');
      await expect(readFile(join(root, 'b'))).rejects.toThrow();
      const deletion = await cp.change([{ path: 'a', content: null }]);
      await cp.rollback(deletion);
      expect(await readFile(join(root, 'a'), 'utf8')).toBe('old');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

import { execFileSync } from 'node:child_process';
import { createFileWriteTool } from '@ocean/local-tools/tools/core-tools.js';
import { mkdir } from 'node:fs/promises';
it('persists tool identity and rolls back a controlled write in a separate process', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-process-'));
  try {
    await writeFile(join(root, 'source.ts'), 'export const value = 1;');
    const result = await createFileWriteTool().execute({ path: 'source.ts', content: 'export const value = 2;' }, { cwd: root, userId: 'u', sessionId: 's', runId: 'r', toolCallId: 't' });
    expect(result.error).toBeUndefined();
    const id = (result.data as any).checkpointId;
    const cp = new Checkpoints({ cwd: root, userId: 'u', sessionId: 's' });
    expect(await cp.get(id)).toMatchObject({ runId: 'r', toolCallId: 't', status: 'applied' });
    const script = `import {Checkpoints} from '@ocean/local-tools/utils/checkpoints.js'; const cp=new Checkpoints({cwd:process.argv[1],userId:'u',sessionId:'s'}); await cp.rollback(process.argv[2]); console.log((await cp.get(process.argv[2])).status);`;
    expect(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, root, id], { encoding: 'utf8' }).trim()).toBe('rolled_back');
    expect(await readFile(join(root, 'source.ts'), 'utf8')).toBe('export const value = 1;');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('does not modify the target when snapshot persistence fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-fail-'));
  try {
    await writeFile(join(root, 'source'), 'old');
    await writeFile(join(checkpointHome, '.ocean'), 'not a directory');
    const result = await createFileWriteTool().execute({ path: 'source', content: 'new' }, { cwd: root, userId: 'u', sessionId: 's' });
    expect(result.error).toBeDefined();
    expect(await readFile(join(root, 'source'), 'utf8')).toBe('old');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('recognizes partially rolled back files and safely completes recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-interrupted-'));
  try {
    const cp = new Checkpoints({ cwd: root, userId: 'u', sessionId: 's' });
    await writeFile(join(root, 'a'), 'old-a');
    await writeFile(join(root, 'b'), 'old-b');
    const id = await cp.change([{ path: 'a', content: 'new-a' }, { path: 'b', content: 'new-b' }]);
    const record = await cp.get(id);
    record.status = 'rolling_back';
    // Simulate a crash between restoring the first and second file.
    await (cp as any).save(record);
    await writeFile(join(root, 'a'), 'old-a');
    await cp.rollback(id);
    expect(await readFile(join(root, 'b'), 'utf8')).toBe('old-b');
    expect((await cp.get(id)).status).toBe('rolled_back');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('recovers after a rollback process exits between two file restores', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-crash-'));
  try {
    const cp = new Checkpoints({ cwd: root, userId: 'u', sessionId: 's' });
    await writeFile(join(root, 'a'), 'old-a');
    await writeFile(join(root, 'b'), 'old-b');
    const id = await cp.change([{ path: 'a', content: 'new-a' }, { path: 'b', content: 'new-b' }]);
    const script = `import {Checkpoints} from '@ocean/local-tools/utils/checkpoints.js'; const cp=new Checkpoints({cwd:process.argv[1],userId:'u',sessionId:'s'}); const original=cp.write.bind(cp); cp.write=async (...args)=>{await original(...args); process.exit(77)}; await cp.rollback(process.argv[2]);`;
    try { execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, root, id]); throw new Error('Expected interrupted process'); }
    catch (error) { expect((error as any).status).toBe(77); }
    expect((await cp.get(id)).status).toBe('rolling_back');
    expect(await readFile(join(root, 'a'), 'utf8')).toBe('old-a');
    expect(await readFile(join(root, 'b'), 'utf8')).toBe('new-b');
    await cp.rollback(id);
    expect(await readFile(join(root, 'b'), 'utf8')).toBe('old-b');
  } finally { await rm(root, { recursive: true, force: true }); }
});

import { symlink } from 'node:fs/promises';
it('rejects stale edits, symlink targets, and paths outside the workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-path-'));
  try {
    const cp = new Checkpoints({ cwd: root, userId: 'u', sessionId: 's' });
    await writeFile(join(root, 'source'), 'user edit');
    await expect(cp.change([{ path: 'source', content: 'agent', expectedBefore: 'stale' }])).rejects.toThrow('conflict');
    await symlink(join(root, 'source'), join(root, 'alias'));
    await expect(cp.change([{ path: 'alias', content: 'agent' }])).rejects.toThrow('symlink');
    await expect(cp.change([{ path: '../outside', content: 'agent' }])).rejects.toThrow('outside');
    expect(await readFile(join(root, 'source'), 'utf8')).toBe('user edit');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects a change made after atomic staging but before replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-window-'));
  try {
    const { atomicWriteFile } = await import('./file-system.js');
    const file = join(root, 'a'); await writeFile(file, 'old');
    await expect(atomicWriteFile(file, 'agent', { beforeCommit: async () => { await writeFile(file, 'user'); } })).rejects.toThrow('conflict');
    expect(await readFile(file, 'utf8')).toBe('user');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects a competing process while a workspace mutation holds the lock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-compete-'));
  try {
    const { withProcessFileLock } = await import('./file-system.js');
    const canonical = await import('node:fs/promises').then(fs => fs.realpath(root));
    const workspaceKey = createHash('sha256').update(canonical).digest('hex');
    const store = join(checkpointHome, '.ocean', 'checkpoints', workspaceKey);
    await mkdir(store, { recursive: true, mode: 0o700 });
    await writeFile(join(root, 'a'), 'user');
    await withProcessFileLock(join(store, '.workspace.lock'), async () => {
      const script = `import {Checkpoints} from '@ocean/local-tools/utils/checkpoints.js'; try {await new Checkpoints({cwd:process.argv[1],userId:'other',sessionId:'other'}).change([{path:'a',content:'overwritten'}]);process.exitCode=2;} catch(e){console.log(e.message);}`;
      expect(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, root], { encoding: 'utf8' })).toContain('conflict');
    });
    expect(await readFile(join(root, 'a'), 'utf8')).toBe('user');
    const cp = new Checkpoints({ cwd: root, userId: 'u', sessionId: 's' });
    await cp.change([{ path: 'a', content: 'safe', expectedBefore: 'user' }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('preserves a UTF-8 BOM in the original and replacement through rollback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-bom-'));
  try {
    const cp = new Checkpoints({ cwd: root, userId: 'u', sessionId: 's' });
    const before = '\uFEFForiginal';
    const after = '\uFEFFreplacement';
    const file = join(root, 'a');
    await writeFile(file, before);
    const id = await cp.change([{ path: 'a', content: after, expectedBefore: before }]);
    expect(await readFile(file)).toEqual(Buffer.from(after));
    expect((await cp.diff(id))[0]).toMatchObject({ before, current: after });
    await cp.rollback(id);
    expect(await readFile(file)).toEqual(Buffer.from(before));
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects unsupported text before preparing or mutating any file in a batch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-invalid-text-'));
  try {
    const cp = new Checkpoints({ cwd: root, userId: 'u', sessionId: 's' });
    await writeFile(join(root, 'a'), 'old-a');
    await writeFile(join(root, 'b'), 'old-b');
    for (const content of ['bad\0text', '\uD800']) {
      await expect(cp.change([{ path: 'a', content: 'new-a' }, { path: 'b', content }])).rejects.toThrow('valid UTF-8 text');
      expect(await readFile(join(root, 'a'), 'utf8')).toBe('old-a');
      expect(await readFile(join(root, 'b'), 'utf8')).toBe('old-b');
      expect(await cp.list()).toEqual([]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('stores CLI checkpoints in a single private directory outside Git workspaces', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-migration-'));
  try {
    const context = { cwd: root, userId: 'u', sessionId: 's' };
    const cp = new Checkpoints(context);
    await writeFile(join(root, 'a'), 'old');
    const id = await cp.change([{ path: 'a', content: 'new' }]);
    const realRoot = await import('node:fs/promises').then(fs => fs.realpath(root));
    const digest = (text: string) => createHash('sha256').update(text).digest('hex');
    const journal = join(checkpointHome, '.ocean', 'checkpoints', digest(realRoot), digest(JSON.stringify(['u', 's'])), id + '.json');
    expect(JSON.parse(await readFile(journal, 'utf8'))).toMatchObject({ id, status: 'applied' });
    await expect(readFile(join(root, '.ocean', 'checkpoints', id + '.json'))).rejects.toThrow();
    const { lstat } = await import('node:fs/promises');
    await expect(lstat(join(root, '.ocean'))).rejects.toThrow();
    if (process.platform !== 'win32') expect((await lstat(journal)).mode & 0o077).toBe(0);
    expect((await cp.list()).map(record => record.id)).toEqual([id]);
    // Existing legacy locations are not consulted by the current runtime.
    // They must be migrated offline before the new CLI is used.
    const former = join(checkpointHome, '.ocean', 'file-history', digest(realRoot), digest(JSON.stringify(['u', 's'])));
    await mkdir(former, { recursive: true, mode: 0o700 });
    await writeFile(join(former, id + '.json'), 'legacy data', { mode: 0o600 });
    expect((await cp.list()).map(record => record.id)).toEqual([id]);
    await cp.rollback(id);
    expect(await readFile(join(former, id + '.json'), 'utf8')).toBe('legacy data');
    expect(await readFile(join(root, 'a'), 'utf8')).toBe('old');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('isolates identical session identities across canonical workspaces', async () => {
  const roots = await Promise.all([mkdtemp(join(tmpdir(), 'ocean-history-a-')), mkdtemp(join(tmpdir(), 'ocean-history-b-'))]);
  try {
    const a = new Checkpoints({ cwd: roots[0], userId: 'u', sessionId: 's' });
    const b = new Checkpoints({ cwd: roots[1], userId: 'u', sessionId: 's' });
    const id = await a.change([{ path: 'a', content: 'new' }]);
    expect(await b.list()).toEqual([]);
    await expect(b.get(id)).rejects.toThrow();
  } finally { await Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))); }
});


it('upgrades former checkpoint stores offline without runtime fallback or overwriting conflicts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-checkpoint-upgrade-'));
  try {
    const { rename, realpath, lstat } = await import('node:fs/promises');
    const context = { cwd: root, userId: 'u', sessionId: 's' };
    const cp = new Checkpoints(context);
    await writeFile(join(root, 'a'), 'old');
    const first = await cp.change([{ path: 'a', content: 'middle' }]);
    const second = await cp.change([{ path: 'a', content: 'new' }]);
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const key = hash(await realpath(root));
    const scope = hash(JSON.stringify(['u', 's']));
    const current = join(checkpointHome, '.ocean', 'checkpoints', key, scope);
    const oldWorkspace = join(root, '.ocean', 'checkpoints', scope);
    const formerHome = join(checkpointHome, '.ocean', 'file-history', key, scope);
    await mkdir(oldWorkspace, { recursive: true, mode: 0o700 });
    await mkdir(formerHome, { recursive: true, mode: 0o700 });
    await rename(join(current, first + '.json'), join(oldWorkspace, first + '.json'));
    await rename(join(current, second + '.json'), join(formerHome, second + '.json'));
    expect(await cp.list()).toEqual([]);
    const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath,
      ['scripts/upgradeCheckpoints.mjs', root, ...args], { encoding: 'utf8' }));
    expect(run()).toEqual({ records: 2, imported: 0, applied: false });
    expect(await cp.list()).toEqual([]);
    expect(run('--apply')).toEqual({ records: 2, imported: 2, applied: true });
    expect(run('--apply')).toEqual({ records: 2, imported: 0, applied: true });
    expect((await cp.list()).map(record => record.id).sort()).toEqual([first, second].sort());
    const source = join(oldWorkspace, first + '.json');
    const original = await readFile(source, 'utf8');
    const changed = JSON.parse(original);
    changed.status = 'prepared';
    await writeFile(source, JSON.stringify(changed));
    expect(() => run('--apply')).toThrow('Conflicting destination checkpoint');
    expect(await readFile(join(current, first + '.json'), 'utf8')).toBe(original);
    if (process.platform !== 'win32') expect((await lstat(join(current, first + '.json'))).mode & 0o077).toBe(0);
    await cp.rollback(second);
    await cp.rollback(first);
    expect(await readFile(join(root, 'a'), 'utf8')).toBe('old');
    // The upgrade never deletes either source; retire them after verification.
    expect(await readFile(source, 'utf8')).toBe(JSON.stringify(changed));
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('scratchpad and temp files write without a checkpoint; workspace files still journal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cp-ws-'));
  const scratch = await mkdtemp(join(tmpdir(), 'ocean-scratchpad-'));
  try {
    const ctx = {
      cwd: root, userId: 'u', sessionId: 's',
      authorizeExternalEdit: (lexical: string, resolved: string) =>
        lexical === resolved && resolved.startsWith(scratch),
      isCheckpointExemptPath: (resolved: string) => resolved.startsWith(scratch),
    };
    const tempResult = await createFileWriteTool().execute(
      { path: join(scratch, 'note.txt'), content: 'temp' }, ctx);
    expect(tempResult.error).toBeUndefined();
    expect((tempResult.data as any).checkpointId).toBeUndefined();
    expect(await readFile(join(scratch, 'note.txt'), 'utf8')).toBe('temp');
    // A plain temp-dir file outside the workspace is exempt by
    // position; an exact grant removes that exemption, while the
    // host-certified scratchpad exemption above still wins.
    const plainTemp = join(scratch, 'plain.txt');
    expect(await isCheckpointExempt(
      { cwd: root, userId: 'u', sessionId: 's' }, plainTemp)).toBe(true);
    expect(await isCheckpointExempt(
      { ...ctx, isCheckpointExemptPath: undefined }, plainTemp)).toBe(false);
    expect(await isCheckpointExempt(ctx, plainTemp)).toBe(true);
    // Exact authorization takes precedence over the temp-position
    // exemption: a granted temp file journals like a workspace write.
    const grantedTemp = join(scratch, 'granted.txt');
    const grantedResult = await createFileWriteTool().execute(
      { path: grantedTemp, content: 'granted' },
      { ...ctx, isCheckpointExemptPath: undefined });
    expect(grantedResult.error).toBeUndefined();
    expect((grantedResult.data as any).checkpointId)
      .toMatch(/^[a-f0-9-]{36}$/);
    // Workspace files journal even when the workspace sits under tmpdir,
    // and the exempt launch configuration journals like an ordinary file.
    const wsResult = await createFileWriteTool().execute(
      { path: '.ocean/launch.json', content: '{"port":3000}' },
      { cwd: root, userId: 'u', sessionId: 's' });
    expect(wsResult.error).toBeUndefined();
    expect((wsResult.data as any).checkpointId)
      .toMatch(/^[a-f0-9-]{36}$/);
    const protectedResult = await createFileWriteTool().execute(
      { path: '.ocean/settings.json', content: '{}' },
      { cwd: root, userId: 'u', sessionId: 's' });
    expect(protectedResult.error).toContain('protected');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(scratch, { recursive: true, force: true });
  }
});
