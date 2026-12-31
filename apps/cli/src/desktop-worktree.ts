import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  cp, lstat, mkdir, open, readFile, readdir, realpath, rm, writeFile,
} from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import * as path from 'node:path';
import { gitChildEnv } from '@ocean/local-tools/utils/git-env.js';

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
 *
 * A worktree directory the user deleted by hand leaves a stale
 * registration behind. That state is reported as `missing` (never
 * as dirty), and both manual removal and the next session run clean
 * up only that entry — the branch is retained and other worktrees,
 * prunable or not, are untouched.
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
   * commit-and-remove commits them to the branch first. Always false
   * when `missing`: there is no directory left to be dirty. */
  dirty: boolean;
  /** Registered in git but the directory no longer exists (deleted
   * by hand). Removal prunes the stale entry; the branch is kept. */
  missing: boolean;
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
    // Allowlist only: hooks/fsmonitor run repository-controlled code
    // and must not inherit Ocean's provider keys from process.env.
    env: gitChildEnv(),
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

export interface DesktopBranchList {
  /** True only inside a git repository (subdirectories count) with a
   * resolvable HEAD to branch from. Non-git folders, empty
   * repositories and detection failures all read as false; nothing
   * is guessed from the path. */
  git: boolean;
  /** Branch checked out in the workspace; null on a detached HEAD. */
  current: string | null;
  /** Local branches, current first, the rest in refname order. */
  branches: string[];
}

/**
 * Real branch list for the composer's branch pill ("Where to work"):
 * host-side git truth, never guessed from the path. The pill and its
 * New worktree switch only appear where a branch can actually be
 * based on — a repository with a resolvable HEAD.
 */
export async function listDesktopBranches(
  workspace: string,
): Promise<DesktopBranchList> {
  try {
    const root = await repoRoot(workspace);
    if (!await gitOk(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])) {
      return { git: false, current: null, branches: [] };
    }
    const current = (await git(root, ['branch', '--show-current'])).trim() || null;
    const branches = (await git(root, [
      'for-each-ref', '--format=%(refname:short)', 'refs/heads/',
    ])).split('\n').map(name => name.trim()).filter(Boolean).slice(0, 1000);
    if (current && branches.includes(current)) {
      branches.splice(branches.indexOf(current), 1);
      branches.unshift(current);
    }
    return { git: true, current, branches };
  } catch {
    return { git: false, current: null, branches: [] };
  }
}

/** A branch the user picked must be a real local branch; anything
 * else (deleted since the pick, ref syntax, traversal) refuses
 * explicitly instead of reaching git as a free-form argument. */
async function requireLocalBranch(root: string, branch: string): Promise<void> {
  if (!branch || branch.length > 1024
      || !await gitOk(root, ['check-ref-format', `refs/heads/${branch}`])
      || !await gitOk(root, [
        'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`,
      ])) {
    throw new Error(`Branch ${branch} does not exist in this repository; nothing was changed.`);
  }
}

/**
 * Base a non-worktree session on the picked branch: switch the
 * workspace checkout to it when the branch is picked (and re-check
 * as a no-op on the first turn). Already on
 * the branch is a no-op (dirty work in place is the user's own).
 * A switch over uncommitted or untracked changes refuses outright —
 * never a silent carry-over, stash or fallback to the current
 * branch — and a branch checked out in another worktree surfaces
 * git's own refusal. The user cleans up and resends; the recorded
 * pick still applies then.
 */
