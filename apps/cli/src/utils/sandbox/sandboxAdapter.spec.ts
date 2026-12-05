import { mkdtemp, mkdir, realpath, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { normalizeRules } from '@ocean/core/permission-policy';
import { convertToSandboxRuntimeConfig, resolvePathPatternForSandbox, shellQuote, wrapWithSandbox } from './sandboxAdapter.js';
import { PermissionPolicy } from '../permission-policy.js';
import { createSandboxManager, type BaseSandboxManagerPort } from './sandboxManager.js';
import { resolveSandboxFilesystemPath } from './sandboxConfig.js';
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

it('does not turn the shell cwd into an unapproved writable root', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-cwd-')));
  try {
    const workspace = path.join(root, 'workspace'), home = path.join(root, 'home');
    const nested = path.join(workspace, 'nested'), external = path.join(root, 'external');
    const sibling = path.join(root, 'external-other');
    await mkdir(nested, { recursive: true });
    await mkdir(home);
    await mkdir(external);
    await mkdir(sibling);
    await mkdir(path.join(home, '.ocean'));
    await writeFile(path.join(home, '.ocean', 'settings.json'), JSON.stringify({ sandbox: { enabled: true } }));
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.getSandboxPolicy(nested).config?.filesystem.allowWrite).toContain(nested);
    expect(() => policy.getSandboxPolicy(external)).toThrow('approved working root');
    const approved = new PermissionPolicy(workspace, home, { additionalDirectories: [external] });
    expect(approved.getSandboxPolicy(external).config?.filesystem.allowWrite).toContain(external);
    expect(() => approved.getSandboxPolicy(sibling)).toThrow('approved working root');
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
    await writeFile(path.join(workspace, '.ocean/settings.json'), JSON.stringify({ sandbox: { enabled: false, network: { allowAllUnixSockets: true } } }));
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


it('projects reference network rules and managed-only restrictions without trusting project allowlists', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-network-')));
  try {
    const workspace = path.join(root, 'workspace'), home = path.join(root, 'home');
    await mkdir(path.join(workspace, '.ocean'), { recursive: true });
    await mkdir(path.join(home, '.ocean'), { recursive: true });
    await writeFile(path.join(home, '.ocean/settings.json'), JSON.stringify({
      sandbox: { enabled: true, network: { allowedDomains: ['api.example.com', '*.npmjs.org'] } },
      allow: ['WebFetch(domain:docs.example.com)'],
    }));
    await writeFile(path.join(workspace, '.ocean/settings.json'), JSON.stringify({
      sandbox: { network: { allowedDomains: ['untrusted.example.com'], deniedDomains: ['bad.example.com'] },
        filesystem: { denyRead: ['private'], denyWrite: ['~/locked'], allowWrite: ['build'] } },
      allow: ['WebFetch(domain:project.example.com)'], deny: ['WebFetch(domain:blocked.example.com)'],
    }));
    const policy = new PermissionPolicy(workspace, home);
    let config = policy.getSandboxPolicy(workspace).config!;
    expect(config.network.allowedDomains).toEqual(['*.npmjs.org', 'api.example.com', 'docs.example.com']);
    expect(config.network.deniedDomains).toEqual(['bad.example.com', 'blocked.example.com']);
    expect(config.filesystem.denyRead).toContain(path.join(workspace, 'private'));
    expect(config.filesystem.denyWrite).toContain(path.join(home, 'locked'));
    expect(config.filesystem.allowWrite).toEqual([workspace]);
    const managed = path.join(root, 'managed.json');
    vi.stubEnv('OCEAN_MANAGED_SETTINGS_PATH', managed);
    await writeFile(managed, JSON.stringify({
      sandbox: { enabled: true, network: { allowManagedDomainsOnly: true, allowedDomains: ['managed.example.com'] } },
      allow: ['WebFetch(domain:managed-docs.example.com)'],
    }));
    config = policy.getSandboxPolicy(workspace).config!;
    expect(config.network.allowedDomains).toEqual(['managed-docs.example.com', 'managed.example.com']);
    expect(config.network.deniedDomains).toContain('blocked.example.com');
    await writeFile(path.join(workspace, '.ocean/settings.json'), JSON.stringify({
      sandbox: { filesystem: { allowWrite: [home] } },
    }));
    expect(() => policy.getSandboxPolicy(workspace)).toThrow('approved working root');
    await writeFile(path.join(workspace, '.ocean/settings.json'), JSON.stringify({
      sandbox: { filesystem: { allowRead: ['private'] } },
    }));
    expect(() => policy.getSandboxPolicy(workspace)).toThrow('allowRead exceptions');
    await writeFile(path.join(workspace, '.ocean/settings.json'), JSON.stringify({
      sandbox: { network: { allowedDomains: ['https://example.com/path'] } },
    }));
    expect(() => policy.getSandboxPolicy(workspace)).toThrow('domain pattern');
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});

it('distinguishes ordinary filesystem paths from reference permission rule paths', () => {
  const workspace = path.resolve('workspace'), home = path.resolve('home');
  const absolute = path.resolve('absolute', 'file');
  expect(resolveSandboxFilesystemPath(absolute, workspace, home)).toBe(absolute);
  expect(resolveSandboxFilesystemPath('~/private/**', workspace, home)).toBe(path.join(home, 'private'));
  expect(resolveSandboxFilesystemPath('./private', workspace, home)).toBe(path.join(workspace, 'private'));
  expect(() => resolveSandboxFilesystemPath('../outside', workspace, home)).toThrow();
});


it('ports initialization memoization and runtime lifecycle without unsandboxed fallback', async () => {
  const config = convertToSandboxRuntimeConfig('/workspace', '/workspace', '/home/test', [], [], []);
  const runtime: BaseSandboxManagerPort = {
    initialize: vi.fn().mockResolvedValue(undefined),
    isSupportedPlatform: vi.fn().mockReturnValue(true),
    checkDependencies: vi.fn().mockReturnValue({ errors: [], warnings: [] }),
    isSandboxingEnabled: vi.fn().mockReturnValue(true),
    updateConfig: vi.fn(),
    wrapWithSandbox: vi.fn().mockResolvedValue('sandboxed command'),
    cleanupAfterCommand: vi.fn(),
    getSandboxViolationStore: vi.fn().mockReturnValue({}),
    annotateStderrWithSandboxFailures: vi.fn().mockReturnValue('annotated'),
    reset: vi.fn().mockResolvedValue(undefined),
  };
  const manager = createSandboxManager(runtime, config);
  await expect(manager.wrapWithSandbox('command')).rejects.toThrow('initialize');
  await Promise.all([manager.initialize(), manager.initialize()]);
  expect(runtime.initialize).toHaveBeenCalledTimes(1);
  const ask = vi.mocked(runtime.initialize).mock.calls[0][1];
  expect(await ask?.({ host: 'unlisted.example.com' })).toBe(false);
  expect(await manager.wrapWithSandbox('command')).toBe('sandboxed command');
  expect(runtime.wrapWithSandbox).toHaveBeenCalledWith('command', undefined, undefined, undefined);
  await expect(manager.wrapWithSandbox('command', undefined, { filesystem: config.filesystem })).rejects.toThrow('overrides');
  vi.mocked(runtime.wrapWithSandbox).mockResolvedValueOnce('command');
  await expect(manager.wrapWithSandbox('command')).rejects.toThrow('did not wrap');
  manager.refreshConfig();
  expect(runtime.updateConfig).toHaveBeenCalledWith(config);
  expect(manager.annotateStderrWithSandboxFailures('command', 'error')).toBe('annotated');
  manager.cleanupAfterCommand();
  await manager.reset();
  expect(runtime.cleanupAfterCommand).toHaveBeenCalledTimes(1);
  expect(runtime.reset).toHaveBeenCalledTimes(1);
  await expect(manager.wrapWithSandbox('command')).rejects.toThrow('initialize');
  vi.mocked(runtime.checkDependencies).mockReturnValueOnce({ errors: ['missing dependency'], warnings: [] });
  await expect(manager.initialize()).rejects.toThrow('missing dependency');
  await manager.initialize();
  expect(runtime.initialize).toHaveBeenCalledTimes(2);
});

import { getSandboxPlatform, getSandboxUnavailableReason, shouldUseSandbox } from './shouldUseSandbox.js';
import { getEnabledSandboxPlatforms } from './sandboxConfig.js';

it('ports platform recognition and never falls back when sandbox is enabled', () => {
  expect(getSandboxPlatform('darwin')).toEqual({ platform: 'macos' });
  expect(getSandboxPlatform('win32')).toEqual({ platform: 'windows' });
  expect(getSandboxPlatform('linux', () => 'Linux Microsoft WSL2')).toEqual({ platform: 'wsl', wslVersion: 2 });
  expect(getSandboxPlatform('linux', () => '4.4 Microsoft')).toEqual({ platform: 'wsl', wslVersion: 1 });
  expect(getSandboxPlatform('linux', () => 'Linux')).toEqual({ platform: 'linux' });
  expect(getSandboxUnavailableReason({ platform: 'wsl', wslVersion: 1 })).toContain('WSL1');
  const policy = { enabled: true, config: {} };
  expect(shouldUseSandbox({ command: 'pwd' }, policy, { platform: 'linux' })).toBe(true);
  expect(() => shouldUseSandbox({ command: 'pwd' }, policy, { platform: 'windows' })).toThrow('unavailable');
  expect(() => shouldUseSandbox({ command: 'pwd' }, { ...policy, enabledPlatforms: [] }, { platform: 'linux' })).toThrow('enabledPlatforms');
  expect(() => shouldUseSandbox({}, policy, { platform: 'linux' })).toThrow('command');
  expect(() => shouldUseSandbox({ command: 'pwd' }, { enabled: true }, { platform: 'linux' })).toThrow('policy');
  expect(shouldUseSandbox({ command: 'pwd' }, { enabled: false }, { platform: 'windows' })).toBe(false);
});

it('intersects platform settings across managed and workspace sources', () => {
  const managed = { settings: { sandbox: { enabledPlatforms: ['macos'] } }, sourceRoot: '/workspace', source: 'managed' as const };
  const project = { settings: { sandbox: { enabledPlatforms: ['macos', 'linux'] } }, sourceRoot: '/workspace', source: 'project' as const };
  expect(getEnabledSandboxPlatforms([managed, project])).toEqual(['macos']);
  expect(getEnabledSandboxPlatforms([project, managed])).toEqual(['macos']);
  expect(getEnabledSandboxPlatforms([{ ...project, settings: { sandbox: { enabledPlatforms: [] } } }])).toEqual([]);
  expect(() => getEnabledSandboxPlatforms([{ ...project, settings: { sandbox: { enabledPlatforms: ['bad'] } } }])).toThrow('Invalid');
});

it('refuses real shell execution when enabled platform policy excludes the host', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-platform-')));
  try {
    const config = convertToSandboxRuntimeConfig(root, root, path.join(root, '..', 'home-fixture'), [], [], []);
    const marker = path.join(root, 'marker.txt');
    const context = { cwd: root, userId: 'tester', sessionId: 'sandbox-platform',
      getSandboxPolicy: () => ({ enabled: true, config, enabledPlatforms: [] }) };
    expect((await createBashTool().execute({ command: 'echo unsafe > marker.txt' }, context)).error).toMatch(/sandbox/i);
    expect((await createPowerShellTool().execute({ command: 'Set-Content marker.txt unsafe' }, context)).error).toMatch(/sandbox/i);
    await expect(access(marker)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

import { detectWorktreeMainRepoPath } from './worktreeSandbox.js';
import { execFileSync } from 'node:child_process';

it('identifies a real Git linked worktree and protects its common metadata without granting the main repo', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-linked-worktree-')));
  try {
    const main = path.join(root, 'main'), checkout = path.join(root, 'checkout'), home = path.join(root, 'home');
    await mkdir(main); await mkdir(path.join(home, '.ocean'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', main, ...args], { stdio: 'pipe' });
    git('init'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'init');
    git('worktree', 'add', '-b', 'test-linked', checkout);
    const nested = path.join(checkout, 'nested'); await mkdir(nested);
    const binding = detectWorktreeMainRepoPath(nested)!;
    expect(binding).toMatchObject({ worktreeRoot: checkout, mainRepoRoot: main, commonDir: path.join(main, '.git') });
    expect(detectWorktreeMainRepoPath(main)).toBeNull();
    await writeFile(path.join(home, '.ocean', 'settings.json'), JSON.stringify({ sandbox: { enabled: true } }));
    const config = new PermissionPolicy(checkout, home).getSandboxPolicy(nested).config!;
    expect(config.filesystem.allowWrite).not.toContain(main);
    expect(config.filesystem.denyWrite).toEqual(expect.arrayContaining([binding.gitDir, binding.commonDir, path.join(checkout, '.git')]));
    const separatelyApproved = new PermissionPolicy(checkout, home, { additionalDirectories: [main] }).getSandboxPolicy(nested).config!;
    expect(separatelyApproved.filesystem.allowWrite).toContain(main);
    expect(separatelyApproved.filesystem.denyWrite).toContain(binding.commonDir);
    // A different checkout cannot borrow this worktree's administrative binding.
    const forged = path.join(root, 'forged'); await mkdir(forged);
    await writeFile(path.join(forged, '.git'), 'gitdir: ' + binding.gitDir + '\n');
    expect(() => detectWorktreeMainRepoPath(forged)).toThrow('binding');
    expect(() => new PermissionPolicy(forged, home).getSandboxPolicy(forged)).toThrow('binding');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects changed sandbox policy before starting an otherwise unsandboxed shell', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-drift-')));
  try {
    let calls = 0;
    const context = { cwd: root, userId: 'tester', sessionId: 'drift',
      getSandboxPolicy: () => ({ enabled: ++calls > 1 }) };
    const result = await createBashTool().execute({ command: 'echo unsafe > marker.txt' }, context);
    expect(result.error).toMatch(/sandbox policy changed/i);
    await expect(access(path.join(root, 'marker.txt'))).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

import { containsExcludedCommand } from './excludedCommands.js';

it('matches reference exact, prefix, wildcard, compound and wrapper exclusion candidates', () => {
  expect(containsExcludedCommand('docker ps', ['docker:*'])).toBe(true);
  expect(containsExcludedCommand('docker ps', ['docker'])).toBe(false);
  expect(containsExcludedCommand('docker ps', ['docker *'])).toBe(true);
  expect(containsExcludedCommand('echo ok && docker ps', ['docker:*'])).toBe(true);
  expect(containsExcludedCommand('timeout 30 FOO=bar docker ps', ['docker:*'])).toBe(true);
  expect(containsExcludedCommand('PATH=/tmp docker ps', ['docker:*'])).toBe(false);
  expect(containsExcludedCommand('echo "ok && docker ps"', ['docker:*'])).toBe(false);
});

it('reads exclusion settings and refuses the exception without running outside the sandbox', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-exclusion-')));
  try {
    const workspace = path.join(root, 'project'), home = path.join(root, 'home');
    await mkdir(workspace); await mkdir(path.join(home, '.ocean'), { recursive: true });
    await writeFile(path.join(home, '.ocean', 'settings.json'), JSON.stringify({ sandbox: { enabled: true, excludedCommands: ['echo:*'] } }));
    const policy = new PermissionPolicy(workspace, home);
    const sandbox = policy.getSandboxPolicy(workspace);
    expect(sandbox.excludedCommands).toEqual(['echo:*']);
    expect(() => shouldUseSandbox({ command: 'echo ok' }, sandbox, { platform: 'linux' })).toThrow('dedicated unsandboxed approval');
    expect(shouldUseSandbox({ command: 'pwd' }, sandbox, { platform: 'linux' })).toBe(true);
    expect(() => shouldUseSandbox({ command: 'pwd', dangerouslyDisableSandbox: true }, sandbox, { platform: 'linux' })).toThrow('dedicated unsandboxed approval');
    const context = { cwd: workspace, userId: 'tester', sessionId: 'excluded', getSandboxPolicy: (cwd: string) => policy.getSandboxPolicy(cwd) };
    expect((await createBashTool().execute({ command: 'echo unsafe > marker.txt' }, context)).error).toMatch(/sandbox exception/i);
    await expect(access(path.join(workspace, 'marker.txt'))).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
