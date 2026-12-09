import { expect, it } from 'vitest';
import { inspectBashCommand, hardenedBashCommand, bashPermissionSuggestions } from './bash-approval.js';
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


it('honors scoped rules per literal segment, not a prefix of a compound command', async () => {
  const decide = (command: string) => command.startsWith('pnpm test') ? { action:'allow',source:'rule' } :
    command === 'git push' ? {action:'deny',source:'deny-rule'} : {action:'ask',source:'default'};
  const policy = { evaluate: () => 'allow', evaluateDecision: (_:string,input:{command:string}) => decide(input.command) } as unknown as PermissionPolicy;
  const authorization = createCliToolAuthorization(policy,undefined,{bash:{requiresApproval:true}});
  const evaluate = (command:string) => authorization.evaluate({runId:'r',invocationId:'i',toolName:'bash',input:{command}});
  expect(await evaluate('pnpm test --filter cli')).toBe('allow');
  expect(await evaluate('pnpm test && git diff --stat')).toBe('allow');
  expect(await evaluate('pnpm test && git push')).toBe('deny');
  expect(await evaluate('pnpm test && npm install')).toBe('ask');
  expect(await evaluate('pnpm test $(other)')).toBe('ask');
  expect(await evaluate('git diff --output=out')).toBe('ask');
  expect(await evaluate('git branch newbranch')).toBe('ask');
  expect(await evaluate('ls -la && cat README.md')).toBe('allow');
  expect(inspectBashCommand({command:"rg 'a|b' README.md"}).segments).toEqual(["rg 'a|b' README.md"]);
  expect(hardenedBashCommand({command:"echo 'git status' | head -1"})).toBe("echo 'git status' | head -1");
  expect(hardenedBashCommand({command:"git diff --stat"})).toContain("diff --no-ext-diff --no-textconv --stat");
});


it('suggests narrow project-local rules only for unresolved literal commands', () => {
  const policy = { evaluateDecision: () => ({action:'ask',source:'default'}) } as unknown as PermissionPolicy;
  expect(bashPermissionSuggestions({command:'pnpm test --filter cli && git diff --stat'},policy))
    .toEqual([{type:'addRules',behavior:'allow',destination:'localSettings',rules:[{toolName:'Bash',ruleContent:'pnpm test:*'}]}]);
  expect(bashPermissionSuggestions({command:'pnpm run check --fast'},policy)[0]).toMatchObject({rules:[{ruleContent:'pnpm run check:*'}]});
  for (const command of ['bash -c echo','git push','pnpm test > result','pnpm test $(other)','cd sub && pnpm test'])
    expect(bashPermissionSuggestions({command},policy)).toEqual([]);
});
