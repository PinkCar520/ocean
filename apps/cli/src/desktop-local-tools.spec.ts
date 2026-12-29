import { describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import {
  createDesktopLocalTools,
  desktopSandboxStatus,
  queryDesktopLocalBranch,
  resolveDesktopSandboxStatus,
  DESKTOP_LOCAL_TOOL_NAMES,
} from './desktop-local-tools.js';

function tempWorkspace(): string {
  return mkdtempSync(join(tmpdir(), 'ocean-desktop-tools-'));
}

describe('desktop local tools', () => {
  test('registers the CLI local subset (A6: lsp/web/skill) with authorization gates', async () => {
    const workspace = tempWorkspace();
    try {
      const policy = new PermissionPolicy(workspace, workspace, { mode: 'manual' });
      const tools = await createDesktopLocalTools({
        workspace,
        sessionId: 'session-1',
        userId: 'tester',
        policy,
      });
      expect(Object.keys(tools)).toEqual([...DESKTOP_LOCAL_TOOL_NAMES]);
      expect(tools).not.toHaveProperty('EnterWorktree');
      expect(tools).not.toHaveProperty('checkpoint');
      for (const tool of Object.values(tools)) {
        expect(typeof tool.description).toBe('string');
        expect(tool.inputSchema).toBeDefined();
        expect(typeof tool.execute).toBe('function');
        expect(typeof tool.requiresApproval).toBe('function');
        expect(typeof tool.beforeApproval).toBe('function');
      }
      // Manual mode: a write inside the workspace asks first.
      expect(tools.file_write.requiresApproval({ path: 'a.txt', content: 'x' })).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('connected MCP tools join the surface with their gates (A6)', async () => {
    const workspace = tempWorkspace();
    try {
      const policy = new PermissionPolicy(workspace, workspace, { mode: 'manual' });
      const mcpManager = {
        listResourceServers: () => [],
        getAllTools: async () => [{
          name: 'mcp__demo__echo',
          server: 'demo',
          description: 'Echo input',
          inputSchema: { type: 'object', properties: {} },
          validateInput: () => ({ valid: true }),
        }],
        callTool: async () => ({ echoed: true }),
      };
      const tools = await createDesktopLocalTools({
        workspace,
        sessionId: 'session-1',
        userId: 'tester',
        policy,
        mcpManager: mcpManager as never,
      });
      expect(tools).toHaveProperty('mcp__demo__echo');
      expect(tools['mcp__demo__echo'].permissionServer).toBe('demo');
      expect(tools).toHaveProperty('lsp');
      expect(tools).toHaveProperty('web_fetch');
      expect(tools).toHaveProperty('activate_skill');
      // web_search only exists when a search endpoint is configured.
      if (!process.env.OCEAN_WEB_SEARCH_URL) {
        expect(tools).not.toHaveProperty('web_search');
      }
      const result = await tools['mcp__demo__echo'].execute({}, { toolCallId: 'mcp-1' });
      expect(result).toEqual({ echoed: true });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('execute injects the bound workspace as cwd', async () => {
    const workspace = tempWorkspace();
    try {
      writeFileSync(join(workspace, 'note.txt'), 'hello workspace');
      const policy = new PermissionPolicy(workspace, workspace, { mode: 'auto' });
      const tools = await createDesktopLocalTools({
        workspace,
        sessionId: 'session-1',
        userId: 'tester',
        policy,
      });
      const result = await tools.file_read.execute(
        { path: 'note.txt' },
        { toolCallId: 'call-1' },
      );
      expect(JSON.stringify(result)).toContain('hello workspace');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe('desktop sandbox status', () => {
  test('windows is explicit about running shell without a sandbox', () => {
    const status = resolveDesktopSandboxStatus({
      enabled: false,
      platform: { platform: 'windows' },
    });
    expect(status).toMatchObject({ enabled: false, platform: 'windows', available: false });
    expect(status.reason).toContain('Windows shell commands run without an OS sandbox');
    expect(status.reason).toContain('WSL2');
    expect(status.reason).toContain('failIfUnavailable');
  });

  test('explicitly enabled sandbox on windows stays fail-closed, never downgraded', () => {
    const status = resolveDesktopSandboxStatus({
      enabled: true,
      platform: { platform: 'windows' },
    });
    expect(status).toMatchObject({ enabled: true, platform: 'windows', available: false });
    expect(status.reason).toContain('fails closed');
    expect(status.reason).toContain('WSL2');
  });

  test('enabled sandbox on a supported platform is available', () => {
    expect(resolveDesktopSandboxStatus({
      enabled: true,
      platform: { platform: 'linux' },
    })).toEqual({ enabled: true, platform: 'linux', available: true });
    expect(resolveDesktopSandboxStatus({
      enabled: true,
      platform: { platform: 'wsl', wslVersion: 1 },
    }).available).toBe(false);
  });

  test('status reads the policy sandbox settings for the workspace', () => {
    const workspace = tempWorkspace();
    try {
      const policy = new PermissionPolicy(workspace, workspace, { mode: 'manual' });
      const status = desktopSandboxStatus(policy, workspace, { platform: 'windows' });
      // No settings enable the sandbox here, so windows is unsandboxed
      // and says so; enabling it in settings would flip enabled and
      // shell execution would fail closed instead.
      expect(status.enabled).toBe(process.env.OCEAN_SANDBOX_ENABLED === '1');
      expect(status.platform).toBe('windows');
      expect(status.available).toBe(false);
      expect(status.reason).toBeTruthy();
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe('desktop sandbox env warnings reach the UI status', () => {
  test('dropped passthrough warning is carried by name only', () => {
    const warning = 'sandbox.env.passthrough from user settings not honored (GH_TOKEN): managed settings allow only administrator permission rules (allowManagedPermissionRulesOnly)';
    const policy = {
      getSandboxPolicy: () => ({ enabled: true, warnings: [warning] }),
    };
    const status = desktopSandboxStatus(policy as never, '/tmp', { platform: 'linux' });
    expect(status.warnings).toEqual([warning]);
    expect(status.warnings?.join(' ')).not.toContain('=');
  });
});

describe('desktop local branch query', () => {
  test('reports the real branch of a git workspace as verified', async () => {
    const workspace = tempWorkspace();
    try {
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' });
      git('init', '-b', 'feat/local');
      git('config', 'user.email', 'tester@example.com');
      git('config', 'user.name', 'Tester');
      writeFileSync(join(workspace, 'a.txt'), 'a');
      git('add', 'a.txt');
      git('commit', '-m', 'init');
      await expect(queryDesktopLocalBranch(workspace)).resolves.toEqual({
        status: 'branch',
        branch: 'feat/local',
        verified: true,
      });

      git('checkout', '--detach', 'HEAD');
      await expect(queryDesktopLocalBranch(workspace)).resolves.toEqual({
        status: 'detached',
        branch: null,
        verified: false,
      });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('non-repository and invalid paths are explicit, never guessed', async () => {
    const workspace = tempWorkspace();
    try {
      await expect(queryDesktopLocalBranch(workspace)).resolves.toMatchObject({
        status: 'not-a-repository',
        branch: null,
        verified: false,
      });
      await expect(queryDesktopLocalBranch('relative/path')).resolves.toMatchObject({
        status: 'unavailable',
        verified: false,
      });
      await expect(queryDesktopLocalBranch(join(workspace, 'missing')))
        .resolves.toMatchObject({ status: 'unavailable', verified: false });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
