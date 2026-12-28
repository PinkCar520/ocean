import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { GitTool } from '@ocean/local-tools/tools/local/git.js';
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
async function repository() {
  const root = await mkdtemp(join(tmpdir(), 'ocean-git-'));
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.name', 'Test'); git(root, 'config', 'user.email', 'test@example.com');
  await writeFile(join(root, 'agent.ts'), 'old'); await writeFile(join(root, 'user.ts'), 'old');
  git(root, 'add', '--', 'agent.ts', 'user.ts'); git(root, 'commit', '-m', 'initial');
  return root;
}
describe('safe Git workflow', () => {
  it('refuses a commit without an explicit reviewed file manifest', async () => {
    const root = await repository();
    try {
      await writeFile(join(root, 'user.ts'), 'user'); git(root, 'add', '--', 'user.ts');
      const head = git(root, 'rev-parse', 'HEAD');
      expect((await new GitTool(root).execute({ action: 'commit', message: 'agent change' })).success).toBe(false);
      expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
      expect(git(root, 'diff', '--cached', '--name-only')).toBe('user.ts');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

import { createHash } from 'node:crypto';
import { Checkpoints } from '@ocean/local-tools/utils/checkpoints.js';
import { createGitAgentTool } from '@ocean/local-tools/tools/local/git-agent.js';
import { SessionStore } from '../../utils/session-store.js';
import { toAgentToolSet } from '../index.js';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
it('commits only checkpoint-owned files and preserves unrelated staged/unstaged user changes', async () => {
  const root = await repository();
  try {
    const context = { cwd: root, userId: 'u', sessionId: 's' };
    await writeFile(join(root, 'user.ts'), 'staged user'); git(root, 'add', '--', 'user.ts');
    await writeFile(join(root, 'user.ts'), 'unstaged user');
    const checkpointId = await new Checkpoints(context).change([{ path: 'agent.ts', content: 'agent change' }]);
    const manifest = { paths: ['agent.ts'], expectedHead: git(root, 'rev-parse', 'HEAD'), expectedHashes: { 'agent.ts': hash('agent change') }, checkpointIds: [checkpointId] };
    const tool = createGitAgentTool(root);
    expect(await tool.execute({ action: 'add', ...manifest }, context)).not.toHaveProperty('error');
    expect(await tool.execute({ action: 'commit', message: 'agent fix', ...manifest }, context)).not.toHaveProperty('error');
    const committed = git(root, 'rev-parse', 'HEAD');
    expect(await tool.execute({ action: 'commit', message: 'duplicate', ...manifest }, context)).toHaveProperty('error');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(committed);
    expect(git(root, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).toBe('agent.ts');
    expect(git(root, 'show', ':user.ts')).toBe('staged user');
    expect(await readFile(join(root, 'user.ts'), 'utf8')).toBe('unstaged user');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('user.ts');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('refuses checkpoint ownership when user edits predate or follow the agent change', async () => {
  const root = await repository();
  try {
    const context = { cwd: root, userId: 'u', sessionId: 's' };
    await writeFile(join(root, 'agent.ts'), 'user before');
    const id = await new Checkpoints(context).change([{ path: 'agent.ts', content: 'agent after' }]);
    expect(await createGitAgentTool(root).execute({ action: 'commit', paths: ['agent.ts'], message: 'unsafe', expectedHead: git(root, 'rev-parse', 'HEAD'), expectedHashes: { 'agent.ts': hash('agent after') }, checkpointIds: [id] }, context)).toHaveProperty('error');
    expect(git(root, 'log', '-1', '--format=%s')).toBe('initial');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('creates isolated worktrees, executes tools there, persists binding and refuses dirty removal', async () => {
  const root = await repository();
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const context = { cwd: root, userId: 'u', sessionId: session.id };
    const tools = await toAgentToolSet(context, undefined, [], store);
    expect(await tools.local_git.execute({ action: 'worktree_add', name: 'task-b', branch: 'task/b' }, {})).not.toHaveProperty('error');
    expect(await tools.EnterWorktree.execute({ name: 'task-a' }, {})).not.toHaveProperty('error');
    const target = join(root, '.ocean/worktrees/task-a');
    const restoredTools = await toAgentToolSet(context, undefined, [], new SessionStore(join(root, 'sessions')));
    expect((await restoredTools.file_write.execute({ path: 'agent.ts', content: 'isolated' }, {})).error).toBeUndefined();
    expect(await readFile(join(target, 'agent.ts'), 'utf8')).toBe('isolated');
    expect(await readFile(join(root, 'agent.ts'), 'utf8')).toBe('old');
    expect(await readFile(join(root, '.ocean/worktrees/task-b/agent.ts'), 'utf8')).toBe('old');
    const shell = await restoredTools.bash.execute({ command: 'pwd' }, {});
    expect(shell.data.stdout.trim()).toBe(await realpath(target));
    expect(await restoredTools.ExitWorktree.execute({ action: 'keep' }, {})).not.toHaveProperty('error');
    expect(await restoredTools.local_git.execute({ action: 'worktree_remove', name: 'task-a' }, {})).toHaveProperty('error');
    expect(await restoredTools.local_git.execute({ action: 'worktree_remove', name: 'task-b' }, {})).not.toHaveProperty('error');
  } finally { await rm(root, { recursive: true, force: true }); }
});

import { execFileSync as exec } from 'node:child_process';
it('restores worktree binding and file tool execution in a fresh process', async () => {
  const root = await repository();
  try {
    const storeRoot = join(root, 'sessions');
    const store = new SessionStore(storeRoot);
    const session = await store.create(root);
    const context = { cwd: root, userId: 'u', sessionId: session.id };
    const tools = await toAgentToolSet(context, undefined, [], store);
    expect(await tools.EnterWorktree.execute({ name: 'restart' }, {})).not.toHaveProperty('error');
    expect(await tools.EnterWorktree.execute({ name: 'restart' }, {})).toHaveProperty('error');
    expect(tools.local_git.inputSchema.safeParse({ action: 'worktree_enter', name: 'restart' }).success).toBe(false);
    expect(await createGitAgentTool(root).execute({ action: 'worktree_enter', name: 'restart' }, context)).toHaveProperty('error', expect.stringContaining('Unsupported Git action'));
    const script = `import {SessionStore} from './src/utils/session-store.ts'; import {toAgentToolSet} from './src/tools/index.ts'; const tools=await toAgentToolSet({cwd:process.argv[1],userId:'u',sessionId:process.argv[3]},undefined,[],new SessionStore(process.argv[2])); const result=await tools.file_read.execute({path:'agent.ts'},{}); console.log(JSON.stringify(result));`;
    const result = JSON.parse(exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, root, storeRoot, session.id], { encoding: 'utf8' }));
    expect(result.error).toBeUndefined();
    expect(JSON.stringify(result)).toContain('.ocean/worktrees/restart');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('pulls only after a fresh upstream and HEAD check and fast-forwards without stashing local edits', async () => {
  const upstream = await repository();
  const consumer = await mkdtemp(join(tmpdir(), 'ocean-git-pull-'));
  try {
    git(consumer, 'clone', '--', upstream, '.');
    const status = await new GitTool(consumer).execute({ action: 'status' });
    const { branch, sha, upstream: tracking } = status.data;
    git(upstream, 'add', '-A');
    git(upstream, 'commit', '--allow-empty', '-m', 'fast forward');
    await writeFile(join(consumer, 'user.ts'), 'preserve my edit');
    const { createGitAgentTool } = await import('@ocean/local-tools/tools/local/git-agent.js');
    const tool = createGitAgentTool(consumer);
    const context = { cwd: consumer } as Parameters<typeof tool.execute>[1];
    const input = { action: 'pull', branch, expectedHead: sha, expectedUpstream: tracking };
    expect(tool.requiresApproval(input)).toBe(true);
    expect(await tool.execute({ ...input, expectedHead: 'stale' }, context)).toHaveProperty('error', expect.stringContaining('changed'));
    expect(git(consumer, 'rev-parse', 'HEAD')).toBe(sha);
    expect(await tool.execute(input, context)).toMatchObject({ data: {
      previousHead: sha, head: git(upstream, 'rev-parse', 'HEAD'), upstream: 'origin/main',
    } });
    expect(await readFile(join(consumer, 'user.ts'), 'utf8')).toBe('preserve my edit');
  } finally {
    await rm(consumer, { recursive: true, force: true });
    await rm(upstream, { recursive: true, force: true });
  }
});

it('distinguishes staged, unstaged, untracked and renamed paths with spaces', async () => {
  const root = await repository();
  try {
    expect((await new GitTool(root).execute({ action: 'status' })).data.upstream).toBeNull();
    git(root, 'branch', 'upstream-fixture');
    git(root, 'branch', '--set-upstream-to=upstream-fixture');
    git(root, 'mv', 'agent.ts', 'renamed file.ts');
    await writeFile(join(root, 'user.ts'), 'unstaged');
    await writeFile(join(root, 'new file.ts'), 'untracked');
    const status = await new GitTool(root).execute({ action: 'status' });
    expect(status.data.upstream).toBe('upstream-fixture');
    expect(status.data.staged).toContainEqual(expect.objectContaining({ index: 'R', path: 'renamed file.ts', originalPath: 'agent.ts' }));
    expect(status.data.unstaged).toHaveLength(1);
    expect(status.data.untracked).toEqual(['new file.ts']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not start a worktree creation after cancellation', async () => {
  const root = await repository();
  try {
    const controller = new AbortController(); controller.abort();
    const result = await new GitTool(root).execute({ action: 'worktree_add', name: 'cancelled', branch: 'task/cancelled' }, { signal: controller.signal });
    expect(result.success).toBe(false);
    expect(git(root, 'worktree', 'list', '--porcelain')).not.toContain('task/cancelled');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('protects a pre-existing staged version of the selected file', async () => {
  const root = await repository();
  try {
    await writeFile(join(root, 'agent.ts'), 'user staged'); git(root, 'add', '--', 'agent.ts');
    await writeFile(join(root, 'agent.ts'), 'old');
    const context = { cwd: root, userId: 'u', sessionId: 's' };
    const id = await new Checkpoints(context).change([{ path: 'agent.ts', content: 'agent' }]);
    const result = await createGitAgentTool(root).execute({ action: 'commit', message: 'blocked', paths: ['agent.ts'], expectedHead: git(root, 'rev-parse', 'HEAD'), expectedHashes: { 'agent.ts': hash('agent') }, checkpointIds: [id] }, context);
    expect(result).toHaveProperty('error', 'Pre-existing staged changes in agent.ts');
    expect(git(root, 'show', ':agent.ts')).toBe('user staged');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('P0: a concurrent HEAD change rejects the stale manifest without changing index or HEAD', async () => {
 const root = await repository();
 try {
  const expectedHead = git(root, 'rev-parse', 'HEAD');
  // Trigger: another writer advances HEAD after review.
  git(root, 'commit', '--allow-empty', '-m', 'concurrent');
  const currentHead = git(root, 'rev-parse', 'HEAD');
  await writeFile(join(root, 'agent.ts'), 'agent change');
  const result = await new GitTool(root).execute({ action: 'commit', message: 'must not commit', paths: ['agent.ts'], expectedHead, expectedHashes: { 'agent.ts': hash('agent change') } });
  expect(result).toMatchObject({ success: false, error: expect.stringContaining('HEAD changed') });
  // Forbidden: stale commit or index mutation. Recovery: re-review current HEAD.
  expect(git(root, 'rev-parse', 'HEAD')).toBe(currentHead);
  expect(git(root, 'diff', '--cached', '--name-only')).toBe('');
  expect(await readFile(join(root, 'agent.ts'), 'utf8')).toBe('agent change');
 } finally { await rm(root, { recursive: true, force: true }); }
});


it('reports missing review inputs rather than falsely claiming later file changes', async () => {
  const root = await repository();
  try {
    const context = { cwd: root, userId: 'u', sessionId: 's' };
    const checkpointId = await new Checkpoints(context).change([{ path: 'agent.ts', content: 'changed' }]);
    const tool = createGitAgentTool(root);
    const input = { action: 'add', paths: ['agent.ts'], checkpointIds: [checkpointId] };
    expect(await tool.execute(input, context)).toHaveProperty('error', expect.stringContaining('Missing expectedHead'));
    expect(await tool.execute({ ...input, expectedHead: git(root, 'rev-parse', 'HEAD') }, context)).toHaveProperty('error', expect.stringContaining('Missing expectedHashes'));
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('delivers reviewed Git changes through Bash without checkpoint arguments and retains unrelated staging', async () => {
  const root = await repository();
  try {
    await writeFile(join(root, 'user.ts'), 'staged user change');
    git(root, 'add', '--', 'user.ts');
    await writeFile(join(root, 'user.ts'), 'unstaged user change');
    // A normal shell-originated edit has no Ocean checkpoint.
    await writeFile(join(root, 'agent.ts'), 'reviewed agent change');
    const tools = await toAgentToolSet({ cwd: root, userId: 'u', sessionId: 'rs01-shell-git' });
    const status = await tools.bash.execute({ command: 'git status --short' }, {});
    expect(status.error).toBeUndefined();
    expect(status.data.stdout).toContain('agent.ts');
    const diff = await tools.bash.execute({ command: 'git diff -- agent.ts' }, {});
    expect(diff.error).toBeUndefined();
    expect(diff.data.stdout).toContain('reviewed agent change');
    expect((await tools.bash.execute({ command: 'git add -- agent.ts' }, {})).error).toBeUndefined();
    const committed = await tools.bash.execute({ command: 'git commit --only -m "agent change" -- agent.ts' }, {});
    expect(committed.error).toBeUndefined();
    expect(committed.data.gitOperation).toMatchObject({ operation: 'commit', evidence: 'command_output', commitSha: expect.stringMatching(/^[0-9a-f]+$/) });
    expect(git(root, 'rev-parse', 'HEAD').startsWith(committed.data.gitOperation.commitSha)).toBe(true);
    expect(git(root, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).toBe('agent.ts');
    expect(git(root, 'show', ':user.ts')).toBe('staged user change');
    expect(await readFile(join(root, 'user.ts'), 'utf8')).toBe('unstaged user change');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('user.ts');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('enters a new isolated worktree with the reference tool name, restores it and exits without discarding changes', async () => {
  const root = await repository();
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const context = { cwd: root, userId: 'u', sessionId: session.id };
    const tools = await toAgentToolSet(context, undefined, [], store);
    expect(tools.EnterWorktree.requiresApproval({ name: 'rs01' })).toBe(true);
    expect(tools.EnterWorktree.inputSchema.safeParse({ name: '../escape' }).success).toBe(false);
    const entered = await tools.EnterWorktree.execute({ name: 'rs01' }, {});
    expect(entered.error).toBeUndefined();
    expect(entered.worktreeBranch).toBe('worktree-rs01');
    const binding = (await store.load(session.id, root)).worktree;
    expect(binding).toMatchObject({ branch: 'refs/heads/worktree-rs01', createdBy: 'EnterWorktree', originalHead: git(root, 'rev-parse', 'HEAD') });
    expect(await tools.EnterWorktree.execute({ name: 'nested' }, {})).toHaveProperty('error', expect.stringContaining('Already in a worktree'));
    const restored = await toAgentToolSet(context, undefined, [], new SessionStore(join(root, 'sessions')));
    expect((await restored.file_write.execute({ path: 'agent.ts', content: 'worktree change' }, {})).error).toBeUndefined();
    expect(await readFile(join(root, 'agent.ts'), 'utf8')).toBe('old');
    expect(await readFile(join(entered.worktreePath, 'agent.ts'), 'utf8')).toBe('worktree change');
    expect(restored.ExitWorktree.inputSchema.safeParse({ action: 'remove' }).success).toBe(true);
    expect(await restored.ExitWorktree.execute({ action: 'remove' }, {})).toHaveProperty('error', expect.stringContaining('contains changes'));
    expect((await store.load(session.id, root)).worktree).toBeDefined();
    expect((await restored.ExitWorktree.execute({ action: 'keep' }, {})).error).toBeUndefined();
    expect((await store.load(session.id, root)).worktree).toBeUndefined();
    expect(await readFile(join(entered.worktreePath, 'agent.ts'), 'utf8')).toBe('worktree change');
    expect(await restored.EnterWorktree.execute({ name: 'rs01' }, {})).toHaveProperty('error', expect.stringContaining('already exists'));
    expect(await restored.ExitWorktree.execute({ action: 'keep' }, {})).toHaveProperty('error', expect.stringContaining('No active worktree'));
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('removes a verified clean session-created worktree and restores the original workspace', async () => {
  const root = await repository();
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const tools = await toAgentToolSet({ cwd: root, userId: 'u', sessionId: session.id }, undefined, [], store);
    const entered = await tools.EnterWorktree.execute({ name: 'clean-exit' }, {});
    expect(entered.error).toBeUndefined();
    const result = await tools.ExitWorktree.execute({ action: 'remove' }, {});
    expect(result).toMatchObject({ action: 'remove', branchRetained: false });
    expect((await store.load(session.id, root)).worktree).toBeUndefined();
    expect(git(root, 'worktree', 'list', '--porcelain')).not.toContain('worktree-clean-exit');
    expect(git(root, 'branch', '--list', 'worktree-clean-exit')).toBe('');
    await expect(readFile(join(entered.worktreePath, 'agent.ts'), 'utf8')).rejects.toThrow();
    expect(await readFile(join(root, 'agent.ts'), 'utf8')).toBe('old');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses removal of committed work or a legacy-bound worktree without changing the binding', async () => {
  const root = await repository();
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const context = { cwd: root, userId: 'u', sessionId: session.id };
    const tools = await toAgentToolSet(context, undefined, [], store);
    const entered = await tools.EnterWorktree.execute({ name: 'committed-exit' }, {});
    expect(entered.error).toBeUndefined();
    git(entered.worktreePath, 'commit', '--allow-empty', '-m', 'new work');
    expect(await tools.ExitWorktree.execute({ action: 'remove' }, {})).toHaveProperty('error', expect.stringContaining('commits'));
    expect((await store.load(session.id, root)).worktree).toBeDefined();
    expect((await tools.ExitWorktree.execute({ action: 'keep' }, {})).error).toBeUndefined();
    // Historical records may lack ownership proof. Test the stored data,
    // not a retired tool that would create a second lifecycle implementation.
    await store.saveWorktree(session.id, root, { path: entered.worktreePath, branch: 'refs/heads/worktree-committed-exit' });
    expect(await tools.ExitWorktree.execute({ action: 'remove' }, {})).toHaveProperty('error', expect.stringContaining('created by EnterWorktree'));
    expect((await store.load(session.id, root)).worktree).toBeDefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('uses the same hardened Git read arguments for internal structured reads and Bash', async () => {
  const root = await repository();
  try {
    git(root, 'config', 'diff.external', 'false');
    await writeFile(join(root, 'agent.ts'), 'reviewed change');
    const tool = new GitTool(root);
    const status = await tool.execute({ action: 'status' });
    expect(status.success).toBe(true);
    expect(status.data.unstaged).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'agent.ts' })]));
    const diff = await tool.execute({ action: 'diff', paths: ['agent.ts'] });
    expect(diff.success).toBe(true);
    expect(diff.data.raw).toContain('+reviewed change');
    expect(diff.data.command).toContain('--no-ext-diff');
    expect(diff.data.command).toContain('core.fsmonitor=false');
    const tools = await toAgentToolSet({ cwd: root, userId: 'u', sessionId: 'git-read-hardening' });
    const shell = await tools.bash.execute({ command: 'git diff -- agent.ts' }, {});
    expect(shell.error).toBeUndefined();
    expect(shell.data.stdout).toContain('+reviewed change');
    expect(git(root, 'config', 'diff.external')).toBe('false');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('treats a real successful stderr-only Git push as success and still rejects a nonzero exit', async () => {
  const root = await repository();
  const remote = await mkdtemp(join(tmpdir(), 'ocean-git-remote-'));
  try {
    git(remote, 'init', '--bare');
    git(root, 'remote', 'add', 'origin', remote);
    const tool = new GitTool(root);
    const result = await tool.execute({ action: 'push', remote: 'origin', branch: 'main' });
    expect(result.success).toBe(true);
    expect(result.data.raw).toContain('[new branch]');
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(git(root, 'rev-parse', 'HEAD'));
    const failed = await tool.execute({ action: 'push', remote: 'missing-origin', branch: 'main' });
    expect(failed.success).toBe(false);
    expect(failed.error).toBeTruthy();
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(remote, { recursive: true, force: true });
  }
});


it('retains an explicit prior Git enter denial after retiring the old executor', async () => {
  const root = await repository();
  try {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(root, '.ocean'));
    await writeFile(join(root, '.ocean', 'settings.json'), JSON.stringify({ deny: ['Git(worktree_enter)'] }));
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const tools = await toAgentToolSet({ cwd: root, userId: 'u', sessionId: session.id, permissionSources: new Set(['project'] as const) }, undefined, [], store);
    const input = { name: 'denied' };
    expect(await tools.EnterWorktree.beforeApproval(input)).toContain('denied');
    expect(await tools.EnterWorktree.execute(input, {})).toHaveProperty('error', expect.stringContaining('denied'));
    expect((await store.load(session.id, root)).worktree).toBeUndefined();
    expect(git(root, 'worktree', 'list', '--porcelain')).not.toContain('worktree-denied');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not remove a clean worktree until the session exit is persisted', async () => {
  const root = await repository();
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const context = { cwd: root, userId: 'u', sessionId: session.id };
    const tools = await toAgentToolSet(context, undefined, [], store);
    const entered = await tools.EnterWorktree.execute({ name: 'save-failure' }, {});
    expect(entered.error).toBeUndefined();
    const fail = vi.spyOn(store, 'saveWorktree').mockRejectedValueOnce(new Error('injected persistence failure'));
    try {
      // Worktree tools capture the storage method at construction. Install
      // the fault before constructing the resumed tool set, not afterwards.
      const failingTools = await toAgentToolSet(context, undefined, [], store);
      expect(await failingTools.ExitWorktree.execute({ action: 'remove' }, {})).toHaveProperty('error', expect.stringContaining('no worktree removal was attempted'));
      expect(fail).toHaveBeenCalledTimes(1);
      expect(fail).toHaveBeenCalledWith(session.id, root, undefined);
    } finally { fail.mockRestore(); }
    expect((await store.load(session.id, root)).worktree?.path).toBe(entered.worktreePath);
    expect(await readFile(join(entered.worktreePath, 'agent.ts'), 'utf8')).toBe('old');
    const resumed = await toAgentToolSet(context, undefined, [], new SessionStore(join(root, 'sessions')));
    expect(await resumed.ExitWorktree.execute({ action: 'remove' }, {})).toMatchObject({ action: 'remove', branchRetained: false });
    expect((await store.load(session.id, root)).worktree).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('prunes a manually deleted worktree on exit remove and resumes its branch on re-enter', async () => {
  const root = await repository();
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const context = { cwd: root, userId: 'u', sessionId: session.id };
    const tools = await toAgentToolSet(context, undefined, [], store);
    const entered = await tools.EnterWorktree.execute({ name: 'deleted' }, {});
    expect(entered.error).toBeUndefined();
    await writeFile(join(entered.worktreePath, 'agent.ts'), 'committed in worktree');
    git(entered.worktreePath, 'commit', '-qam', 'worktree work');
    const resumed = await toAgentToolSet(context, undefined, [], new SessionStore(join(root, 'sessions')));
    await rm(entered.worktreePath, { recursive: true, force: true });

    // Directory gone: exit remove prunes only the stale registration;
    // the advanced branch (with its commit) is retained, not deleted.
    expect(await resumed.ExitWorktree.execute({ action: 'remove' }, {}))
      .toMatchObject({ action: 'remove', branchRetained: true });
    expect((await store.load(session.id, root)).worktree).toBeUndefined();
    expect(git(root, 'worktree', 'list', '--porcelain'))
      .not.toContain(entered.worktreePath);
    expect(git(root, 'show', 'worktree-deleted:agent.ts'))
      .toBe('committed in worktree');

    // Re-entering the same name resumes the retained branch instead
    // of failing on the stale entry or the existing branch.
    const again = await toAgentToolSet(context, undefined, [], new SessionStore(join(root, 'sessions')));
    const reentered = await again.EnterWorktree.execute({ name: 'deleted' }, {});
    expect(reentered.error).toBeUndefined();
    expect(await readFile(join(reentered.worktreePath, 'agent.ts'), 'utf8'))
      .toBe('committed in worktree');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('retains the worktree on cleanup refusal after durable exit without stale session binding', async () => {
  const root = await repository();
  try {
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const context = { cwd: root, userId: 'u', sessionId: session.id };
    const tools = await toAgentToolSet(context, undefined, [], store);
    const entered = await tools.EnterWorktree.execute({ name: 'cleanup-failure' }, {});
    expect(entered.error).toBeUndefined();
    const save = store.saveWorktree.bind(store);
    const inject = vi.spyOn(store, 'saveWorktree').mockImplementationOnce(async (...args) => {
      await save(...args);
      await writeFile(join(entered.worktreePath, 'agent.ts'), 'user edit during exit');
    });
    try {
      const resumedWithFault = await toAgentToolSet(context, undefined, [], store);
      expect(await resumedWithFault.ExitWorktree.execute({ action: 'remove' }, {})).toMatchObject({
        error: expect.stringContaining('cleanup did not complete'), action: 'keep', branchRetained: true,
      });
      expect(inject).toHaveBeenCalledTimes(1);
      expect(inject).toHaveBeenCalledWith(session.id, root, undefined);
    } finally { inject.mockRestore(); }
    expect((await store.load(session.id, root)).worktree).toBeUndefined();
    expect(await readFile(join(entered.worktreePath, 'agent.ts'), 'utf8')).toBe('user edit during exit');
    expect(git(root, 'worktree', 'list', '--porcelain')).toContain('refs/heads/worktree-cleanup-failure');
    expect(git(root, 'rev-parse', 'refs/heads/worktree-cleanup-failure')).toBe(git(root, 'rev-parse', 'HEAD'));
    const resumed = await toAgentToolSet(context, undefined, [], new SessionStore(join(root, 'sessions')));
    expect((await resumed.bash.execute({ command: 'pwd' }, {})).data.stdout.trim()).toBe(await realpath(root));
  } finally { await rm(root, { recursive: true, force: true }); }
});
