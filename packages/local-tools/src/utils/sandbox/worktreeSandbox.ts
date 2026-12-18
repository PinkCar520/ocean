import * as fs from 'node:fs';
import * as path from 'node:path';

export interface WorktreeSandboxBinding {
  worktreeRoot: string;
  mainRepoRoot: string;
  gitDir: string;
  commonDir: string;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const MAX_POINTER_BYTES = 16 * 1024;

function readPointer(file: string): string {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_POINTER_BYTES)
    throw new Error('Unsafe Git worktree pointer');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const after = fs.fstatSync(fd);
    if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino || after.size > MAX_POINTER_BYTES)
      throw new Error('Git worktree pointer changed');
    const buffer = Buffer.alloc(MAX_POINTER_BYTES + 1);
    const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (count > MAX_POINTER_BYTES) throw new Error('Git worktree pointer too large');
    const text = buffer.subarray(0, count).toString('utf8').trim();
    if (!text || /[\x00\r\n]/.test(text)) throw new Error('Invalid Git worktree pointer');
    return text;
  } finally { fs.closeSync(fd); }
}

function canonicalDir(dir: string): string {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(dir) !== dir)
    throw new Error('Unsafe Git worktree metadata directory');
  return dir;
}

/** Adapt reference sandbox-adapter.ts detectWorktreeMainRepoPath.
 * Follow only a genuine linked worktree binding: canonical admin directory,
 * common directory, and gitdir backlink to the checkout's own .git file.
 * A pointer is metadata evidence, never a write grant or persisted consent.
 */
export function detectWorktreeMainRepoPath(cwd: string): WorktreeSandboxBinding | null {
  let root = fs.realpathSync(cwd);
  while (true) {
    const git = path.join(root, '.git');
    let entry: fs.Stats | undefined;
    try { entry = fs.lstatSync(git); }
    catch (error) { if (!missing(error)) throw error; }
    if (entry) {
      if (entry.isDirectory()) return null;
      const match = /^gitdir:\s*(.+)$/.exec(readPointer(git));
      if (!match) throw new Error('Invalid Git worktree pointer');
      const gitDir = path.resolve(root, match[1]);
      const parent = path.dirname(gitDir);
      const commonDir = path.dirname(parent);
      // Submodules and separate git directories do not establish a linked
      // worktree relationship. Match the exact .git/worktrees/<name> structure.
      if (path.basename(parent) !== 'worktrees' || path.basename(commonDir) !== '.git') return null;
      canonicalDir(gitDir);
      canonicalDir(parent);
      canonicalDir(commonDir);
      const mainRepoRoot = canonicalDir(path.dirname(commonDir));
      if (path.resolve(gitDir, readPointer(path.join(gitDir, 'commondir'))) !== commonDir ||
          path.resolve(gitDir, readPointer(path.join(gitDir, 'gitdir'))) !== git ||
          fs.realpathSync(git) !== git)
        throw new Error('Git worktree binding does not match its checkout');
      return { worktreeRoot: root, mainRepoRoot, gitDir, commonDir };
    }
    const parent = path.dirname(root);
    if (parent === root) return null;
    root = parent;
  }
}

/** Protect administrative metadata even when a separately approved root
 * contains the main repo. Never add mainRepoRoot to the writable roots.
 * Git mutation support needs a separate narrow authority and OS acceptance. */
export function getWorktreeSandboxProtectedPaths(roots: readonly string[]): string[] {
  const protectedPaths = new Set<string>();
  for (const root of roots) {
    const binding = detectWorktreeMainRepoPath(root);
    if (binding) {
      protectedPaths.add(path.join(binding.worktreeRoot, '.git'));
      protectedPaths.add(binding.commonDir);
      protectedPaths.add(binding.gitDir);
    }
  }
  return [...protectedPaths].sort();
}
