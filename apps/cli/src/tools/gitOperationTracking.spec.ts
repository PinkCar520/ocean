import { it, expect } from 'vitest';
import { detectGitOperation, classifyGitOperation } from '@ocean/local-tools/tools/gitOperationTracking.js';

it('detects reference Git and PR receipts without exposing arbitrary output fields', () => {
  expect(detectGitOperation('git commit -m "fix issue"', '[main abc1234] fix issue', 'bash')).toEqual({ operation: 'commit', commitSha: 'abc1234', evidence: 'command_output' });
  expect(detectGitOperation('git -C repo commit --amend -m fix', '[main abc1234] fix', 'powershell')).toMatchObject({ operation: 'amend' });
  expect(detectGitOperation('git push origin main', 'To example\n   abc1234..def5678  main -> main', 'bash')).toMatchObject({ operation: 'push' });
  expect(detectGitOperation('gh pr comment 42 --body note', 'https://github.com/a/b/pull/42#issuecomment-1', 'bash')).toEqual({ operation: 'pr_comment', prNumber: 42, evidence: 'command_output' });
  expect(detectGitOperation('git pull --ff-only', 'Already up to date.', 'bash')).toMatchObject({ operation: 'pull' });
});

it('does not infer Git delivery from unrelated output, compound commands or missing receipts', () => {
  const output = '[main abc1234] fake';
  for (const command of ['echo git commit', 'git log', 'git commit -m fix | tail', 'git commit -m fix && echo done', 'git commit -m fix; true']) {
    expect(detectGitOperation(command, output, 'bash')).toBeUndefined();
  }
  expect(classifyGitOperation('git push --dry-run origin main', 'bash')).toBeUndefined();
  expect(detectGitOperation('git commit -m fix', 'nothing to commit', 'bash')).toBeUndefined();
  expect(detectGitOperation('gh pr create', 'unknown', 'bash')).toBeUndefined();
  expect(detectGitOperation('git commit -m fix; exit 0', output, 'powershell')).toBeUndefined();
});
