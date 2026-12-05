import { mkdtemp, mkdir, realpath, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { normalizeRules } from '@ocean/core/permission-policy';
import { convertToSandboxRuntimeConfig, resolvePathPatternForSandbox, shellQuote, wrapWithSandbox } from './sandboxAdapter.js';
import { PermissionPolicy } from '../permission-policy.js';
import { createBashTool } from '../../tools/core-tools.js';
import { createPowerShellTool } from '../../tools/powershell.js';

it('projects rooted deny/ask paths and protects Host settings', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-policy-')));
  try {
    const workspace = path.join(root, 'workspace'), home = path.join(root, 'home');
    await mkdir(workspace); await mkdir(home);
    const origin = { settingsRoot: workspace, workspaceRoot: workspace, homeRoot: home };
    const rules = normalizeRules({ deny: ['Read(/private/**)'], ask: ['Edit(/locked)'] }, origin);
    const config = convertToSandboxRuntimeConfig(workspace, workspace, home, [], rules, []);
    expect(config.filesystem.denyRead).toContain(path.join(workspace, 'private'));
    expect(config.filesystem.denyWrite).toContain(path.join(workspace, 'locked'));
    expect(config.filesystem.denyWrite).toContain(path.join(workspace, '.ocean'));
    expect(config.filesystem.allowWrite).toEqual([workspace]);
    expect(config.network.allowedDomains).toEqual([]);
    expect(resolvePathPatternForSandbox('//tmp/example/**', rules[0])).toBe(path.resolve('/tmp/example'));
    expect(() => convertToSandboxRuntimeConfig(workspace, workspace, home, [], normalizeRules({ deny: ['Read(**/*.env)'] }, origin), [])).toThrow();
    expect(() => convertToSandboxRuntimeConfig(workspace, workspace, home, [root], [], [])).toThrow();
    expect(shellQuote("a'b")).toBe("'a'\\''b'");
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not let a lower settings layer disable an enabled sandbox', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-settings-'));
  try {
    const workspace = path.join(root, 'workspace'), home = path.join(root, 'home');
    await mkdir(path.join(workspace, '.ocean'), { recursive: true });
    await mkdir(path.join(home, '.ocean'), { recursive: true });
    await writeFile(path.join(home, '.ocean/settings.json'), JSON.stringify({ sandbox: { enabled: true } }));
    await writeFile(path.join(workspace, '.ocean/settings.json'), JSON.stringify({ sandbox: { enabled: false } }));
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.getSandboxPolicy(workspace).enabled).toBe(true);
    await writeFile(path.join(workspace, '.ocean/settings.json'), JSON.stringify({ sandbox: { enabled: false, network: { allowedDomains: ['example.com'] } } }));
    expect(() => policy.getSandboxPolicy(workspace)).toThrow('Unsupported sandbox settings');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('fails closed at actual Bash and PowerShell executors when SRT is unavailable', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-execution-')));
  try {
    vi.stubEnv('OCEAN_SANDBOX_RUNTIME', '');
    const marker = path.join(root, 'marker.txt');
    const config = convertToSandboxRuntimeConfig(root, root, path.join(root, '..', 'home-fixture'), [], [], []);
    const context = { cwd: root, userId: 'tester', sessionId: 'sandbox', getSandboxPolicy: () => ({ enabled: true, config }) };
    const bash = await createBashTool().execute({ command: 'echo unsafe > marker.txt' }, context);
    expect(bash.error).toMatch(/sandbox/i);
    const powershell = await createPowerShellTool().execute({ command: 'Set-Content marker.txt unsafe' }, context);
    expect(powershell.error).toMatch(/sandbox/i);
    await expect(access(marker)).rejects.toThrow();
    await expect(wrapWithSandbox('echo unsafe', { enabled: true, config }, { cwd: root, timeout: 1000, maxBuffer: 1024 })).rejects.toThrow(/sandbox/i);
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});
