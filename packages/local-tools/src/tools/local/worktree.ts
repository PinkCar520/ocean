import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { GitTool, type GitParams } from './git.js';
import { gitReadArgs } from './gitReadArgs.js';
import { gitChildEnv } from '../../utils/git-env.js';
import type { ToolContext } from '../../host.js';

/** Session worktree binding persisted by the host; shape mirrors the host session store. */
export interface WorktreeBinding {
  path: string;
  branch: string;
  runId?: string;
  createdBy?: 'EnterWorktree';
  originalHead?: string;
}

/** Host session storage surface the worktree tools need; hosts adapt their own store. */
export interface WorktreeStorage {
  load(id: string, workspace: string): Promise<{ worktree?: WorktreeBinding }>;
  saveWorktree?(id: string, workspace: string, worktree: WorktreeBinding | undefined): Promise<void>;
}
import { withProcessFileLock } from '@ocean/core/file-system';

// Reference: EnterWorktreeTool and ExitWorktreeTool. Keep the existing
// Ocean managed-directory grammar until all host consumers support nested slugs.
const nameSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/);
const enterSchema = z.object({ name: nameSchema.optional() }).strict();
const exitSchema = z.object({ action: z.enum(['keep', 'remove']) }).strict();
const execGit = promisify(execFile);

// Only a session-created, canonically named worktree may be removed.
export function worktreeRemovalParams(binding: WorktreeBinding, workspace: string): GitParams | undefined {
  if (binding.createdBy !== 'EnterWorktree' || !binding.originalHead) return undefined;
  const name = path.basename(binding.path);
  if (!nameSchema.safeParse(name).success || binding.path !== path.join(workspace, '.ocean', 'worktrees', name) || binding.branch !== 'refs/heads/worktree-' + name) return undefined;
  return { action: 'worktree_remove', name };
}

async function gitOutput(cwd: string, args: string[], context: ToolContext): Promise<string> {
  return (await execGit('git', args, { cwd, timeout: 30_000, signal: context.signal, env: gitChildEnv() })).stdout;
}

/** True only when the path itself is gone (manually deleted worktree
 * directory); other lstat failures stay errors for the caller. */
async function pathMissing(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
}

/**
 * Clean up the registration of a worktree whose directory was
 * manually deleted. Plain `git worktree remove` on a missing
 * directory drops only that entry — the branch is retained and
 * other prunable worktrees are untouched (unlike `worktree prune`,
 * which sweeps the whole repository). Never --force: if the
 * directory reappeared in the meantime, git's own dirty check
 * decides and the caller reports the failure.
 */
async function pruneMissingWorktree(
  root: string, target: string, context: ToolContext,
): Promise<void> {
  await gitOutput(root, ['worktree', 'remove', target], context);
}

export function worktreeCreationParams(input: unknown, sessionId: string): GitParams {
  const parsed = enterSchema.parse(input);
  const name = parsed.name ?? 'session-' + createHash('sha256').update(sessionId).digest('hex').slice(0, 20);
  return { action: 'worktree_add', name, branch: 'worktree-' + name };
}

