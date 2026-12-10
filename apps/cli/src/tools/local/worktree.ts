import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { GitTool, type GitParams } from './git.js';
import type { PlanStorage } from '../task-plan.js';
import type { ToolContext } from '../../types.js';
import { withProcessFileLock } from '../../utils/file-system.js';

// Reference: EnterWorktreeTool and ExitWorktreeTool. Keep the existing
// Ocean managed-directory grammar until all host consumers support nested slugs.
const nameSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/);
const enterSchema = z.object({ name: nameSchema.optional() }).strict();
const exitSchema = z.object({ action: z.literal('keep') }).strict();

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

export function createWorktreeTools(workspace: string, storage: PlanStorage) {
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
        if (listing.data.some((entry: any) => entry.worktree === target)) return { error: 'Worktree already exists; choose a new name.' };
        try { await lstat(target); return { error: 'Worktree destination already exists; choose a new name.' }; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        const before = await git.execute({ action: 'status' }, context);
        if (!before.success || typeof before.data?.sha !== 'string' || !before.data.sha) return { error: 'Cannot verify repository HEAD before creating the worktree.' };
        context.signal?.throwIfAborted();
        context.verifyCheckpointPolicy?.();
        const created = await git.execute(params, context);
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
        if (!child.success || child.data.sha !== before.data.sha) return { error: 'Worktree HEAD differs from the reviewed base; inspect the retained directory: ' + target };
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
    description: 'Only when the user explicitly asks to exit the worktree: restore the original session workspace and keep the worktree directory, branch, and all changes. Destructive removal is not supported by this migration slice.',
    inputSchema: exitSchema,
    async execute(_input: z.infer<typeof exitSchema>, context: ToolContext) {
      return withLifecycleLock(workspace, async root => {
        const current = await storage.load(context.sessionId, workspace);
        if (!current.worktree) return { error: 'No active worktree session. No filesystem changes were made.' };
        if (await realpath(context.cwd) !== current.worktree.path) return { error: 'Worktree session binding changed; inspect the current session before retrying.' };
        context.signal?.throwIfAborted();
        context.verifyCheckpointPolicy?.();
        await save.call(storage, context.sessionId, workspace, undefined);
        return { action: 'keep', originalCwd: root, worktreePath: current.worktree.path, worktreeBranch: current.worktree.branch, message: 'Exited worktree; its files and branch are retained.' };
      });
    },
  };
  return { EnterWorktree: enter, ExitWorktree: exit };
}