export async function switchDesktopBranch(input: {
  workspace: string;
  branch: string;
}): Promise<{ branch: string; switched: boolean }> {
  const root = await repoRoot(input.workspace);
  await requireLocalBranch(root, input.branch);
  const current = (await git(root, ['branch', '--show-current'])).trim() || null;
  if (current === input.branch) return { branch: input.branch, switched: false };
  // Ocean's own managed worktrees live under .ocean/worktrees; in a
  // repository that does not gitignore them they are not the user's
  // uncommitted work and must not block the switch.
  const status = await git(root, [
    'status', '--porcelain', '--', '.', ':(exclude).ocean/worktrees',
  ]);
  if (status.trim().length > 0) {
    throw new Error(
      `Cannot switch to branch ${input.branch}: the workspace has uncommitted or untracked changes. `
      + `Commit or discard them first; the session did not start on ${current ?? 'a detached HEAD'}.`,
    );
  }
  await gitOrThrow(root, ['switch', input.branch], `Switching to branch ${input.branch}`);
  const after = (await git(root, ['branch', '--show-current'])).trim();
  if (after !== input.branch) {
    throw new Error(`Switching to branch ${input.branch} could not be verified; the workspace is on ${after || 'a detached HEAD'}.`);
  }
  return { branch: input.branch, switched: true };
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
 * Every existing ancestor of `full` below `base` (exclusive) must be
 * a real directory. Checking only the final component with lstat is
 * not enough: a symlinked parent (`linkdir/.env` with linkdir
 * pointing outside the repository) makes the resolved path look
 * contained while the copy reads — or, on the destination side,
 * writes — outside. A missing ancestor is fine on the destination
 * side (it is created next); on the source side the final lstat
 * reports the entry missing and it is skipped.
 */
async function ancestorsAreRealDirs(base: string, full: string): Promise<boolean> {
  const relative = path.relative(base, path.dirname(full));
  if (!relative) return true;
  let dir = base;
  for (const part of relative.split(path.sep)) {
    dir = path.join(dir, part);
    let info;
    try {
      info = await lstat(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
  }
  return true;
}

/** A copied directory must not smuggle symlinks in: `cp` would
 * recreate a nested link pointing outside the repository, and a
 * later include entry (or the session itself) would follow it.
 * Bounded walk; an over-large tree is skipped, never half-checked. */
async function treeHasNoSymlinks(dir: string): Promise<boolean> {
  let budget = 10_000;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (--budget < 0) return false;
      if (entry.isSymbolicLink()) return false;
      if (entry.isDirectory()) stack.push(path.join(current, entry.name));
    }
  }
  return true;
}

/**
 * Copy gitignored files listed in .worktreeinclude (one relative path
 * per line) from the project root into a fresh worktree. Entries that
 * escape the root, are missing, or already exist are skipped; symlinks
 * are never copied — neither the entry itself, nor any parent
 * directory on the source or destination side, nor anything nested
 * inside a copied directory.
 */
async function copyWorktreeInclude(root: string, target: string): Promise<void> {
  const listingPath = path.join(root, '.worktreeinclude');
  let listing: string;
  try {
    // A symlinked listing would let a file outside the repository
    // choose what gets copied in; only a real file counts.
    const handle = await open(listingPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile()) return;
      listing = await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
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
      if (!await ancestorsAreRealDirs(root, source)) continue;
      if (!await ancestorsAreRealDirs(target, destination)) continue;
      const info = await lstat(source);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory() && !await treeHasNoSymlinks(source)) continue;
      await lstat(destination).then(
        () => { throw Object.assign(new Error('exists'), { code: 'EEXIST' }); },
        () => undefined,
      );
      await mkdir(path.dirname(destination), { recursive: true });
      // Re-check after mkdir: an ancestor created (or swapped) since
      // the first check must still be a real directory before writing.
      if (!await ancestorsAreRealDirs(target, destination)) continue;
      await cp(source, destination, { recursive: info.isDirectory(), errorOnExist: true });
    } catch {
      // Best effort: a missing or racing include entry never blocks the run.
    }
  }
}

type WorktreeState = 'missing' | 'broken' | 'clean' | 'dirty';

/**
 * On-disk state of a registered worktree, distinguishing the three
 * failures the old boolean dirty check conflated:
 * - missing: directory deleted by hand; only the stale registration
 *   remains and is safe to prune, branch retained.
 * - broken: something is there but it is not this worktree (a file,
 *   a symlink, or a directory whose .git link is gone — git commands
 *   inside would silently operate on the parent repository). Never
 *   removed or committed into; retained for manual inspection.
 * - clean/dirty: real worktree; git status decides. A status
 *   failure reads dirty, so plain removal refuses.
 */
