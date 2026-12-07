import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { atomicWriteFile, withProcessFileLock } from '../file-system.js';

type DirectoryIdentity = { dev: number; ino: number };
type TrustRecord = DirectoryIdentity & { hasTrustDialogAccepted: true };
type TrustConfig = { version: 1; projects: Record<string, TrustRecord> };
const MAX_BYTES = 256 * 1024;
const emptyConfig = (): TrustConfig => ({ version: 1, projects: Object.create(null) as Record<string, TrustRecord> });
const sameIdentity = (a: DirectoryIdentity, b: DirectoryIdentity) => a.dev === b.dev && a.ino === b.ino;
const contains = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

function directoryIdentity(dir: string): DirectoryIdentity {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(dir) !== dir)
    throw new Error('Unsafe workspace trust directory');
  return { dev: stat.dev, ino: stat.ino };
}

function verifyPrivate(entry: fs.Stats, directory: boolean): void {
  if (entry.isSymbolicLink() || (directory ? !entry.isDirectory() : !entry.isFile()) ||
      (process.platform !== 'win32' && (entry.mode & 0o022) !== 0) ||
      (process.getuid && entry.uid !== process.getuid()))
    throw new Error('Unsafe workspace trust storage');
}

function trustLocation(home: string): { dir: string; file: string } {
  const dir = path.join(fs.realpathSync(home), '.ocean');
  return { dir, file: path.join(dir, 'workspace-trust.json') };
}

function readConfig(home: string): TrustConfig {
  const { dir, file } = trustLocation(home);
  let fd: number | undefined;
  try {
    verifyPrivate(fs.lstatSync(dir), true);
    const before = fs.lstatSync(file);
    verifyPrivate(before, false);
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const actual = fs.fstatSync(fd);
    verifyPrivate(actual, false);
    if (!sameIdentity(before, actual) || actual.size > MAX_BYTES) throw new Error('Unsafe workspace trust file');
    const config = JSON.parse(fs.readFileSync(fd, 'utf8')) as TrustConfig;
    if (!config || config.version !== 1 || !config.projects || typeof config.projects !== 'object' || Array.isArray(config.projects))
      throw new Error('Invalid workspace trust configuration');
    const parsed = emptyConfig();
    for (const [key, record] of Object.entries(config.projects)) {
      if (!path.isAbsolute(key) || path.normalize(key) !== key || !record ||
          record.hasTrustDialogAccepted !== true || !Number.isSafeInteger(record.dev) || !Number.isSafeInteger(record.ino))
        throw new Error('Invalid workspace trust record');
      parsed.projects[key] = record;
    }
    return parsed;
  } catch (error) {
    if (missing(error)) return emptyConfig();
    throw error;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Adapt reference config.ts isPathTrusted: walk canonical ancestors.
 * Ocean additionally binds persisted consent to directory identity, and
 * never persists trust for the filesystem root, home or its ancestors.
 * No positive global cache: a new lookup observes deletion or replacement.
 */
export function isPathTrusted(dir: string, home = homedir()): boolean {
  const homeRoot = fs.realpathSync(home);
  let currentPath = fs.realpathSync(dir);
  const config = readConfig(home);
  while (true) {
    const record = config.projects[currentPath];
    if (!contains(currentPath, homeRoot) && record?.hasTrustDialogAccepted && sameIdentity(record, directoryIdentity(currentPath))) return true;
    const parentPath = path.resolve(currentPath, '..');
    if (parentPath === currentPath) return false;
    currentPath = parentPath;
  }
}

/** Only the native human-facing startup invokes this operation.
 * This is consent to enter a workspace, not a permission rule, MCP approval,
 * shell exemption, additional-directory grant or policy override.
 */
export async function ensureWorkspaceTrust(
  dir: string,
  confirm: (canonicalPath: string) => Promise<boolean>,
  home = homedir(),
): Promise<() => void> {
  const canonical = fs.realpathSync(dir);
  const identity = directoryIdentity(canonical);
  const verifyWorkspace = () => {
    if (fs.realpathSync(dir) !== canonical || !sameIdentity(identity, directoryIdentity(canonical)))
      throw new Error('Workspace changed during trust confirmation or execution');
  };
  // Ocean rechecks persisted consent at dispatch instead of latching a global
  // boolean across different workspaces. A failed check invalidates this Host.
  let revoked = false;
  const verifyActiveTrust = () => {
    if (revoked) throw new Error('Workspace trust was revoked; restart Ocean.');
    try {
      verifyWorkspace();
      if (!isPathTrusted(canonical, home)) throw new Error('Workspace trust was revoked; restart Ocean.');
    } catch (error) { revoked = true; throw error; }
  };
  if (isPathTrusted(canonical, home)) return verifyActiveTrust;
  if (!await confirm(canonical)) throw new Error('Workspace trust declined.');
  verifyWorkspace();
  // Like the reference home-directory exception, broad roots are session-only.
  if (contains(canonical, fs.realpathSync(home))) return verifyWorkspace;
  const { dir: configDir, file } = trustLocation(home);
  try { fs.mkdirSync(configDir, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const verifyStorage = () => verifyPrivate(fs.lstatSync(configDir), true);
  verifyStorage();
  await withProcessFileLock(file, async () => {
    verifyStorage();
    verifyWorkspace();
    const config = readConfig(home);
    config.projects[canonical] = { ...identity, hasTrustDialogAccepted: true };
    const serialized = JSON.stringify(config, null, 2) + '\n';
    if (Buffer.byteLength(serialized) > MAX_BYTES) throw new Error('Workspace trust configuration is too large');
    await atomicWriteFile(file, serialized, {
      defaultMode: 0o600,
      beforeCommit: async () => { verifyStorage(); verifyWorkspace(); },
    });
  });
  verifyActiveTrust();
  return verifyActiveTrust;
}

/** Use stderr for the pre-Ink prompt and make empty input, EOF and Ctrl-C
 * decline rather than authorize. Escape control characters in displayed paths.
 */
export async function confirmWorkspaceTrust(canonicalPath: string): Promise<boolean> {
  const safePath = JSON.stringify(canonicalPath);
  const input = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  // Ink releases its stdin reference when the login menu unmounts. Readline
  // must own a live terminal handle while awaiting explicit consent.
  if (process.stdin.isTTY) process.stdin.ref();
  process.stdin.resume();
  try {
    return await new Promise<boolean>(resolve => {
      input.once('close', () => resolve(false));
      input.once('SIGINT', () => resolve(false));
      input.question('Accessing workspace: ' + safePath +
        '\nOcean can read, edit and execute files here subject to tool permissions.\nTrust this folder? [y/N] ',
        answer => resolve(/^(?:y|yes)$/i.test(answer.trim())));
    });
  } finally { input.close(); }
}
