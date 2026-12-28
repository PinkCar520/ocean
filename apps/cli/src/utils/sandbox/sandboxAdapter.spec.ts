import { mkdtemp, mkdir, realpath, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { mergeManagedPermissionSettings, normalizeRules } from '@ocean/core/permission-policy';
import { convertToSandboxRuntimeConfig, resolvePathPatternForSandbox, shellQuote, wrapWithSandbox } from '@ocean/local-tools/utils/sandbox/sandboxAdapter.js';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { projectSandboxSettings, resolveSandboxFilesystemPath } from '@ocean/local-tools/utils/sandbox/sandboxConfig.js';
import { createBashTool } from '@ocean/local-tools/tools/core-tools.js';
import { createPowerShellTool } from '@ocean/local-tools/tools/powershell.js';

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

it('fails closed at actual Bash and PowerShell executors when the sandbox helper is unavailable', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-execution-')));
  try {
    vi.stubEnv('OCEAN_SANDBOX_HELPER', '/nonexistent/ocean-sandbox-helper');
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


import { getSandboxPlatform, getSandboxUnavailableReason, shouldUseSandbox } from '@ocean/local-tools/utils/sandbox/shouldUseSandbox.js';
import { getEnabledSandboxPlatforms, getSandboxFailIfUnavailable } from '@ocean/local-tools/utils/sandbox/sandboxConfig.js';

it('recognizes platforms and never falls back when sandbox is enabled', () => {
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

it('failIfUnavailable requires the sandbox and refuses Windows shell with WSL2 guidance (issue 6)', async () => {
  // Monotonic: any layer's true wins, false never loosens it.
  const layer = (value: boolean, source: 'managed' | 'project' | 'user') => ({
    settings: { sandbox: { failIfUnavailable: value } }, sourceRoot: '/workspace', source,
  });
  expect(getSandboxFailIfUnavailable([layer(true, 'user'), layer(false, 'project')])).toBe(true);
  expect(getSandboxFailIfUnavailable([layer(false, 'user')])).toBe(false);
  expect(getSandboxFailIfUnavailable([])).toBe(false);
  // Required-but-unavailable refuses with guidance, never downgrades.
  const policy = { enabled: true, failIfUnavailable: true, config: {} };
  expect(() => shouldUseSandbox({ command: 'pwd' }, policy, { platform: 'windows' }))
    .toThrow(/WSL2/);
  expect(() => shouldUseSandbox({ command: 'pwd' }, policy, { platform: 'wsl', wslVersion: 1 }))
    .toThrow(/WSL2/);
  expect(shouldUseSandbox({ command: 'pwd' }, policy, { platform: 'linux' })).toBe(true);
  // The switch implies enabled at the shouldUseSandbox layer itself:
  // a policy carrying only failIfUnavailable never runs unsandboxed,
  // and the refusal says both settings must be unset to opt out.
  const switchOnly = { enabled: false, failIfUnavailable: true, config: {} };
  expect(shouldUseSandbox({ command: 'pwd' }, switchOnly, { platform: 'linux' })).toBe(true);
  expect(() => shouldUseSandbox({ command: 'pwd' }, switchOnly, { platform: 'windows' }))
    .toThrow(/unset both sandbox\.enabled and sandbox\.failIfUnavailable/);
  // Settings alone (no sandbox.enabled) imply enabled via the switch.
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-failclosed-')));
  try {
    const workspace = path.join(root, 'workspace'), home = path.join(root, 'home');
    await mkdir(workspace); await mkdir(path.join(home, '.ocean'), { recursive: true });
    await writeFile(path.join(home, '.ocean', 'settings.json'),
      JSON.stringify({ sandbox: { failIfUnavailable: true } }));
    const resolved = new PermissionPolicy(workspace, home).getSandboxPolicy(workspace);
    expect(resolved.enabled).toBe(true);
    expect(resolved.failIfUnavailable).toBe(true);
    expect(resolved.config).toBeDefined();
    // Explicit false alone stays off (the stated default).
    await writeFile(path.join(home, '.ocean', 'settings.json'),
      JSON.stringify({ sandbox: { failIfUnavailable: false } }));
    expect(new PermissionPolicy(workspace, home).getSandboxPolicy(workspace))
      .toEqual({ enabled: false, failIfUnavailable: false });
  } finally { await rm(root, { recursive: true, force: true }); }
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

import { detectWorktreeMainRepoPath } from '@ocean/local-tools/utils/sandbox/worktreeSandbox.js';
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

import { containsExcludedCommand } from '@ocean/local-tools/utils/sandbox/excludedCommands.js';

it('matches exact, prefix, wildcard, compound and wrapper exclusion candidates', () => {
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


it('projects env passthrough only from user/managed layers, never project settings', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-env-')));
  try {
    const workspace = path.join(root, 'workspace'), home = path.join(root, 'home');
    await mkdir(path.join(workspace, '.ocean'), { recursive: true });
    await mkdir(path.join(home, '.ocean'), { recursive: true });
    // Project layer tries to self-authorize host credentials: not honored.
    await writeFile(path.join(workspace, '.ocean/settings.json'), JSON.stringify({
      sandbox: { env: { passthrough: ['GH_TOKEN', 'ANTHROPIC_API_KEY'] } },
    }));
    await writeFile(path.join(home, '.ocean/settings.json'), JSON.stringify({
      sandbox: { enabled: true, env: { passthrough: ['MY_TOOL_HOME'] } },
    }));
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.getSandboxPolicy(workspace).config?.env?.passthrough).toEqual(['MY_TOOL_HOME']);
    // User layer naming a variable is honored by name.
    await writeFile(path.join(home, '.ocean/settings.json'), JSON.stringify({
      sandbox: { enabled: true, env: { passthrough: ['GH_TOKEN'] } },
    }));
    expect(policy.getSandboxPolicy(workspace).config?.env?.passthrough).toEqual(['GH_TOKEN']);
    // Malformed names fail closed.
    await writeFile(path.join(home, '.ocean/settings.json'), JSON.stringify({
      sandbox: { enabled: true, env: { passthrough: ['GH_TOKEN; rm -rf /'] } },
    }));
    expect(() => policy.getSandboxPolicy(workspace)).toThrow('Invalid permission settings');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps user env passthrough under allowManagedDomainsOnly, which restricts domains only', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-env-managed-domains-')));
  try {
    const workspace = path.join(root, 'workspace'), home = path.join(root, 'home');
    await mkdir(workspace); await mkdir(path.join(home, '.ocean'), { recursive: true });
    await writeFile(path.join(home, '.ocean/settings.json'), JSON.stringify({
      sandbox: { enabled: true, network: { allowedDomains: ['user.example.com'] },
        env: { passthrough: ['GH_TOKEN'] } },
    }));
    const managed = path.join(root, 'managed.json');
    vi.stubEnv('OCEAN_MANAGED_SETTINGS_PATH', managed);
    await writeFile(managed, JSON.stringify({
      sandbox: { enabled: true, network: { allowManagedDomainsOnly: true, allowedDomains: ['managed.example.com'] },
        env: { passthrough: ['MANAGED_TOOL_HOME'] } },
    }));
    const policy = new PermissionPolicy(workspace, home).getSandboxPolicy(workspace);
    // Domains tighten to managed only; env grants from both trusted
    // layers survive — the network switch no longer swallows them.
    expect(policy.config?.network.allowedDomains).toEqual(['managed.example.com']);
    expect(policy.config?.env?.passthrough).toEqual(['GH_TOKEN', 'MANAGED_TOOL_HOME']);
    expect(policy.warnings).toBeUndefined();
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});

it('drops user env passthrough only under allowManagedPermissionRulesOnly, with a warning', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-sandbox-env-managed-rules-')));
  try {
    const workspace = path.join(root, 'workspace'), home = path.join(root, 'home');
    await mkdir(workspace); await mkdir(path.join(home, '.ocean'), { recursive: true });
    await writeFile(path.join(home, '.ocean/settings.json'), JSON.stringify({
      sandbox: { enabled: true, env: { passthrough: ['GH_TOKEN'] } },
    }));
    const managed = path.join(root, 'managed.json');
    vi.stubEnv('OCEAN_MANAGED_SETTINGS_PATH', managed);
    await writeFile(managed, JSON.stringify({
      allowManagedPermissionRulesOnly: true,
      sandbox: { enabled: true, env: { passthrough: ['MANAGED_TOOL_HOME'] } },
    }));
    const policy = new PermissionPolicy(workspace, home).getSandboxPolicy(workspace);
    expect(policy.config?.env?.passthrough).toEqual(['MANAGED_TOOL_HOME']);
    expect(policy.warnings).toHaveLength(1);
    expect(policy.warnings?.[0]).toContain('GH_TOKEN');
    expect(policy.warnings?.[0]).toContain('allowManagedPermissionRulesOnly');
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});

it('warns by name when an untrusted layer names env passthrough', () => {
  const layer = (source: 'project' | 'session' | 'user', names: string[]) => ({
    settings: { sandbox: { env: { passthrough: names } } }, sourceRoot: '/workspace', source,
  });
  const projection = projectSandboxSettings(
    [layer('project', ['GH_TOKEN']), layer('session', ['SESSION_VAR']), layer('user', ['MY_TOOL_HOME'])],
    '/workspace', '/home', ['/workspace'], false);
  expect(projection.envPassthrough).toEqual(['MY_TOOL_HOME']);
  expect(projection.warnings).toHaveLength(2);
  expect(projection.warnings.join('\n')).toContain('GH_TOKEN');
  expect(projection.warnings.join('\n')).toContain('SESSION_VAR');
  expect(projection.warnings.join('\n')).toContain('only user/managed settings may grant env passthrough');
});

it('merges managed drop-in sandbox keys and unions env passthrough instead of whole-block override', () => {
  const merged = mergeManagedPermissionSettings([
    { sandbox: { enabled: true, env: { passthrough: ['FIRST_VAR'] } } },
    { sandbox: { network: { allowManagedDomainsOnly: true } } },
    { sandbox: { env: { passthrough: ['SECOND_VAR', 'FIRST_VAR'] } } },
  ]);
  expect(merged.sandbox).toEqual({
    enabled: true,
    network: { allowManagedDomainsOnly: true },
    env: { passthrough: ['FIRST_VAR', 'SECOND_VAR'] },
  });
  // No removal form: a later empty list does not clear earlier grants.
  expect(mergeManagedPermissionSettings([
    { sandbox: { env: { passthrough: ['FIRST_VAR'] } } },
    { sandbox: { env: { passthrough: [] } } },
  ]).sandbox?.env?.passthrough).toEqual(['FIRST_VAR']);
  // Two managed layers also union at projection time.
  const projection = projectSandboxSettings([
    { settings: { sandbox: { env: { passthrough: ['FIRST_VAR'] } } }, sourceRoot: '/workspace', source: 'managed' as const },
    { settings: { sandbox: { network: { allowManagedDomainsOnly: true } } }, sourceRoot: '/workspace', source: 'managed' as const },
  ], '/workspace', '/home', ['/workspace'], false);
  expect(projection.envPassthrough).toEqual(['FIRST_VAR']);
  expect(projection.warnings).toEqual([]);
});