async function probeWorktree(worktreePath: string): Promise<WorktreeState> {
  let info;
  try {
    info = await lstat(worktreePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    return 'broken';
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return 'broken';
  try {
    await lstat(path.join(worktreePath, '.git'));
  } catch {
    return 'broken';
  }
  try {
    const out = await git(worktreePath, ['status', '--porcelain']);
    return out.trim().length > 0 ? 'dirty' : 'clean';
  } catch {
    return 'dirty';
  }
}

/**
 * Clean up the registration of a worktree whose directory is gone.
 * Plain `git worktree remove` on a missing directory drops only
 * that entry — the branch is retained and other prunable worktrees
 * are untouched (unlike `git worktree prune`, which sweeps every
 * prunable entry in the repository). Never --force: if the
 * directory reappeared since the probe, git's own dirty check
 * decides and the failure is reported. Verifies the entry is
 * actually gone, so a silent no-op cannot masquerade as cleanup.
 */
async function pruneMissingWorktree(root: string, target: string): Promise<void> {
  await gitOrThrow(root, ['worktree', 'remove', target], 'Cleaning up stale worktree entry');
  const stillRegistered = (await registeredWorktrees(root))
    .some(entry => entry.path === target);
  if (stillRegistered) {
    throw new Error(`Stale worktree entry could not be cleaned up; inspect the retained registration for ${target}.`);
  }
}

/**
 * Create the session worktree, or resume the existing one for the same
 * session. Resuming keeps uncommitted work across turns; nothing here
 * ever removes a worktree — except the stale registration of a
 * directory the user already deleted by hand, which is pruned so the
 * worktree can be recreated from its retained branch instead of the
 * session being handed a path that does not exist.
 */
export async function ensureDesktopWorktree(input: {
  workspace: string;
  sessionId: string;
  env?: NodeJS.ProcessEnv;
  /** Branch the session is based on ("Where to work" pick): a fresh
   * session branch starts at this branch's tip. Resuming an existing
   * worktree or retained session branch ignores it — the session
   * already has its branch. */
  baseBranch?: string;
}): Promise<DesktopWorktreeInfo> {
  const name = worktreeNameForSession(input.sessionId);
  return ensureNamedWorktree({
    workspace: input.workspace,
    name,
    branch: resolveBranchPrefix(input.env) + name,
    baseBranch: input.baseBranch,
  });
}

/**
 * Permanent project worktree (settings-configuration spec §3):
 * created from the project menu under a user-confirmed name, on
 * its own branch, bound to no session and never cleaned up
 * automatically. Creating the same name again reports the
 * existing worktree instead of duplicating it.
 */
export async function createPermanentDesktopWorktree(input: {
  workspace: string;
  name: string;
  env?: NodeJS.ProcessEnv;
}): Promise<DesktopWorktreeInfo> {
  const name = input.name.trim();
  if (!NAME_PATTERN.test(name) || name.startsWith('session-')) {
    throw new Error(
      'Worktree name must start with a letter or digit and contain only letters, digits, dots, dashes and underscores (max 64 characters).',
    );
  }
  return ensureNamedWorktree({
    workspace: input.workspace,
    name,
    branch: resolveBranchPrefix(input.env) + name,
  });
}

async function ensureNamedWorktree(input: {
  workspace: string;
  name: string;
  branch: string;
  baseBranch?: string;
}): Promise<DesktopWorktreeInfo> {
  const root = await repoRoot(input.workspace);
  const { name, branch } = input;
  const dir = await managedDir(root);
  const target = path.join(dir, name);

  const registered = await registeredWorktrees(root);
  const existing = registered.find(entry => entry.path === target);
  if (existing) {
    const state = await probeWorktree(target);
    if (state === 'missing') {
      // Directory deleted by hand: prune only this entry (whatever
      // branch it pointed at is retained untouched) and recreate.
      await pruneMissingWorktree(root, target);
    } else {
      if (existing.branch !== branch) {
        throw new Error(
          `Worktree ${target} is on branch ${existing.branch ?? '(detached)'}, expected ${branch}; retained for inspection.`,
        );
      }
      if (state === 'broken') {
        throw new Error(`Worktree ${target} exists but is not a valid worktree; retained for inspection.`);
      }
      return { name, path: target, branch, created: false };
    }
  }
  const onDisk = await lstat(target).then(() => true, () => false);
  if (onDisk) {
    throw new Error(`Worktree destination already exists but is not registered; retained for inspection: ${target}`);
  }
  const branchExists = await gitOk(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (branchExists) {
    // Branch retained from an earlier manual removal: resume it as-is.
    await git(root, ['worktree', 'add', target, branch]);
  } else if (input.baseBranch) {
    // New worktree from the picked branch: the session branch starts
    // at that branch's tip (checking the picked branch itself out
    // here would collide with the main checkout holding it).
    await requireLocalBranch(root, input.baseBranch);
    await gitOrThrow(root, [
      'worktree', 'add', '-b', branch, target, `refs/heads/${input.baseBranch}`,
    ], `Creating worktree from branch ${input.baseBranch}`);
  } else {
    await gitOrThrow(root, ['worktree', 'add', '-b', branch, target, 'HEAD'],
      'Creating worktree');
  }
  // Fresh directory either way: include files that went with a
  // deleted directory are copied back; existing files are skipped.
  await copyWorktreeInclude(root, target);
  const verify = (await registeredWorktrees(root)).find(entry => entry.path === target);
  if (!verify || verify.branch !== branch) {
    throw new Error(`Created worktree could not be verified; inspect the retained directory: ${target}`);
  }
  return { name, path: target, branch, created: true };
}

async function toEntry(entry: RegisteredWorktree): Promise<DesktopWorktreeEntry> {
  const state = await probeWorktree(entry.path);
  return {
    name: path.basename(entry.path),
    path: entry.path,
    branch: entry.branch,
    dirty: state === 'dirty' || state === 'broken',
    missing: state === 'missing',
  };
}

/** Managed worktrees of a workspace, for the manual cleanup entry.
 * Capped for the panel; the session lookup below does not go
 * through this list, so an active session beyond the cap is never
 * read as absent. */
export async function listDesktopWorktrees(
  workspace: string,
): Promise<DesktopWorktreeEntry[]> {
  // Listing is a read for the cleanup entry: a non-git (or missing)
  // workspace simply has no managed worktrees. Throwing here made the
  // Desktop host log an error on every refresh for the default local
  // folder. Creating/removing worktrees still refuses explicitly, and
  // failures after the root resolves still propagate.
  let root: string;
  try {
    root = await repoRoot(workspace);
  } catch {
    return [];
  }
  const dir = path.join(root, '.ocean', 'worktrees');
  const entries = (await registeredWorktrees(root))
    .filter(entry => path.dirname(entry.path) === dir
      && NAME_PATTERN.test(path.basename(entry.path)));
  const result: DesktopWorktreeEntry[] = [];
  for (const entry of entries.slice(0, 100)) {
    result.push(await toEntry(entry));
  }
  return result;
}

/**
 * The managed worktree bound to one session, when it is registered.
 * Lets a reopened session restore its locked worktree isolation
 * (and branch identifier) from host truth instead of the renderer's
 * memory of the draft toggle. A cleaned-up worktree reads as null;
 * the retained branch still resumes on the next run when the
 * session's recorded choice says worktree. A directory deleted by
 * hand still reads as its entry (`missing: true`): the session was
 * a worktree session, and the next run prunes the stale entry and
 * recreates it from the retained branch rather than silently
 * dropping the session into the main checkout.
 *
 * Looked up directly by its deterministic path, never via the
 * panel's capped list.
 */
export async function getDesktopSessionWorktree(input: {
  workspace: string;
  sessionId: string;
}): Promise<DesktopWorktreeEntry | null> {
  try {
    const root = await repoRoot(input.workspace);
    const name = worktreeNameForSession(input.sessionId);
    const target = path.join(root, '.ocean', 'worktrees', name);
    const entry = (await registeredWorktrees(root))
      .find(item => item.path === target);
    return entry ? await toEntry(entry) : null;
  } catch {
    return null;
  }
}

/**
 * Snapshot of the worktree index, so a failed commit-and-remove can
 * roll staging back to exactly what the user had staged before —
 * `git add -A` must not silently re-stage (or newly stage) work
 * when the checkpoint commit then fails. `bytes: null` means no
 * index file existed.
 */
interface IndexSnapshot {
  indexPath: string;
  bytes: Buffer | null;
}

async function snapshotIndex(worktreePath: string): Promise<IndexSnapshot> {
  const relative = (await git(worktreePath, ['rev-parse', '--git-path', 'index'])).trim();
  const indexPath = path.resolve(worktreePath, relative);
  const bytes = await readFile(indexPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return { indexPath, bytes };
}

/** Restore a snapshot; false when the index could not be put back,
 * so the caller can say so explicitly instead of claiming rollback. */
async function restoreIndex(snapshot: IndexSnapshot): Promise<boolean> {
  try {
    // A leftover index.lock means another git process may own the
    // index; do not write under it and claim a rollback.
    const locked = await lstat(snapshot.indexPath + '.lock')
      .then(() => true, () => false);
    if (locked) return false;
    if (snapshot.bytes === null) await rm(snapshot.indexPath, { force: true });
    else await writeFile(snapshot.indexPath, snapshot.bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Manual removal only; never forces, and the branch is retained so
 * committed work stays reachable. Plain removal refuses while
 * uncommitted or untracked changes exist. With commitFirst (the
 * panel's commit-and-remove entry, after explicit confirmation) the
 * changes are committed to the worktree branch first — gitignored
 * files are not committed and go with the directory — and any commit
 * failure aborts before removal, leaving the worktree untouched and
 * its index rolled back to the pre-attempt staging state.
 *
 * A directory already deleted by hand needs neither: only the
 * stale registration is pruned (`pruned: true`), branch retained.
 */
export async function removeDesktopWorktree(input: {
  workspace: string;
  name: string;
  commitFirst?: boolean;
}): Promise<{
  name: string; branch: string | null; committed: boolean;
  commit?: string; pruned?: boolean;
}> {
  if (!NAME_PATTERN.test(input.name)) throw new Error('Invalid worktree name.');
  const root = await repoRoot(input.workspace);
  const target = path.join(root, '.ocean', 'worktrees', input.name);
  const entry = (await registeredWorktrees(root)).find(item => item.path === target);
  if (!entry) throw new Error('Worktree not found.');
  const state = await probeWorktree(target);
  if (state === 'missing') {
    await pruneMissingWorktree(root, target);
    return { name: input.name, branch: entry.branch, committed: false, pruned: true };
  }
  if (state === 'broken') {
    throw new Error(
      'Worktree directory exists but is not a valid worktree; nothing was removed. Inspect it manually.',
    );
  }
  let committed = false;
  let commit: string | undefined;
  if (state === 'dirty') {
    if (!input.commitFirst) {
      throw new Error('Worktree has uncommitted or untracked changes; commit or discard them first. Nothing was removed.');
    }
    if (!entry.branch) {
      throw new Error('Worktree is not on a branch, so committing before removal would strand the commit. Nothing was removed.');
    }
    const snapshot = await snapshotIndex(target);
    const abort = async (message: string): Promise<never> => {
      const rolledBack = await restoreIndex(snapshot);
      throw new Error(rolledBack
        ? `${message} Staging was rolled back to its previous state; nothing was removed.`
        : `${message} Staging could not be rolled back and may retain staged changes; nothing was removed.`);
    };
    try {
      await gitOrThrow(target, ['add', '-A'], 'Staging worktree changes');
    } catch (error) {
      await abort(error instanceof Error ? error.message : String(error));
    }
    const nothingStaged = await gitOk(target, ['diff', '--cached', '--quiet']);
    if (nothingStaged) {
      // Nothing stageable (e.g. only submodule state git cannot
      // commit here): refuse rather than remove dirty work.
      if (await probeWorktree(target) === 'dirty') {
        await abort('Worktree changes could not be committed.');
      }
    } else {
      try {
        await gitOrThrow(target, [
          'commit', '-m',
          `chore(worktree): checkpoint ${input.name} before cleanup`,
        ], 'Committing worktree changes');
      } catch (error) {
        await abort(error instanceof Error ? error.message : String(error));
      }
      committed = true;
      commit = (await git(target, ['rev-parse', 'HEAD'])).trim();
    }
    if (await probeWorktree(target) === 'dirty') {
      // The checkpoint commit (when made) is already on the retained
      // branch; say so instead of implying nothing happened. The
      // index matches that commit, so there is nothing to roll back.
      throw new Error(committed
        ? `Worktree still has uncommitted changes after checkpoint commit ${commit} on branch ${entry.branch}; nothing was removed.`
        : 'Worktree still has uncommitted changes; nothing was removed.');
    }
  }
  try {
    await gitOrThrow(root, ['worktree', 'remove', target], 'Removing worktree');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(committed
      ? `${detail} Checkpoint commit ${commit} is on the retained branch ${entry.branch}; the worktree directory was not removed.`
      : detail);
  }
  return { name: input.name, branch: entry.branch, committed, commit };
}
