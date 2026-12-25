import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Managed git worktrees for Desktop local sessions (unified entry phase
 * two). A session that opts in runs in its own worktree under
 * <project>/.ocean/worktrees/<name> on its own branch, so parallel
 * sessions editing the same repository do not step on each other.
 *
 * Worktrees are never deleted automatically: a run ending, a session
 * closing or the app quitting all retain them. Removal is a manual,
 * explicit action; the branch is always retained. Plain removal
 * refuses while the worktree has uncommitted or untracked changes —
 * the panel's commit-and-remove entry commits them to the worktree
 * branch first, then removes the directory.
 */

export interface DesktopWorktreeInfo {
  name: string;
  path: string;
  branch: string;
  /** True when this call created the worktree; false when resumed. */
  created: boolean;
}

export interface DesktopWorktreeEntry {
  name: string;
  path: string;
  branch: string | null;
  /** Uncommitted or untracked changes present; plain removal refuses,
   * commit-and-remove commits them to the branch first. */
  dirty: boolean;
}

const execGit = promisify(execFile);
const NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
/** Branch prefix: plain ref segments, no traversal or ref syntax. */
const PREFIX_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*(\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*\/?$/;

export const DEFAULT_WORKTREE_BRANCH_PREFIX = 'ocean/';

export function worktreeNameForSession(sessionId: string): string {
  return 'session-' + createHash('sha256').update(sessionId).digest('hex').slice(0, 16);
}

export function resolveBranchPrefix(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.OCEAN_WORKTREE_BRANCH_PREFIX?.trim();
  if (!raw) return DEFAULT_WORKTREE_BRANCH_PREFIX;
  if (raw.length > 64 || raw.includes('..') || !PREFIX_PATTERN.test(raw)) {
    throw new Error('Invalid OCEAN_WORKTREE_BRANCH_PREFIX value.');
  }
  return raw.endsWith('/') || raw.endsWith('-') ? raw : raw + '/';
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execGit('git', args, {
    cwd,
    timeout: 30_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

async function gitOk(cwd: string, args: string[]): Promise<boolean> {
  try {
    await git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

/** git failure with its stderr, so cleanup errors are explicit. */
async function gitOrThrow(
  cwd: string, args: string[], action: string,
): Promise<string> {
  try {
    return await git(cwd, args);
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const detail = typeof stderr === 'string' && stderr.trim()
      ? stderr.trim().split('\n').slice(-3).join(' ')
      : error instanceof Error ? error.message : String(error);
    throw new Error(`${action} failed: ${detail}`);
  }
}

async function repoRoot(workspace: string): Promise<string> {
  let root: string;
  try {
    root = (await git(workspace, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    throw new Error('Worktree isolation requires a git repository workspace.');
  }
  return realpath(root);
}

/**
 * Real git detection for the Worktree menu switch: the switch only
 * appears where a worktree can actually be created — inside a git
 * repository (subdirectories count, creation binds the repo root)
 * with a resolvable HEAD to branch from. Non-git folders, empty
 * repositories and detection failures all read as false; nothing is
 * guessed from the path.
 */
export async function isDesktopWorktreeWorkspace(
  workspace: string,
): Promise<boolean> {
  try {
    const root = await repoRoot(workspace);
    return await gitOk(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  } catch {
    return false;
  }
}

interface RegisteredWorktree {
  path: string;
  branch: string | null;
}

async function registeredWorktrees(root: string): Promise<RegisteredWorktree[]> {
  const out = await git(root, ['worktree', 'list', '--porcelain']);
  const entries: RegisteredWorktree[] = [];
  let current: RegisteredWorktree | undefined;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = { path: line.slice('worktree '.length).trim(), branch: null };
      entries.push(current);
    } else if (line.startsWith('branch ') && current) {
      current.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
    }
  }
  return entries;
}

/** Managed directory, created symlink-safe like the CLI worktree tools. */
async function managedDir(root: string): Promise<string> {
  let dir = root;
  for (const part of ['.ocean', 'worktrees']) {
    dir = path.join(dir, part);
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('Unsafe managed worktree directory.');
    }
  }
  return dir;
}

/**
 * Copy gitignored files listed in .worktreeinclude (one relative path
 * per line) from the project root into a fresh worktree. Entries that
 * escape the root, are missing, or already exist are skipped; symlinks
 * are never copied.
 */
async function copyWorktreeInclude(root: string, target: string): Promise<void> {
  let listing: string;
  try {
    listing = await readFile(path.join(root, '.worktreeinclude'), 'utf8');
  } catch {
    return;
  }
  const entries = listing.split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
    .slice(0, 100);
  for (const entry of entries) {
    if (path.isAbsolute(entry)) continue;
    const source = path.resolve(root, entry);
    const destination = path.resolve(target, entry);
    if (!source.startsWith(root + path.sep) || !destination.startsWith(target + path.sep)) {
      continue;
    }
    try {
      const info = await lstat(source);
      if (info.isSymbolicLink()) continue;
      await lstat(destination).then(
        () => { throw Object.assign(new Error('exists'), { code: 'EEXIST' }); },
        () => undefined,
      );
      await mkdir(path.dirname(destination), { recursive: true });
      await cp(source, destination, { recursive: info.isDirectory(), errorOnExist: true });
    } catch {
      // Best effort: a missing or racing include entry never blocks the run.
    }
  }
}

/**
 * Create the session worktree, or resume the existing one for the same
 * session. Resuming keeps uncommitted work across turns; nothing here
 * ever removes a worktree.
 */
export async function ensureDesktopWorktree(input: {
  workspace: string;
  sessionId: string;
  env?: NodeJS.ProcessEnv;
}): Promise<DesktopWorktreeInfo> {
  const root = await repoRoot(input.workspace);
  const name = worktreeNameForSession(input.sessionId);
  const branch = resolveBranchPrefix(input.env) + name;
  const dir = await managedDir(root);
  const target = path.join(dir, name);

  const registered = await registeredWorktrees(root);
  const existing = registered.find(entry => entry.path === target);
  if (existing) {
    if (existing.branch !== branch) {
      throw new Error(
        `Worktree ${target} is on branch ${existing.branch ?? '(detached)'}, expected ${branch}; retained for inspection.`,
      );
    }
    return { name, path: target, branch, created: false };
  }
  const onDisk = await lstat(target).then(() => true, () => false);
  if (onDisk) {
    throw new Error(`Worktree destination already exists but is not registered; retained for inspection: ${target}`);
  }
  const branchExists = await gitOk(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (branchExists) {
    // Branch retained from an earlier manual removal: resume it as-is.
    await git(root, ['worktree', 'add', target, branch]);
  } else {
    await git(root, ['worktree', 'add', '-b', branch, target, 'HEAD']);
    await copyWorktreeInclude(root, target);
  }
  const verify = (await registeredWorktrees(root)).find(entry => entry.path === target);
  if (!verify || verify.branch !== branch) {
    throw new Error(`Created worktree could not be verified; inspect the retained directory: ${target}`);
  }
  return { name, path: target, branch, created: true };
}

async function isDirty(worktreePath: string): Promise<boolean> {
  try {
    const out = await git(worktreePath, ['status', '--porcelain']);
    return out.trim().length > 0;
  } catch {
    return true;
  }
}

/** Managed worktrees of a workspace, for the manual cleanup entry. */
export async function listDesktopWorktrees(
  workspace: string,
): Promise<DesktopWorktreeEntry[]> {
  const root = await repoRoot(workspace);
  const dir = path.join(root, '.ocean', 'worktrees');
  const entries = (await registeredWorktrees(root))
    .filter(entry => path.dirname(entry.path) === dir
      && NAME_PATTERN.test(path.basename(entry.path)));
  const result: DesktopWorktreeEntry[] = [];
  for (const entry of entries.slice(0, 100)) {
    result.push({
      name: path.basename(entry.path),
      path: entry.path,
      branch: entry.branch,
      dirty: await isDirty(entry.path),
    });
  }
  return result;
}

/**
 * The managed worktree bound to one session, when it currently
 * exists. Lets a reopened session restore its locked worktree
 * isolation (and branch identifier) from host truth instead of the
 * renderer's memory of the draft toggle. A cleaned-up worktree
 * reads as null; the retained branch still resumes on the next run
 * when the session's recorded choice says worktree.
 */
export async function getDesktopSessionWorktree(input: {
  workspace: string;
  sessionId: string;
}): Promise<DesktopWorktreeEntry | null> {
  const name = worktreeNameForSession(input.sessionId);
  const entries = await listDesktopWorktrees(input.workspace)
    .catch(() => [] as DesktopWorktreeEntry[]);
  return entries.find(entry => entry.name === name) ?? null;
}

/**
 * Manual removal only; never forces, and the branch is retained so
 * committed work stays reachable. Plain removal refuses while
 * uncommitted or untracked changes exist. With commitFirst (the
 * panel's commit-and-remove entry, after explicit confirmation) the
 * changes are committed to the worktree branch first — gitignored
 * files are not committed and go with the directory — and any commit
 * failure aborts before removal, leaving the worktree untouched.
 */
export async function removeDesktopWorktree(input: {
  workspace: string;
  name: string;
  commitFirst?: boolean;
}): Promise<{
  name: string; branch: string | null; committed: boolean; commit?: string;
}> {
  if (!NAME_PATTERN.test(input.name)) throw new Error('Invalid worktree name.');
  const root = await repoRoot(input.workspace);
  const target = path.join(root, '.ocean', 'worktrees', input.name);
  const entry = (await registeredWorktrees(root)).find(item => item.path === target);
  if (!entry) throw new Error('Worktree not found.');
  let committed = false;
  let commit: string | undefined;
  if (await isDirty(target)) {
    if (!input.commitFirst) {
      throw new Error('Worktree has uncommitted or untracked changes; commit or discard them first. Nothing was removed.');
    }
    if (!entry.branch) {
      throw new Error('Worktree is not on a branch, so committing before removal would strand the commit. Nothing was removed.');
    }
    await gitOrThrow(target, ['add', '-A'], 'Staging worktree changes');
    const nothingStaged = await gitOk(target, ['diff', '--cached', '--quiet']);
    if (nothingStaged) {
      // Nothing stageable (e.g. only submodule state git cannot
      // commit here): refuse rather than remove dirty work.
      if (await isDirty(target)) {
        throw new Error('Worktree changes could not be committed; nothing was removed.');
      }
    } else {
      await gitOrThrow(target, [
        'commit', '-m',
        `chore(worktree): checkpoint ${input.name} before cleanup`,
      ], 'Committing worktree changes');
      committed = true;
      commit = (await git(target, ['rev-parse', 'HEAD'])).trim();
    }
    if (await isDirty(target)) {
      throw new Error('Worktree still has uncommitted changes after committing; nothing was removed.');
    }
  }
  await gitOrThrow(root, ['worktree', 'remove', target], 'Removing worktree');
  return { name: input.name, branch: entry.branch, committed, commit };
}
