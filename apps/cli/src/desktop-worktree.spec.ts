import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  ensureDesktopWorktree,
  getDesktopSessionWorktree,
  isDesktopWorktreeWorkspace,
  listDesktopWorktrees,
  removeDesktopWorktree,
  resolveBranchPrefix,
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

  test('git detection is real: repo and subdir yes, non-git and empty repo no', async () => {
    const repo = makeRepo();
    expect(await isDesktopWorktreeWorkspace(repo)).toBe(true);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(repo, 'sub'));
    expect(await isDesktopWorktreeWorkspace(join(repo, 'sub'))).toBe(true);
    const plain = mkdtempSync(join(tmpdir(), 'ocean-plain-'));
    dirs.push(plain);
    expect(await isDesktopWorktreeWorkspace(plain)).toBe(false);
    expect(await isDesktopWorktreeWorkspace(join(plain, 'missing'))).toBe(false);
    const empty = mkdtempSync(join(tmpdir(), 'ocean-empty-'));
    dirs.push(empty);
    execFileSync('git', ['init', '-q'], { cwd: empty });
    // No HEAD to branch from: creation would fail, so no switch.
    expect(await isDesktopWorktreeWorkspace(empty)).toBe(false);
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

  test('non-repository workspace fails clearly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocean-nowt-'));
    dirs.push(dir);
    await expect(ensureDesktopWorktree({ workspace: dir, sessionId: 's' }))
      .rejects.toThrow(/git repository/);
  });
});
