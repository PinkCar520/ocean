import { describe, expect, it } from 'vitest';
import {
  gitChangesSnapshotSchema, gitRevertCommands, parseGitStatusV2,
} from './git-changes.js';

describe('git changes contract', () => {
  it('parses porcelain v2 staged/unstaged/rename/untracked/conflict', () => {
    const output = [
      '1 M. N... 100644 100644 100644 abc abc staged.ts',
      '1 .M N... 100644 100644 100644 abc abc unstaged.ts',
      '2 R. N... 100644 100644 100644 abc abc R100 new.ts',
      'old.ts',
      '? fresh.md',
      'u UU N... 100644 100644 100644 100644 a b c conflict.ts',
      '',
    ].join('\0');
    const entries = parseGitStatusV2(output);
    expect(entries.map((e) => [e.path, e.x, e.y])).toEqual([
      ['staged.ts', 'M', '.'],
      ['unstaged.ts', '.', 'M'],
      ['new.ts', 'R', '.'],
      ['fresh.md', '?', '?'],
      ['conflict.ts', 'U', 'U'],
    ]);
    expect(entries[2].previousPath).toBe('old.ts');
    expect(entries[4].conflicted).toBe(true);
  });

  it('revert commands are group-scoped; untracked/branch have none', () => {
    expect(gitRevertCommands('unstaged', 'a.ts'))
      .toEqual([['restore', '--worktree', '--', 'a.ts']]);
    expect(gitRevertCommands('staged', 'new.ts', 'old.ts'))
      .toEqual([['restore', '--staged', '--worktree', '--',
        'new.ts', 'old.ts']]);
    expect(gitRevertCommands('untracked', 'a.ts')).toEqual([]);
    expect(gitRevertCommands('branch', 'a.ts')).toEqual([]);
    expect(gitRevertCommands('conflicted', 'a.ts')).toEqual([]);
  });

  it('snapshot schema accepts shared-checkout reason', () => {
    expect(gitChangesSnapshotSchema.parse({
      git: true, reason: 'shared-checkout', branch: 'feature',
      defaultBranch: 'main', scope: 'working-tree', files: [],
      totalFiles: 0, truncated: false, fetchedAt: 1,
    }).reason).toBe('shared-checkout');
  });
});
