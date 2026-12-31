import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { gitChildEnv } from '@ocean/local-tools/utils/git-env.js';
import {
  createPermanentDesktopWorktree,
  ensureDesktopWorktree,
  getDesktopSessionWorktree,
  listDesktopBranches,
  listDesktopWorktrees,
  removeDesktopWorktree,
  resolveBranchPrefix,
  switchDesktopBranch,
  worktreeNameForSession,
} from './desktop-worktree.js';

const dirs: string[] = [];

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ocean-worktree-'));
  dirs.push(dir);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'file.txt'), 'base\n');
  writeFileSync(join(dir, '.gitignore'), '.env\n.ocean/\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('desktop worktree', () => {
  test('two sessions get isolated worktrees and branches', async () => {
    const repo = makeRepo();
    const a = await ensureDesktopWorktree({ workspace: repo, sessionId: 'session-a' });
    const b = await ensureDesktopWorktree({ workspace: repo, sessionId: 'session-b' });
    expect(a.created).toBe(true);
    expect(a.path).not.toBe(b.path);
    expect(a.branch).toBe(`ocean/${a.name}`);
    expect(a.path).toContain(join('.ocean', 'worktrees'));
    writeFileSync(join(a.path, 'file.txt'), 'from a\n');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(b.path, 'file.txt'), 'utf8')).toBe('base\n');
    expect(readFileSync(join(repo, 'file.txt'), 'utf8')).toBe('base\n');
  });

  test('listing a non-git folder is an empty list, not an error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocean-not-git-'));
    dirs.push(dir);
    await expect(listDesktopWorktrees(dir)).resolves.toEqual([]);
    await expect(listDesktopWorktrees(join(dir, 'missing'))).resolves.toEqual([]);
  });

  test('same session resumes its worktree with changes retained', async () => {
    const repo = makeRepo();
    const first = await ensureDesktopWorktree({ workspace: repo, sessionId: 's1' });
    writeFileSync(join(first.path, 'file.txt'), 'edited\n');
    const again = await ensureDesktopWorktree({ workspace: repo, sessionId: 's1' });
    expect(again.created).toBe(false);
    expect(again.path).toBe(first.path);
    const listed = await listDesktopWorktrees(repo);
    expect(listed).toHaveLength(1);
    expect(listed[0].dirty).toBe(true);
  });

  test('worktreeinclude copies ignored files into a fresh worktree', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');
    writeFileSync(join(repo, '.worktreeinclude'), '.env\n../escape\n/missing\n');
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 's2' });
    expect(existsSync(join(wt.path, '.env'))).toBe(true);
  });

  test('manual removal refuses dirty worktrees and retains the branch', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 's3' });
    writeFileSync(join(wt.path, 'file.txt'), 'dirty\n');
    await expect(removeDesktopWorktree({ workspace: repo, name: wt.name }))
      .rejects.toThrow(/uncommitted/);
    expect(existsSync(wt.path)).toBe(true);
    execFileSync('git', ['checkout', '--', 'file.txt'], { cwd: wt.path });
    const removed = await removeDesktopWorktree({ workspace: repo, name: wt.name });
    expect(removed.branch).toBe(wt.branch);
    expect(existsSync(wt.path)).toBe(false);
    const branches = execFileSync('git', ['branch', '--list', wt.branch], {
      cwd: repo, encoding: 'utf8',
    });
    expect(branches).toContain(wt.name);
    // Resuming after manual removal reuses the retained branch.
    const resumed = await ensureDesktopWorktree({ workspace: repo, sessionId: 's3' });
    expect(resumed.branch).toBe(wt.branch);
    expect(existsSync(resumed.path)).toBe(true);
  });

  test('branch prefix is configurable and validated', () => {
    expect(resolveBranchPrefix({})).toBe('ocean/');
    expect(resolveBranchPrefix({ OCEAN_WORKTREE_BRANCH_PREFIX: 'wt-' })).toBe('wt-');
    expect(resolveBranchPrefix({ OCEAN_WORKTREE_BRANCH_PREFIX: 'team/wt' })).toBe('team/wt/');
    expect(() => resolveBranchPrefix({ OCEAN_WORKTREE_BRANCH_PREFIX: '../x' })).toThrow();
    expect(worktreeNameForSession('x')).toMatch(/^session-[0-9a-f]{16}$/);
  });

  test('branch list is real git truth: current first, non-git and empty repo no pill', async () => {
    const repo = makeRepo();
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    const initial = git('branch', '--show-current').trim();
    git('branch', 'feat/alpha');
    git('branch', 'fix/beta');
    const listed = await listDesktopBranches(repo);
    expect(listed.git).toBe(true);
    expect(listed.current).toBe(initial);
    expect(listed.branches[0]).toBe(initial);
    expect(listed.branches).toContain('feat/alpha');
    expect(listed.branches).toContain('fix/beta');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(repo, 'sub'));
    expect((await listDesktopBranches(join(repo, 'sub'))).git).toBe(true);
    const plain = mkdtempSync(join(tmpdir(), 'ocean-plain-'));
    dirs.push(plain);
    expect(await listDesktopBranches(plain))
      .toEqual({ git: false, current: null, branches: [] });
    expect((await listDesktopBranches(join(plain, 'missing'))).git).toBe(false);
    const empty = mkdtempSync(join(tmpdir(), 'ocean-empty-'));
    dirs.push(empty);
    execFileSync('git', ['init', '-q'], { cwd: empty });
    // No HEAD to branch from: creation would fail, so no pill.
    expect((await listDesktopBranches(empty)).git).toBe(false);
    // Detached HEAD: git true, current null, branches still listed.
    git('checkout', '-q', '--detach', 'HEAD');
    const detached = await listDesktopBranches(repo);
    expect(detached.git).toBe(true);
    expect(detached.current).toBeNull();
    expect(detached.branches).toContain(initial);
  });

  test('switch bases the checkout on the picked branch; dirty refuses explicitly', async () => {
    const repo = makeRepo();
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    const initial = git('branch', '--show-current').trim();
    git('checkout', '-qb', 'feat/picked');
    writeFileSync(join(repo, 'picked.txt'), 'picked\n');
    git('add', '.');
    git('commit', '-qm', 'picked');
    git('checkout', '-q', initial);
    const switched = await switchDesktopBranch({
      workspace: repo, branch: 'feat/picked',
    });
    expect(switched).toEqual({ branch: 'feat/picked', switched: true });
    expect(git('branch', '--show-current').trim()).toBe('feat/picked');
    expect(existsSync(join(repo, 'picked.txt'))).toBe(true);
    // Already there: no-op even when dirty (work in place is the user's).
    writeFileSync(join(repo, 'file.txt'), 'dirty\n');
    expect(await switchDesktopBranch({ workspace: repo, branch: 'feat/picked' }))
      .toEqual({ branch: 'feat/picked', switched: false });
    // Dirty switch to another branch refuses, checkout untouched.
    await expect(switchDesktopBranch({ workspace: repo, branch: initial }))
      .rejects.toThrow(/uncommitted or untracked/);
    expect(git('branch', '--show-current').trim()).toBe('feat/picked');
    // Untracked files refuse too; a deleted/unknown branch refuses.
    git('checkout', '--', 'file.txt');
    writeFileSync(join(repo, 'untracked.txt'), 'new\n');
    await expect(switchDesktopBranch({ workspace: repo, branch: initial }))
      .rejects.toThrow(/uncommitted or untracked/);
    rmSync(join(repo, 'untracked.txt'));
    await expect(switchDesktopBranch({ workspace: repo, branch: 'feat/gone' }))
      .rejects.toThrow(/does not exist/);
    expect(git('branch', '--show-current').trim()).toBe('feat/picked');
    // Clean switch back works.
    expect((await switchDesktopBranch({ workspace: repo, branch: initial })).switched)
      .toBe(true);
  });

  test('new worktree from a picked branch starts at that branch tip', async () => {
    const repo = makeRepo();
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    const initial = git('branch', '--show-current').trim();
    git('checkout', '-qb', 'feat/base');
    writeFileSync(join(repo, 'base.txt'), 'from base\n');
    git('add', '.');
    git('commit', '-qm', 'base work');
    const baseTip = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', initial);
    const wt = await ensureDesktopWorktree({
      workspace: repo, sessionId: 's-base', baseBranch: 'feat/base',
    });
    expect(wt.created).toBe(true);
    expect(existsSync(join(wt.path, 'base.txt'))).toBe(true);
    expect(execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: wt.path, encoding: 'utf8',
    }).trim()).toBe(baseTip);
    // Main checkout never moved.
    expect(git('branch', '--show-current').trim()).toBe(initial);
    // Unknown base branch refuses instead of falling back to HEAD.
    await expect(ensureDesktopWorktree({
      workspace: repo, sessionId: 's-gone', baseBranch: 'feat/gone',
    })).rejects.toThrow(/does not exist/);
  });

  test('session worktree lookup finds only that session entry', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 's4' });
    const found = await getDesktopSessionWorktree({ workspace: repo, sessionId: 's4' });
    expect(found).toMatchObject({ name: wt.name, branch: wt.branch, dirty: false });
    expect(await getDesktopSessionWorktree({ workspace: repo, sessionId: 'other' }))
      .toBeNull();
    const plain = mkdtempSync(join(tmpdir(), 'ocean-plain-'));
    dirs.push(plain);
    expect(await getDesktopSessionWorktree({ workspace: plain, sessionId: 's4' }))
      .toBeNull();
  });

  test('commit-and-remove commits dirty work to the retained branch', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 's5' });
    writeFileSync(join(wt.path, 'file.txt'), 'dirty work\n');
    writeFileSync(join(wt.path, 'new.txt'), 'untracked\n');
    writeFileSync(join(wt.path, '.env'), 'ignored\n');
    const removed = await removeDesktopWorktree({
      workspace: repo, name: wt.name, commitFirst: true,
    });
    expect(removed).toMatchObject({ branch: wt.branch, committed: true });
    expect(removed.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(wt.path)).toBe(false);
    const shown = execFileSync(
      'git', ['show', `${wt.branch}:file.txt`], { cwd: repo, encoding: 'utf8' });
    expect(shown).toBe('dirty work\n');
    const tree = execFileSync(
      'git', ['ls-tree', '--name-only', wt.branch], { cwd: repo, encoding: 'utf8' });
    expect(tree).toContain('new.txt');
    // Gitignored files are not committed; they go with the directory.
    expect(tree).not.toContain('.env');
    // Resuming recreates from the retained branch with the work intact.
    const resumed = await ensureDesktopWorktree({ workspace: repo, sessionId: 's5' });
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(resumed.path, 'file.txt'), 'utf8')).toBe('dirty work\n');
  });

  test('commit-and-remove on a clean worktree makes no empty commit', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 's6' });
    const headBefore = execFileSync(
      'git', ['rev-parse', wt.branch], { cwd: repo, encoding: 'utf8' }).trim();
    const removed = await removeDesktopWorktree({
      workspace: repo, name: wt.name, commitFirst: true,
    });
    expect(removed.committed).toBe(false);
    expect(existsSync(wt.path)).toBe(false);
    const headAfter = execFileSync(
      'git', ['rev-parse', wt.branch], { cwd: repo, encoding: 'utf8' }).trim();
    expect(headAfter).toBe(headBefore);
  });

  test('commit failure aborts removal and keeps the dirty worktree', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 's7' });
    writeFileSync(join(wt.path, 'file.txt'), 'dirty\n');
    // Empty local identity: git commit refuses, deterministically.
    execFileSync('git', ['config', 'user.name', ''], { cwd: repo });
    await expect(removeDesktopWorktree({
      workspace: repo, name: wt.name, commitFirst: true,
    })).rejects.toThrow(/Committing worktree changes failed/);
    expect(existsSync(wt.path)).toBe(true);
    const listed = await listDesktopWorktrees(repo);
    expect(listed[0].dirty).toBe(true);
  });

  test('commit-and-remove refuses a detached dirty worktree', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 's8' });
    execFileSync('git', ['checkout', '-q', '--detach'], { cwd: wt.path });
    writeFileSync(join(wt.path, 'file.txt'), 'dirty\n');
    await expect(removeDesktopWorktree({
      workspace: repo, name: wt.name, commitFirst: true,
    })).rejects.toThrow(/not on a branch/);
    expect(existsSync(wt.path)).toBe(true);
  });

  test('manually deleted directory lists as missing and removal prunes only that entry', async () => {
    const repo = makeRepo();
    const gone = await ensureDesktopWorktree({ workspace: repo, sessionId: 'gone' });
    const kept = await ensureDesktopWorktree({ workspace: repo, sessionId: 'kept' });
    // A prunable worktree outside the managed directory must not be
    // swept up by cleaning the managed one.
    const outside = join(repo, '..', `outside-${gone.name}`);
    dirs.push(outside);
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'outside-branch', outside, 'HEAD'],
      { cwd: repo });
    rmSync(gone.path, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });

    const listed = await listDesktopWorktrees(repo);
    const goneEntry = listed.find(entry => entry.name === gone.name);
    expect(goneEntry).toMatchObject({ missing: true, dirty: false, branch: gone.branch });
    // Session lookup still reports the entry: the session was a
    // worktree session and must not drop into the main checkout.
    expect(await getDesktopSessionWorktree({ workspace: repo, sessionId: 'gone' }))
      .toMatchObject({ name: gone.name, missing: true, dirty: false });

    // Plain removal (no commitFirst) cleans the stale entry; it
    // used to refuse forever as "dirty".
    const removed = await removeDesktopWorktree({ workspace: repo, name: gone.name });
    expect(removed).toMatchObject({ branch: gone.branch, committed: false, pruned: true });
    const after = await listDesktopWorktrees(repo);
    expect(after.map(entry => entry.name)).toEqual([kept.name]);
    expect(existsSync(kept.path)).toBe(true);
    // Branch retained; the outside prunable entry untouched.
    const branches = execFileSync('git', ['branch', '--list', gone.branch],
      { cwd: repo, encoding: 'utf8' });
    expect(branches).toContain(gone.name);
    const porcelain = execFileSync('git', ['worktree', 'list', '--porcelain'],
      { cwd: repo, encoding: 'utf8' });
    expect(porcelain).toContain(outside);
    expect(porcelain).not.toContain(gone.path);
  });

  test('ensure recreates a manually deleted worktree from its retained branch', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');
    writeFileSync(join(repo, '.worktreeinclude'), '.env\n');
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 'recreate' });
    writeFileSync(join(wt.path, 'file.txt'), 'committed work\n');
    execFileSync('git', ['commit', '-qam', 'work'], { cwd: wt.path });
    rmSync(wt.path, { recursive: true, force: true });

    const again = await ensureDesktopWorktree({ workspace: repo, sessionId: 'recreate' });
    expect(again).toMatchObject({ path: wt.path, branch: wt.branch, created: true });
    expect(readFileSync(join(again.path, 'file.txt'), 'utf8')).toBe('committed work\n');
    // Include file that went with the deleted directory is copied back.
    expect(existsSync(join(again.path, '.env'))).toBe(true);
  });

  test('broken worktree directory is dirty, never missing, and refuses removal', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 'broken' });
    rmSync(join(wt.path, '.git'), { force: true });
    writeFileSync(join(wt.path, 'keep.txt'), 'keep\n');

    const listed = await listDesktopWorktrees(repo);
    expect(listed[0]).toMatchObject({ missing: false, dirty: true });
    // Commit-first must not stage/commit into the parent repository.
    await expect(removeDesktopWorktree({
      workspace: repo, name: wt.name, commitFirst: true,
    })).rejects.toThrow(/not a valid worktree/);
    await expect(removeDesktopWorktree({ workspace: repo, name: wt.name }))
      .rejects.toThrow(/not a valid worktree/);
    await expect(ensureDesktopWorktree({ workspace: repo, sessionId: 'broken' }))
      .rejects.toThrow(/not a valid worktree/);
    expect(existsSync(join(wt.path, 'keep.txt'))).toBe(true);
    const parentStaged = execFileSync(
      'git', ['diff', '--cached', '--name-only'], { cwd: repo, encoding: 'utf8' });
    expect(parentStaged).toBe('');
  });

  test('worktreeinclude refuses symlinked parents, nested links and a linked listing', async () => {
    const repo = makeRepo();
    const outside = mkdtempSync(join(tmpdir(), 'ocean-outside-'));
    dirs.push(outside);
    writeFileSync(join(outside, 'secret.txt'), 'outside\n');
    // Parent directory symlink escaping the repository.
    symlinkSync(outside, join(repo, 'linkdir'), 'dir');
    // Directory whose nested symlink points outside.
    mkdirSync(join(repo, 'bundle'));
    writeFileSync(join(repo, 'bundle', 'ok.txt'), 'ok\n');
    symlinkSync(join(outside, 'secret.txt'), join(repo, 'bundle', 'link.txt'));
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');
    writeFileSync(join(repo, '.worktreeinclude'),
      'linkdir/secret.txt\nbundle\n.env\n');
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 'links' });
    expect(existsSync(join(wt.path, 'linkdir'))).toBe(false);
    expect(existsSync(join(wt.path, 'bundle'))).toBe(false);
    expect(existsSync(join(wt.path, '.env'))).toBe(true);

    // Destination-side escape: an earlier copied directory plants a
    // symlink, a later entry would write through it. The bundle is
    // refused above, so plant via a clean directory plus a manually
    // pre-created link in the fresh worktree is impossible; instead
    // verify a symlinked .worktreeinclude copies nothing at all.
    const repo2 = makeRepo();
    writeFileSync(join(repo2, '.env'), 'SECRET=1\n');
    writeFileSync(join(outside, 'include.txt'), '.env\n');
    symlinkSync(join(outside, 'include.txt'), join(repo2, '.worktreeinclude'));
    const wt2 = await ensureDesktopWorktree({ workspace: repo2, sessionId: 'links2' });
    expect(existsSync(join(wt2.path, '.env'))).toBe(false);
  });

  test('git child env is an allowlist: secrets and git redirection stay out', () => {
    const env = gitChildEnv({
      PATH: '/usr/bin', HOME: '/home/test',
      ANTHROPIC_API_KEY: 'sk-secret', GH_TOKEN: 'ghp_secret',
      GIT_DIR: '/elsewhere/.git', GIT_INDEX_FILE: '/elsewhere/index',
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
    });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/test');
    expect(env.SSH_AUTH_SOCK).toBe('/tmp/agent.sock');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_INDEX_FILE).toBeUndefined();
    expect(env.GIT_CONFIG_COUNT).toBeUndefined();
  });

  test('git hooks do not inherit host secrets and GIT_DIR cannot redirect worktrees', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 'env' });
    const hook = join(repo, '.git', 'hooks', 'pre-commit');
    // Dump outside the worktree so the hook itself does not dirty it.
    writeFileSync(hook,
      '#!/bin/sh\nprintf "%s" "$OCEAN_TEST_SECRET" > ../hook-env.txt\n');
    execFileSync('chmod', ['+x', hook]);
    writeFileSync(join(wt.path, 'file.txt'), 'dirty\n');
    process.env.OCEAN_TEST_SECRET = 'must-not-leak';
    process.env.GIT_DIR = join(repo, '..', 'nowhere.git');
    try {
      const removed = await removeDesktopWorktree({
        workspace: repo, name: wt.name, commitFirst: true,
      });
      expect(removed.committed).toBe(true);
    } finally {
      delete process.env.OCEAN_TEST_SECRET;
      delete process.env.GIT_DIR;
    }
    expect(readFileSync(
      join(repo, '.ocean', 'worktrees', 'hook-env.txt'), 'utf8')).toBe('');
  });

  test('session lookup is not truncated by the panel list cap', async () => {
    const repo = makeRepo();
    const target = await ensureDesktopWorktree({ workspace: repo, sessionId: 'late' });
    // 100 further managed entries registered after the target would
    // push it out of a capped list if order flipped; register them
    // first in a fresh repo instead to prove the lookup is direct.
    const repo2 = makeRepo();
    mkdirSync(join(repo2, '.ocean', 'worktrees'), { recursive: true });
    for (let i = 0; i < 100; i++) {
      execFileSync('git', [
        'worktree', 'add', '-q', '--no-checkout',
        join(repo2, '.ocean', 'worktrees', `dummy-${i}`),
        '-b', `dummy-${i}`, 'HEAD',
      ], { cwd: repo2 });
    }
    const late = await ensureDesktopWorktree({ workspace: repo2, sessionId: 'late' });
    expect(late.name).toBe(target.name);
    const listed = await listDesktopWorktrees(repo2);
    expect(listed).toHaveLength(100);
    expect(listed.some(entry => entry.name === late.name)).toBe(false);
    expect(await getDesktopSessionWorktree({ workspace: repo2, sessionId: 'late' }))
      .toMatchObject({ name: late.name, branch: late.branch, missing: false });
  }, 60_000);

  test('commit failure rolls staging back to the pre-attempt index', async () => {
    const repo = makeRepo();
    const wt = await ensureDesktopWorktree({ workspace: repo, sessionId: 'rollback' });
    // User had v1 staged, then edited to v2 unstaged, plus untracked.
    writeFileSync(join(wt.path, 'file.txt'), 'staged v1\n');
    execFileSync('git', ['add', 'file.txt'], { cwd: wt.path });
    writeFileSync(join(wt.path, 'file.txt'), 'unstaged v2\n');
    writeFileSync(join(wt.path, 'new.txt'), 'untracked\n');
    execFileSync('git', ['config', 'user.name', ''], { cwd: repo });

    await expect(removeDesktopWorktree({
      workspace: repo, name: wt.name, commitFirst: true,
    })).rejects.toThrow(/rolled back/);
    expect(existsSync(wt.path)).toBe(true);
    // Index is exactly the pre-attempt staging: file.txt at v1,
    // new.txt not staged by the failed attempt.
    const stagedNames = execFileSync(
      'git', ['diff', '--cached', '--name-only'], { cwd: wt.path, encoding: 'utf8' });
    expect(stagedNames.trim()).toBe('file.txt');
    const stagedContent = execFileSync(
      'git', ['show', ':file.txt'], { cwd: wt.path, encoding: 'utf8' });
    expect(stagedContent).toBe('staged v1\n');
    expect(readFileSync(join(wt.path, 'file.txt'), 'utf8')).toBe('unstaged v2\n');
  });

  test('non-repository workspace fails clearly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocean-nowt-'));
    dirs.push(dir);
    await expect(ensureDesktopWorktree({ workspace: dir, sessionId: 's' }))
      .rejects.toThrow(/git repository/);
  });
  test('permanent project worktree is named, idempotent and listed', async () => {
    const repo = makeRepo();
    const created = await createPermanentDesktopWorktree({
      workspace: repo, name: 'ocean-core',
    });
    expect(created.created).toBe(true);
    expect(created.branch).toBe('ocean/ocean-core');
    expect(existsSync(join(created.path, 'file.txt'))).toBe(true);
    const again = await createPermanentDesktopWorktree({
      workspace: repo, name: 'ocean-core',
    });
    expect(again.created).toBe(false);
    expect(again.path).toBe(created.path);
    const listed = await listDesktopWorktrees(repo);
    expect(listed.map(entry => entry.name)).toContain('ocean-core');
  });

  test('permanent worktree rejects unsafe and session-reserved names', async () => {
    const repo = makeRepo();
    await expect(createPermanentDesktopWorktree({
      workspace: repo, name: '../escape',
    })).rejects.toThrow(/Worktree name/);
    await expect(createPermanentDesktopWorktree({
      workspace: repo, name: 'session-abc',
    })).rejects.toThrow(/Worktree name/);
    const dir = mkdtempSync(join(tmpdir(), 'ocean-not-git-'));
    dirs.push(dir);
    await expect(createPermanentDesktopWorktree({
      workspace: dir, name: 'plain',
    })).rejects.toThrow(/git repository/);
  });
});
