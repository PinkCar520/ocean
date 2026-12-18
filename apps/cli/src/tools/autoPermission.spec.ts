import { expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { toAgentToolSet } from './index.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';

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
});