async function withLifecycleLock<T>(workspace: string, action: (root: string) => Promise<T>): Promise<T> {
  const root = await realpath(workspace);
  let dir = root;
  for (const part of ['.ocean', 'worktrees']) {
    dir = path.join(dir, part);
    try { await mkdir(dir, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe managed worktree directory');
  }
  return withProcessFileLock(path.join(dir, '.lifecycle'), () => action(root), { timeoutMs: 500 });
}

export function createWorktreeTools(workspace: string, storage: WorktreeStorage) {
  const save = storage.saveWorktree;
  if (!save) throw new Error('Worktree tools require persistent session storage');
  const enter = {
    name: 'EnterWorktree',
    description: 'Only when the user explicitly requests a worktree: create a new isolated Git worktree from the current repository HEAD and bind this session to it. Optional name; if omitted a stable session name is used. Never enters an existing worktree or creates a nested session binding. Use Bash for ordinary branch operations.',
    inputSchema: enterSchema,
    async execute(input: z.infer<typeof enterSchema>, context: ToolContext) {
      return withLifecycleLock(workspace, async root => {
        context.signal?.throwIfAborted();
        context.verifyCheckpointPolicy?.();
        const current = await storage.load(context.sessionId, workspace);
        if (current.worktree || await realpath(context.cwd) !== root) return { error: 'Already in a worktree session; exit it before entering another.' };
        const params = worktreeCreationParams(input, context.sessionId);
        const target = path.join(root, '.ocean', 'worktrees', params.name!);
        const git = new GitTool(root);
        const listing = await git.execute({ action: 'worktree_list' }, context);
        if (!listing.success) return { error: listing.error ?? 'Cannot verify worktree state.' };
        if (listing.data.some((entry: any) => entry.worktree === target)) {
          // A registered entry whose directory was manually deleted
          // is not an existing worktree: prune the stale entry (the
          // branch is retained) and recreate below, resuming the
          // retained branch when there is one. Anything still on
          // disk keeps the choose-a-new-name refusal.
          if (!await pathMissing(target)) return { error: 'Worktree already exists; choose a new name.' };
          try {
            await pruneMissingWorktree(root, target, context);
          } catch (error) {
            return { error: 'Stale worktree entry could not be cleaned up; inspect the retained registration for ' + target + '. ' + (error as Error).message };
          }
        }
        try { await lstat(target); return { error: 'Worktree destination already exists; choose a new name.' }; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        const before = await git.execute({ action: 'status' }, context);
        if (!before.success || typeof before.data?.sha !== 'string' || !before.data.sha) return { error: 'Cannot verify repository HEAD before creating the worktree.' };
        context.signal?.throwIfAborted();
        context.verifyCheckpointPolicy?.();
        // Branch retained from a manually deleted directory: resume
        // it as-is instead of failing on `worktree add -b`. The
        // binding's originalHead stays the reviewed root HEAD, so
        // ExitWorktree remove still refuses (and the branch with
        // its earlier commits is retained) when the resumed branch
        // is ahead of it.
        let resumeHead: string | undefined;
        try {
          resumeHead = (await gitOutput(
            root, gitReadArgs('rev-parse', ['--verify', '--quiet', 'refs/heads/' + params.branch]), context,
          )).trim() || undefined;
        } catch { resumeHead = undefined; }
        let created: { success: boolean; error?: string; data?: any };
        if (resumeHead) {
          try {
            await gitOutput(root, ['worktree', 'add', target, params.branch!], context);
            created = { success: true, data: { path: target, branch: params.branch, resumed: true } };
          } catch (error) {
            return { error: 'Retained worktree branch could not be resumed; inspect the retained branch ' + params.branch + '. ' + (error as Error).message };
          }
        } else {
          created = await git.execute(params, context);
        }
        if (!created.success) return { error: created.error ?? 'Worktree creation failed.' };
        if (created.data?.existing) return { error: 'Worktree already exists; no session binding was changed.' };
        // Fail closed after creation. Never delete an unverified or partially
        // created worktree during recovery; report its location to the user.
        const registered = await git.execute({ action: 'worktree_list' }, context);
        const branch = 'refs/heads/' + params.branch;
        if (!registered.success || !registered.data.some((entry: any) => entry.worktree === target && entry.branch === branch)) {
          return { error: 'Created worktree could not be verified; inspect the retained directory: ' + target };
        }
        const child = await new GitTool(target).execute({ action: 'status' }, context);
        if (!child.success || child.data.sha !== (resumeHead ?? before.data.sha)) return { error: 'Worktree HEAD differs from the reviewed base; inspect the retained directory: ' + target };
        try {
          context.signal?.throwIfAborted();
          context.verifyCheckpointPolicy?.();
          await save.call(storage, context.sessionId, workspace, { path: target, branch, runId: context.runId, createdBy: 'EnterWorktree', originalHead: before.data.sha });
        } catch (error) {
          return { error: 'Worktree was created but session binding did not complete. Inspect the retained directory: ' + target + '. ' + (error as Error).message };
        }
        return { worktreePath: target, worktreeBranch: params.branch, message: 'Created worktree and bound the current session to it. Use ExitWorktree to leave while retaining the work.' };
      });
    },
  };
  const exit = {
    name: 'ExitWorktree',
    description: 'Only when the user explicitly asks to exit the worktree: keep restores the original workspace while retaining all changes. Remove deletes only a worktree created by EnterWorktree in this session, with no changes (including ignored files) and no new commits. If the state cannot be verified or work exists, use keep. Never discard changes through another tool.',
    inputSchema: exitSchema,
    async execute(input: z.infer<typeof exitSchema>, context: ToolContext) {
      // A no-op exit must not create managed directories or a lock.
      if (!(await storage.load(context.sessionId, workspace)).worktree) return { error: 'No active worktree session. No filesystem changes were made.' };
      return withLifecycleLock(workspace, async root => {
        const current = await storage.load(context.sessionId, workspace);
        if (!current.worktree) return { error: 'No active worktree session. No filesystem changes were made.' };
        // A manually deleted worktree directory cannot be realpath'd;
        // the recorded binding path itself is the identity then, so
        // keep/remove cleanup stays reachable instead of throwing.
        const cwdMatches = await realpath(context.cwd)
          .then(resolved => resolved === current.worktree!.path)
          .catch(() => context.cwd === current.worktree!.path);
        if (!cwdMatches) return { error: 'Worktree session binding changed; inspect the current session before retrying.' };
        context.signal?.throwIfAborted();
        context.verifyCheckpointPolicy?.();
        const binding = current.worktree;
        if (input.action === 'keep') {
          await save.call(storage, context.sessionId, workspace, undefined);
          return { action: 'keep', originalCwd: root, worktreePath: binding.path, worktreeBranch: binding.branch, message: 'Exited worktree; its files and branch are retained.' };
        }
        const removal = worktreeRemovalParams(binding, root);
        if (!removal) return { error: 'Removal is limited to a worktree created by EnterWorktree in this session. Use keep.' };
        const git = new GitTool(root);
        const listing = await git.execute({ action: 'worktree_list' }, context);
        if (!listing.success || !listing.data.some((entry: any) => entry.worktree === binding.path && entry.branch === binding.branch)) {
          return { error: 'Cannot verify the registered worktree and branch. Use keep.' };
        }
        // Directory manually deleted: nothing on disk to verify or
        // lose; cleanup below prunes only the stale registration,
        // and the branch-head check still governs branch deletion.
        const missing = await pathMissing(binding.path);
        if (!missing) {
          // Directory present but its .git link gone: git commands
          // there would silently operate on the parent repository,
          // so state cannot be verified. Refuse, retain for inspection.
          if (await pathMissing(path.join(binding.path, '.git'))) {
            return { error: 'Worktree directory exists but is not a valid worktree (.git missing); removal refused. Inspect it manually or use keep.' };
          }
          try {
            // Reference ExitWorktree verifies dirty files and commits. Ocean also
            // checks ignored files: normal git worktree remove can remove them.
            const dirty = await gitOutput(binding.path, gitReadArgs('status', ['--porcelain=v1', '--untracked-files=all', '--ignored=matching']), context);
            const head = (await gitOutput(binding.path, gitReadArgs('rev-parse', ['HEAD']), context)).trim();
            if (dirty || head !== binding.originalHead) return { error: 'Worktree contains changes or commits after creation; removal refused. Use keep to preserve the work.' };
          } catch (error) { return { error: 'Cannot verify worktree changes; removal refused. ' + (error as Error).message }; }
        }
        context.signal?.throwIfAborted();
        context.verifyCheckpointPolicy?.();
        // Persist the explicitly requested exit BEFORE destructive cleanup.
        // A failed save or a crash before cleanup retains the worktree.
        // Never persist a binding to a directory we have already removed.
        try {
          await save.call(storage, context.sessionId, workspace, undefined);
        } catch (error) {
          return { error: 'Session exit could not be persisted; no worktree removal was attempted. ' + (error as Error).message };
        }
        // Never use --force. Git checks the live worktree state again.
        // If cleanup cannot complete, the exit is still durable; retain the
        // worktree/branch rather than rebind or attempt destructive recovery.
        const retained = (reason: string) => ({
          error: 'Session exited to the original workspace; worktree cleanup did not complete. Inspect the retained branch and directory. ' + reason,
          action: 'keep', originalCwd: root, worktreePath: binding.path, worktreeBranch: binding.branch, branchRetained: true,
        });
        try {
          context.signal?.throwIfAborted();
          context.verifyCheckpointPolicy?.();
          if (missing) {
            await pruneMissingWorktree(root, binding.path, context);
          } else {
            const removed = await git.execute(removal, context);
            if (!removed.success) return retained(removed.error ?? 'Git removal failed.');
          }
        } catch (error) { return retained((error as Error).message); }
        // Retain a branch that advanced concurrently or is not safely merged.
        // -d refuses a checked-out or unmerged branch; never force-delete.
        const branch = binding.branch.slice('refs/heads/'.length);
        try {
          context.signal?.throwIfAborted();
          context.verifyCheckpointPolicy?.();
          const branchHead = (await gitOutput(root, gitReadArgs('rev-parse', ['--verify', binding.branch]), context)).trim();
          if (branchHead !== binding.originalHead) throw new Error('Branch HEAD changed');
          await gitOutput(root, ['branch', '-d', '--', branch], context);
          return { action: 'remove', originalCwd: root, worktreePath: binding.path, worktreeBranch: binding.branch, branchRetained: false, message: 'Removed the clean worktree and merged branch; restored the original workspace.' };
        } catch (error) {
          return { action: 'remove', originalCwd: root, worktreePath: binding.path, worktreeBranch: binding.branch, branchRetained: true, message: 'Removed the clean worktree and restored the original workspace. Branch retained: ' + (error as Error).message };
        }
      });
    },
  };
  return { EnterWorktree: enter, ExitWorktree: exit };
}
