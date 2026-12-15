import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';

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

export function storageRoot(rootDir: string): string {
  const info = lstatSync(rootDir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe internal storage root');
  const canonical = realpathSync(rootDir);
  if (!privateDirectory(canonical)) throw new Error('Internal storage root is not private');
  return canonical;
}

export const internalDigest = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');
