import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

type Owner = { version: 1; token: string; pid: number; host: string };
type LockIdentity = { owner: Owner; dev: number; ino: number };

function conflict(file: string): NodeJS.ErrnoException {
  return Object.assign(new Error('Writer lock exists at ' + file + '; manual recovery may be required'), { code: 'EEXIST' });
}
async function inspect(file: string): Promise<LockIdentity | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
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
