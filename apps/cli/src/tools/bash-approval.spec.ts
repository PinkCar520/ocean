import { expect, it } from 'vitest';
import { inspectBashCommand } from './bash-approval.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';
import type { PermissionPolicy } from '../utils/permission-policy.js';

it('automatically approves only simple read-only Bash commands and applies per-segment denies', async () => {
  const policy = {
    evaluate: () => 'ask',
    evaluateDecision: (_name: string, input: { command: string }) =>
      input.command === 'git push' ? { action: 'deny', source: 'rule' } : { action: 'ask', source: 'default' },
  } as unknown as PermissionPolicy;
  const authorization = createCliToolAuthorization(policy, undefined, { bash: { requiresApproval: true } });
  const evaluate = (command: string, cwd?: string) =>
    authorization.evaluate({ runId: 'run', invocationId: 'call', toolName: 'bash', input: { command, cwd } });
  expect(await evaluate('git remote -v && echo "---" && git log --oneline -5 | head -3')).toBe('allow');
  expect(await evaluate('git status && git pull --ff-only')).toBe('ask');
  expect(await evaluate('git status && git push')).toBe('deny');
  expect(await evaluate('git status', '../another')).toBe('ask');
  expect(inspectBashCommand({ command: 'git status > result.txt' }).reason).toBeDefined();
});

it('honors an exact Bash session grant while retaining forced approval', async () => {
  const policy = { evaluate: () => 'allow', evaluateDecision: () => ({ action: 'allow', source: 'session' }) } as unknown as PermissionPolicy;
  const context = { runId: 'run', invocationId: 'call', toolName: 'bash', input: { command: 'git pull --ff-only' } };
  const authorization = createCliToolAuthorization(policy, undefined, { bash: { requiresApproval: true } });
  expect(await authorization.evaluate(context)).toBe('allow');
  expect(await authorization.evaluate({ ...context, input: { command: 'git status > result.txt' } })).toBe('ask');
  expect(await createCliToolAuthorization(policy, undefined, {
    bash: { requiresApproval: true, additionalPermission: async () => 'ask' },
  }).evaluate(context)).toBe('ask');
});
