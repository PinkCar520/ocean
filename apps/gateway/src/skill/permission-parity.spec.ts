import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// Runtime loading keeps the shared local-tools fixture outside Gateway's composite build graph.
const { PermissionPolicy } = require('../../../../packages/local-tools/src/utils/permission-policy');
import { PermissionService } from './permission.service';
import { evaluatePermission, normalizeRules, mergeManagedPermissionSettings, PermissionSettings } from '@ocean/core';

/** Gateway cloud policy: the same settings object as the caller's DB user layer. */
async function gatewayWith(settings: unknown, userId = 'parity-user') {
  const prisma = {
    userPermissionSettings: {
      findUnique: async () => ({ settings, version: 1 }),
    },
  } as never;
  const service = new PermissionService(undefined, undefined, prisma);
  await service.ensureUserPolicy(userId);
  return service;
}
const USER = 'parity-user';

describe('CLI/Gateway permission parity (Worker uses PermissionService)', () => {
  let root: string;
  let previousHome: string | undefined;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-parity-'));
    previousHome = process.env.HOME;
    process.env.HOME = root;
    fs.mkdirSync(path.join(root, '.ocean'));
  });
  afterEach(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    fs.rmSync(root, { recursive: true, force: true });
  });
  it.each([
    [{ mode: 'manual' }, 'ask', 'ask', 'ask'],
    [{ mode: 'auto', autoPolicies: { acceptEdits: true } }, 'allow', 'ask', 'ask'],
    [{ mode: 'auto', autoPolicies: { dontAsk: true } }, 'deny', 'deny', 'deny'],
    [{ mode: 'bypass' }, 'allow', 'allow', 'ask'],
    [{ mode: 'manual', planning: true }, 'deny', 'deny', 'ask'],
  ] as const)('preserves %j authority across nested and flat settings', async (policy, edit, shell, forced) => {
    const rules = { ask: ['Skill(review)'], deny: ['Skill(blocked)'] };
    const { mode, ...rest } = policy;
    for (const settings of [{ permissions: { defaultMode: mode, ...rest, ...rules } }, { ...policy, ...rules }]) {
      fs.writeFileSync(path.join(root, '.ocean/settings.json'), JSON.stringify(settings));
      const cli = new PermissionPolicy(root, root);
      const gateway = await gatewayWith(settings);
      for (const [name, input, expected] of [
        ['file_edit', { path: path.join(root, 'src.ts') }, edit],
        ['bash', { command: 'npm test' }, shell],
        ['activate_skill', { skill_name: 'review' }, forced],
        ['activate_skill', { skill_name: 'blocked' }, 'deny'],
      ] as const) {
        expect({ name, cli: cli.evaluate(name, input), gateway: gateway.evaluateTool(USER, name, input) })
          .toEqual({ name, cli: expected, gateway: expected });
      }
    }
  });
  it.each(['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', 'unknown-value'])(
    'fails closed for legacy/unknown %s settings on both execution paths', async (mode) => {
      const rules = { ask: ['Skill(review)'], deny: ['Skill(blocked)'] };
      for (const settings of [{ permissions: { defaultMode: mode, ...rules } }, { mode, ...rules }]) {
        fs.writeFileSync(path.join(root, '.ocean/settings.json'), JSON.stringify(settings));
        const cli = new PermissionPolicy(root, root);
        const gateway = await gatewayWith(settings);
        for (const name of ['file_edit', 'file_read', 'unknown']) {
          expect({ name, cli: cli.evaluate(name, {}), gateway: gateway.evaluateTool(USER, name, {}) })
            .toEqual({ name, cli: 'deny', gateway: 'deny' });
        }
      }
    });
  it('loads nested permission mode and rules on both execution paths', async () => {
    const settings = {
      permissions: { defaultMode: 'auto', autoPolicies: { dontAsk: true }, allow: ['file_write'], ask: ['file_edit'], deny: ['file_read'] },
    };
    fs.writeFileSync(path.join(root, '.ocean/settings.json'), JSON.stringify(settings));
    const cli = new PermissionPolicy(root, root);
    const gateway = await gatewayWith(settings);
    expect(cli.getSelectedMode()).toBe('auto');
    expect(gateway.getMode(USER)).toBe('auto');
    expect(gateway.getAutoPolicies(USER)).toEqual({ dontAsk: true });
    expect(gateway.getRules(USER)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'ask', pattern: 'file_edit', source: 'user' }),
    ]));
    for (const [tool, expected] of [
      ['file_write', 'allow'], ['file_edit', 'deny'], ['file_read', 'deny'], ['unknown', 'deny'],
    ]) {
      expect(cli.evaluate(tool, {})).toBe(expected);
      expect(gateway.evaluateTool(USER, tool, {})).toBe(expected);
    }
  });
  it('applies an explicit ask before allow across settings sources', async () => {
    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(path.join(workspace, '.ocean'), { recursive: true });
    fs.writeFileSync(path.join(root, '.ocean/settings.json'), JSON.stringify({
      permissions: { ask: ['file_write'] },
    }));
    fs.writeFileSync(path.join(workspace, '.ocean/settings.json'), JSON.stringify({
      permissions: { allow: ['file_write'] },
    }));

    expect(new PermissionPolicy(workspace, root).evaluate('file_write', {})).toBe('ask');
    // Cloud sources: user-layer ask vs managed-layer allow — ask still wins.
    const managedFile = path.join(fs.realpathSync(root), 'admin-allow.json');
    fs.writeFileSync(managedFile, JSON.stringify({ permissions: { allow: ['file_write'] } }));
    const configured = process.env.OCEAN_MANAGED_SETTINGS_PATH;
    process.env.OCEAN_MANAGED_SETTINGS_PATH = managedFile;
    try {
      const gateway = await gatewayWith({ permissions: { ask: ['file_write'] } });
      expect(gateway.evaluateTool(USER, 'file_write', {})).toBe('ask');
    } finally {
      if (configured === undefined) delete process.env.OCEAN_MANAGED_SETTINGS_PATH;
      else process.env.OCEAN_MANAGED_SETTINGS_PATH = configured;
    }
  });
  it('resolves gitignore-style path rules against the workspace and keeps literal boundaries', async () => {
    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(path.join(workspace, '.ocean'), { recursive: true });
    const settings = {
      permissions: { deny: ['Read(/private/**)', 'Read(.env)'], allow: ['Edit(/src/core)'] },
    };
    fs.writeFileSync(path.join(workspace, '.ocean/settings.json'), JSON.stringify(settings));
    const cli = new PermissionPolicy(workspace, root);
    for (const [tool, input, expected] of [
      ['file_read', 'private/config.txt', 'deny'],
      ['file_read', 'nested/.env', 'deny'],
      ['file_read', 'nested/private/config.txt', 'allow'],
      ['file_edit', 'src/core/module.ts', 'allow'],
      ['file_edit', 'src/core-extra/module.ts', 'ask'],
    ]) {
      expect(cli.evaluate(tool, { path: input })).toBe(expected);
    }
    // Cloud has no workspace filesystem layer; the same user-layer rules
    // still deny .env reads at any depth.
    const gateway = await gatewayWith(settings);
    expect(gateway.evaluateTool(USER, 'file_read', { path: 'nested/.env' })).toBe('deny');
    expect(gateway.evaluateTool(USER, 'file_read', { path: '.env' })).toBe('deny');
  });

  it('keeps managed-only restriction monotonic across administrator drop-ins', () => {
    const locked: PermissionSettings = { allowManagedPermissionRulesOnly: true, mode: 'manual' };
    const override: PermissionSettings = { allowManagedPermissionRulesOnly: false, mode: 'auto', autoPolicies: { dontAsk: true } };
    expect(mergeManagedPermissionSettings([locked, override])).toMatchObject({
      allowManagedPermissionRulesOnly: true, mode: 'auto',
    });
    expect(mergeManagedPermissionSettings([override, locked])).toMatchObject({
      allowManagedPermissionRulesOnly: true, mode: 'manual',
    });
    expect(mergeManagedPermissionSettings([override, {}]).allowManagedPermissionRulesOnly).toBe(false);
    expect(mergeManagedPermissionSettings([
      { autoPolicies: { dontAsk: true } },
      { autoPolicies: { acceptEdits: true } },
    ]).autoPolicies).toEqual({ dontAsk: true, acceptEdits: true });
    expect(mergeManagedPermissionSettings([
      { autoPolicies: { acceptEdits: true } },
      { autoPolicies: { acceptEdits: false } },
    ]).autoPolicies).toEqual({ acceptEdits: false });
    expect(mergeManagedPermissionSettings([]).allowManagedPermissionRulesOnly).toBe(false);
  });

  it('uses only administrator permission rules when managed settings require it', async () => {
    const configured = process.env.OCEAN_MANAGED_SETTINGS_PATH;
    const file = path.join(fs.realpathSync(root), 'admin.json');
    fs.writeFileSync(file, JSON.stringify({
      allowManagedPermissionRulesOnly: true,
      permissions: { allow: ['file_write'], deny: ['file_read'] },
    }));
    fs.writeFileSync(path.join(root, '.ocean/settings.json'), JSON.stringify({
      permissions: { deny: ['file_write'], allow: ['file_read'] },
    }));
    process.env.OCEAN_MANAGED_SETTINGS_PATH = file;
    try {
      const cli = new PermissionPolicy(root, root);
      const gateway = await gatewayWith({
        permissions: { deny: ['file_write'], allow: ['file_read'] },
      });
      expect(cli.evaluate('file_write', {})).toBe('allow');
      expect(cli.evaluate('file_read', {})).toBe('deny');
      expect(gateway.evaluateTool(USER, 'file_write', {})).toBe('allow');
      expect(gateway.evaluateTool(USER, 'file_read', {})).toBe('deny');
    } finally {
      if (configured === undefined) delete process.env.OCEAN_MANAGED_SETTINGS_PATH;
      else process.env.OCEAN_MANAGED_SETTINGS_PATH = configured;
    }
  });

  it('enforces shared Bash subcommand restrictions without inheriting normalized allows',async()=>{
    fs.writeFileSync(path.join(root,'.ocean/settings.json'),JSON.stringify({
      permissions:{allow:['Bash(pnpm test:*)'],deny:['Bash(git push:*)'],ask:['Bash(pnpm publish:*)']},
    }));
    const cli=new PermissionPolicy(root,root);
    const gateway=await gatewayWith({
      permissions:{allow:['Bash(pnpm test:*)'],deny:['Bash(git push:*)'],ask:['Bash(pnpm publish:*)']},
    });
    for(const [command,expected] of [
      ['pwd && git push','deny'],
      ['nice git push','deny'],
      ['env FOO=bar git push','deny'],
      ['pwd | pnpm publish','ask'],
      ['pnpm test','allow'],
      ['nice pnpm test','ask'],
      ['pwd && pnpm test','ask'],
    ]){
      expect(cli.evaluate('bash',{command})).toBe(expected);
      expect(gateway.evaluateTool(USER,'local_bash',{command})).toBe(expected);
    }
  });

  it('uses reference-style Skill name rules in the shared policy across Hosts', async () => {
    const settings: PermissionSettings = {
      mode: 'bypass',
      allow: ['Skill'],
      deny: ['Skill(/blocked)', 'Skill(private-:*)'],
      ask: ['Skill(review)'],
    };
    fs.writeFileSync(path.join(root, '.ocean/settings.json'), JSON.stringify(settings));
    const cli = new PermissionPolicy(root, root);
    const gateway = await gatewayWith(settings);
    for (const [name, expected] of [
      ['blocked', 'deny'], ['private-review', 'deny'],
      ['review', 'ask'], ['review-extra', 'allow'], ['blocked-extra', 'allow'],
    ]) {
      const input = { skill_name: name };
      expect(cli.evaluate('activate_skill', input)).toBe(expected);
      expect(gateway.evaluateTool(USER, 'activate_skill', input)).toBe(expected);
      expect(evaluatePermission('activate_skill', settings, normalizeRules(settings), input)).toBe(expected);
    }
  });

  it.each([
    [{}, 'unknown', 'ask'],
    [{}, 'local_bash', 'ask'],
    [{}, 'file_read', 'allow'],
    [{ mode: 'manual', planning: true }, 'file_write', 'deny'],
    [{ mode: 'auto', autoPolicies: { dontAsk: true } }, 'unknown', 'deny'],
    [{ allow: ['*'], deny: ['*'] }, 'file_read', 'deny'],
    [{ allow: ['unknown'] }, 'unknown', 'allow'],
    [{ deny: ['mcp__docs_internal'] }, 'mcp__docs_internal__read', 'deny'],
    [{ deny: ['mcp__docs_internal'] }, 'mcp__docs_internal:read', 'deny'],
    [{ allow: ['mcp__docs_internal__read'] }, 'mcp__docs_internal:read', 'allow'],
    [{ ask: ['mcp__docs_internal__*'] }, 'mcp__docs_internal:read', 'ask'],
    [{ ask: ['mcp__docs__write'], mcp: { servers: { docs: { permissions: 'allow' } } } }, 'mcp__docs__write', 'ask'],
    [{ mcp: { servers: { docs_internal: { enabled: false } } } }, 'mcp__docs_internal__read', 'deny'],
    [{ mcp: { servers: { docs_internal: { enabled: false } } } }, 'mcp__docs_internal:read', 'deny'],
    [{ mcp: { servers: { docs: { enabled: true }, docs__internal: { enabled: false } } } }, 'mcp__docs__internal__read', 'deny'],
    [{ mcp: { servers: { docs: { enabled: false } } } }, 'mcp__docs__read', 'deny'],
  ] as [PermissionSettings, string, string][])('matches for %j / %s', async (settings, name, expected) => {
    fs.writeFileSync(path.join(root, '.ocean/settings.json'), JSON.stringify(settings));
    expect(new PermissionPolicy(root, root).evaluate(name, {})).toBe(expected);
    expect((await gatewayWith(settings)).evaluateTool(USER, name, {})).toBe(expected);
    expect(evaluatePermission(name, settings, normalizeRules(settings), {})).toBe(expected);
  });
});
