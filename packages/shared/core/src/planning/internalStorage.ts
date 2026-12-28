import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';

/** The native session store is private. Resource paths are canonical and
 * each backing file is a regular, owner-private, single-link file. */
export function privateDirectory(dir: string): boolean {
  try {
    const info = lstatSync(dir);
    return info.isDirectory() && !info.isSymbolicLink() &&
      realpathSync(dir) === dir &&
      (process.platform === 'win32' || ((info.mode & 0o077) === 0 &&
        (process.getuid === undefined || info.uid === process.getuid())));
  } catch { return false; }
}

export function privateFile(file: string, maxBytes: number): boolean {
  try {
    const info = lstatSync(file);
    return info.isFile() && !info.isSymbolicLink() && info.nlink === 1 &&
      info.size <= maxBytes && realpathSync(file) === file &&
      (process.platform === 'win32' || ((info.mode & 0o077) === 0 &&
        (process.getuid === undefined || info.uid === process.getuid())));
  } catch { return false; }
}

/** Create or heal an owner-private directory: an existing directory
 * owned by the current user is chmodded 0700 (older builds created
 * ~/.ocean with the default 0755, and mkdir mode only applies at
 * creation). Symlinks and other owners are never healed. */
export function ensurePrivateDirectory(dir: string): boolean {
  try { mkdirSync(dir, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return false;
  }
  if (privateDirectory(dir)) return true;
  try {
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.isSymbolicLink()
      || realpathSync(dir) !== dir
      || (process.getuid !== undefined && info.uid !== process.getuid())) {
      return false;
    }
    if (process.platform !== 'win32') chmodSync(dir, 0o700);
  } catch { return false; }
  return privateDirectory(dir);
}

export function storageRoot(rootDir: string): string {
  const info = lstatSync(rootDir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe internal storage root');
  const canonical = realpathSync(rootDir);
  if (!ensurePrivateDirectory(canonical)) {
    throw new Error(
      `Internal storage root is not private: ${canonical} `
      + '(must be owned by the current user with mode 0700; '
      + `fix with: chmod 700 ${canonical})`);
  }
  return canonical;
}

export const internalDigest = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');
