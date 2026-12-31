import { expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { toAgentToolSet } from './index.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';

// Tool-set construction is the expensive part of these cases and does
// not depend on the classifier/approver under test; build it once per
// cwd+mode so the cases stay well inside the test timeout under
// parallel CI load.
const toolSets = new Map<string, ReturnType<typeof toAgentToolSet>>();
const toolSetFor = (cwd: string, mode: 'manual' | 'auto' | 'bypass', sessionId: string) => {
  const key = `${cwd}:${mode}:${sessionId}`;
  let tools = toolSets.get(key);
  if (!tools) {
    tools = toAgentToolSet({
      cwd, sessionId, userId: 'test',
      permissionMode: mode,
    });
    toolSets.set(key, tools);
  }
  return tools;
};

it('Auto requires native path proof and preserves explicit rules and planning', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ocean-auto-'));
  try {
    const cwd = join(home, 'project');
    await mkdir(join(cwd, '.ocean'), { recursive: true });
    await writeFile(join(cwd, '.ocean/settings.json'), JSON.stringify({ ask: ['Edit(review.ts)'], deny: ['Edit(block.ts)'] }));
    for (const path of ['main.ts', 'review.ts', 'block.ts', 'multi.ts']) await writeFile(join(cwd, path), 'a');
    await symlink(join(cwd, 'main.ts'), join(cwd, 'alias.ts'));
    await link(join(cwd, 'multi.ts'), join(cwd, 'second.ts'));
    const policy = new PermissionPolicy(cwd, home, { mode: 'auto', sessionId: 'auto' });
    const tools = await toAgentToolSet({ cwd, sessionId: 'auto', userId: 'test', permissionMode: 'auto' });
    const auth = createCliToolAuthorization(policy, undefined, tools);
    const authorize = (path: string) => auth.evaluate({
      runId: 'r', invocationId: 'i', toolName: 'file_edit', input: { path, old_string: 'a', new_string: 'b' },
    });
    expect(await authorize('main.ts')).toBe('allow');
    expect(await authorize('review.ts')).toBe('ask');
    expect(await authorize('block.ts')).toBe('deny');
    expect(policy.evaluateDecision('file_write', { path: 'new.ts' }).ruleId).toBe('mode:auto:workspace-edit');
    for (const path of ['../outside', '.ocean/settings.json', '.env', 'alias.ts', 'multi.ts', 'not-here/a']) {
      expect(policy.evaluate('file_write', { path })).not.toBe('allow');
    }
    expect(policy.evaluate('bash', { command: 'git push' })).toBe('ask');
    expect(policy.evaluate('mcp__repo__write', { path: 'main.ts' }, 'repo')).toBe('ask');
    policy.applyPlanModeTransition('enter', {sessionId: 'auto', policyVersion: policy.getPolicyVersion()});
    expect(await authorize('main.ts')).toBe('deny');
    expect(policy.getSelectedMode()).toBe('auto');
  } finally { await rm(home, { recursive: true, force: true }); }
}, 60_000);

