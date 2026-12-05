import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { hostname } from 'node:os';

/** Replace a file atomically and preserve its existing permission bits. */
export async function atomicWriteFile(
  filePath: string,
  content: string,
  options: { defaultMode?: number; beforeCommit?: () => Promise<void> } = {},
): Promise<void> {
  const temporaryPath = `${filePath}.${randomUUID()}.ocean-tmp`;
  const snapshot = async () => {
    try {
      const info = await fs.lstat(filePath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unsafe atomic write target');
      return `${info.dev}:${info.ino}:${info.mtimeMs}:${createHash('sha256').update(await fs.readFile(filePath)).digest('hex')}`;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  };
  const original = await snapshot();
  let mode: number | undefined;
  try {
    mode = (await fs.stat(filePath)).mode & 0o777;
  } catch {
    // New file; let the process umask choose the default mode.
  }
  try {
    const handle = await fs.open(temporaryPath, 'wx', mode ?? options.defaultMode ?? 0o666);
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await options.beforeCommit?.();
    if (await snapshot() !== original) throw new Error('Atomic write conflict: target changed before commit');
    if (original === null) {
      // link is an atomic no-clobber install for creation.
      try { await fs.link(temporaryPath, filePath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Atomic write conflict: target was created'); throw error; }
      await fs.unlink(temporaryPath);
    } else await fs.rename(temporaryPath, filePath);
    // Persist the directory entry as well; a rename without a directory fsync
    // may vanish on abrupt power loss.
    try {
      const directory = await fs.open(path.dirname(filePath), 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    } catch { /* some platforms/filesystems reject directory fsync */ }
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

type Owner = { version: 1; token: string; pid: number; host: string };
type LockIdentity = { owner: Owner; dev: number; ino: number };

function conflict(file: string): NodeJS.ErrnoException {
  return Object.assign(new Error('Writer lock exists at ' + file + '; manual recovery may be required'), { code: 'EEXIST' });
}
async function inspect(file: string): Promise<LockIdentity | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    const entry = await fs.lstat(file);
    if (!entry.isFile() || entry.isSymbolicLink()) return undefined;
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (entry.dev !== stat.dev || entry.ino !== stat.ino) return undefined;
    if (!stat.isFile() || stat.size > 4096 || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) ||
        (process.getuid && stat.uid !== process.getuid())) return undefined;
    const owner = JSON.parse(await handle.readFile('utf8')) as Owner;
    if (!owner || owner.version !== 1 || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(owner.token) ||
        !Number.isSafeInteger(owner.pid) || owner.pid < 1 || owner.host !== hostname()) return undefined;
    return { owner, dev: stat.dev, ino: stat.ino };
  } catch { return undefined; }
  finally { await handle?.close(); }
}
function same(a: LockIdentity | undefined, b: LockIdentity): boolean {
  return !!a && a.owner.token === b.owner.token && a.owner.pid === b.owner.pid &&
    a.owner.host === b.owner.host && a.dev === b.dev && a.ino === b.ino;
}
function dead(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

/** Publish fully initialized ownership with a same-directory exclusive hard link.
 * No age/mtime based stealing. Legacy ownerless locks remain manual recovery.
 * Per-owner reclamation fencing prevents two reclaimers deleting a successor.
 * A crash during reclamation before unlink deliberately requires manual recovery.
 * Intended for a private local filesystem, not a multi-host/NFS lock service.
 */
export async function acquireProcessLock(file: string): Promise<() => Promise<void>> {
  const owner: Owner = { version: 1, token: randomUUID(), pid: process.pid, host: hostname() };
  const candidate = file + '.candidate-' + owner.token;
  const handle = await fs.open(candidate, 'wx', 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(owner)); await handle.sync(); }
    finally { await handle.close(); }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await fs.link(candidate, file);
        const identity = await inspect(file);
        if (!identity || identity.owner.token !== owner.token) throw conflict(file);
        let released = false;
        return async () => {
          if (released) throw conflict(file);
          released = true;
          if (!same(await inspect(file), identity)) throw conflict(file);
          await fs.unlink(file);
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt !== 0) throw error;
      }
      const stale = await inspect(file);
      if (!stale || !dead(stale.owner.pid)) throw conflict(file);
      const fence = file + '.reap-' + stale.owner.token;
      // A unique reaper for this exact owner may remove the lock. If it dies,
      // do not steal the recovery fence or guess whether the unlink happened.
      const guard = await fs.open(fence, 'wx', 0o600);
      try {
        if (!same(await inspect(file), stale) || !dead(stale.owner.pid)) throw conflict(file);
        await fs.unlink(file);
      } finally {
        await guard.close();
        await fs.unlink(fence);
      }
    }
    throw conflict(file);
  } finally { await fs.unlink(candidate); }
}

/** Acquire the same local ownership lock for existing callback-based callers.
 * The lock pathname is unchanged. Legacy directory/ownerless locks require
 * operator verification; age alone never permits stealing a live lock.
 */
export async function withProcessFileLock<T>(
  file: string,
  action: () => Promise<T>,
  options: { timeoutMs?: number; /** @deprecated Age does not prove owner death. */ staleMs?: number } = {},
): Promise<T> {
  const lockFile = file + '.lock';
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new Error('Invalid writer lock timeout');
  const deadline = Date.now() + timeoutMs;
  let release: () => Promise<void>;
  while (true) {
    try {
      release = await acquireProcessLock(lockFile);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Checkpoint conflict: workspace lock unavailable; verify legacy or interrupted owner if present');
      await new Promise(resolve => setTimeout(resolve, Math.min(25, remaining)));
    }
  }
  try { return await action(); }
  finally { await release(); }
}