it('launch configuration follows ordinary file/shell tiers; protected paths deny at evaluate', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ocean-launch-'));
  try {
    const cwd = join(home, 'project');
    await mkdir(cwd, { recursive: true });
    const run = async (
      mode: 'manual' | 'auto' | 'bypass',
      classify?: (input: unknown, prompt: { stage: string }) => Promise<unknown>,
      approve?: (context: any) => Promise<boolean>,
    ) => {
      const policy = new PermissionPolicy(cwd, home, {
        mode, sessionId: `launch-${mode}`,
      });
      const tools = await toolSetFor(cwd, mode, `launch-${mode}`);
      return createCliToolAuthorization(
        policy, approve as never, tools, undefined,
        classify ? { classify: classify as never } : undefined);
    };
    const fileWrite = (path: string) => ({
      runId: 'r', invocationId: `i-${path}`, toolName: 'file_write',
      input: { path, content: '{}' },
    });
    const bash = (command: string) => ({
      runId: 'r', invocationId: `b-${command}`, toolName: 'bash',
      input: { command },
    });
    // Auto: the classifier decides the exempt launch file, exactly
    // like an ordinary default ask, for file tools and shell alike.
    const allowAll = async () => 'ALLOW';
    expect(await (await run('auto', allowAll))
      .evaluate(fileWrite('.ocean/launch.json'))).toBe('allow');
    expect(await (await run('auto', allowAll))
      .evaluate(bash('echo x > .ocean/launch.json'))).toBe('allow');
    const blockAll = async (_input: unknown, prompt: { stage: string }) =>
      prompt.stage === 'filter'
        ? 'BLOCK' : { verdict: 'block', reason: 'no' };
    expect(await (await run('auto', blockAll))
      .evaluate(fileWrite('.ocean/launch.json'))).toBe('deny');
    // Manual cards it; bypass passes it. Neither consults a classifier.
    let classified = 0;
    const counting = async () => { classified++; return 'ALLOW'; };
    expect(await (await run('manual', counting))
      .evaluate(fileWrite('.ocean/launch.json'))).toBe('ask');
    expect(await (await run('bypass', counting))
      .evaluate(fileWrite('.ocean/launch.json'))).toBe('allow');
    expect(await (await run('bypass', counting))
      .evaluate(bash('echo x > .ocean/launch.json'))).toBe('allow');
    expect(await (await run('manual', counting))
      .evaluate(bash('echo x > .ocean/launch.json'))).toBe('ask');
    expect(classified).toBe(0);
    // Creating the launch parent, tee, the copy directory form and
    // PowerShell Set-Content follow the same three tiers: Manual
    // cards, Auto sends to the classifier, bypass passes.
    const powershell = (command: string) => ({
      runId: 'r', invocationId: `p-${command}`, toolName: 'powershell',
      input: { command },
    });
    const launchForms: [string, ReturnType<typeof bash>][] = [
      ['mkdir parent', bash('mkdir -p .ocean')],
      ['mkdir plus redirect',
        bash('mkdir -p .ocean && echo x > .ocean/launch.json')],
      ['tee', bash('echo x | tee .ocean/launch.json')],
      ['mkdir plus tee',
        bash('mkdir -p .ocean && tee .ocean/launch.json < x')],
      ['copy directory form', bash('cp launch.json .ocean')],
      ['copy -t form', bash('cp launch.json -t .ocean')],
      ['powershell set-content',
        powershell("Set-Content .ocean\\launch.json 'x'")],
      ['powershell parent plus set-content', powershell(
        "New-Item -ItemType Directory -Force .ocean; "
        + "Set-Content .ocean\\launch.json 'x'")],
    ];
    for (const [label, context] of launchForms) {
      let formClassified = 0;
      const countingForm = async () => { formClassified++; return 'ALLOW'; };
      expect(await (await run('manual', countingForm))
        .evaluate(context), label).toBe('ask');
      expect(await (await run('bypass', countingForm))
        .evaluate(context), label).toBe('allow');
      expect(formClassified, label).toBe(0);
      expect(await (await run('auto', countingForm))
        .evaluate(context), label).toBe('allow');
      expect(formClassified, label).toBe(1);
    }
    // Explicit deny/ask rules are never overturned by the launch
    // tiers, in PowerShell or shell form.
    const ruled = join(home, 'ruled');
    await mkdir(join(ruled, '.ocean'), { recursive: true });
    await writeFile(join(ruled, '.ocean/settings.json'), JSON.stringify({
      deny: ['PowerShell(Set-Content:*)'],
      ask: ['Bash(tee:*)'],
    }));
    const runRuled = async (mode: 'auto' | 'bypass') => {
      const policy = new PermissionPolicy(ruled, home, {
        mode, sessionId: `ruled-${mode}`,
      });
      const tools = await toolSetFor(ruled, mode, `ruled-${mode}`);
      return createCliToolAuthorization(
        policy, undefined, tools, undefined,
        { classify: allowAll as never });
    };
    for (const mode of ['auto', 'bypass'] as const) {
      const auth = await runRuled(mode);
      expect(await auth.evaluate(
        powershell("Set-Content .ocean\\launch.json 'x'")), mode)
        .toBe('deny');
      expect(await auth.evaluate(
        bash('echo x | tee .ocean/launch.json')), mode).toBe('ask');
    }
    // Protected paths deny at evaluate in every tier: no card.
    for (const mode of ['manual', 'auto', 'bypass'] as const) {
      const auth = await run(mode, allowAll);
      expect(await auth.evaluate(fileWrite('.ocean/settings.json')),
        mode).toBe('deny');
      expect(await auth.evaluate(fileWrite('sub/.ocean/launch.json')),
        mode).toBe('deny');
      expect(await auth.evaluate(bash('echo x > .ocean/settings.json')),
        mode).toBe('deny');
      expect(await auth.evaluate(
        bash("bash -c 'echo x > .ocean/settings.json'")), mode).toBe('deny');
    }
    // A classifier failure reaches the approval surface with its state.
    let seenNotice: unknown;
    const failing = await run('auto', async () => {
      throw new Error('provider down');
    }, async (context: any) => {
      seenNotice = context.classifierNotice;
      return true;
    });
    const context = fileWrite('.ocean/launch.json');
    expect(await failing.evaluate(context)).toBe('ask');
    await failing.approve?.(context as never);
    expect(seenNotice).toBe('unavailable');
  } finally { await rm(home, { recursive: true, force: true }); }
}, 60_000);
