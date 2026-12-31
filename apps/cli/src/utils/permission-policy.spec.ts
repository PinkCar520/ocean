import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { readProjectMemory, updateProjectMemory } from '@ocean/local-tools/utils/project-context.js';
import { ClassifierCircuitBreakers, SessionPermissionGrants, skillCommandRulesMatch, checkEditableInternalPath, checkReadableInternalPath } from '@ocean/core';

describe('CLI permission policy', () => {
  let tempRoot = '';

  afterEach(async () => {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    tempRoot = '';
  });

  async function createRoots() {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-permission-'));
    const workspace = path.join(tempRoot, 'workspace');
    const home = path.join(tempRoot, 'home');
    await mkdir(workspace);
    await mkdir(home);
    return { workspace, home };
  }

  it('manages real source-local permission rules with explicit policy version and read-only sources', async () => {
    const { workspace, home } = await createRoots();
    const policy = new PermissionPolicy(workspace, home);
    await mkdir(path.join(workspace, '.claude'));
    await writeFile(path.join(workspace, '.claude', 'settings.json'), JSON.stringify({ deny: ['Bash(rm:*)'] }));
    const initial = policy.getPermissionPanelSnapshot();
    expect(initial.rules).toContainEqual(expect.objectContaining({ pattern: 'Bash(rm:*)', destination: undefined }));
    await expect(policy.editPanelRule('removeRules', 'deny', 'Bash(rm:*)', 'projectSettings', initial.version)).rejects.toThrow();
    await policy.editPanelRule('addRules', 'ask', 'Bash(echo panel-fixture)', 'localSettings', initial.version);
    const next = policy.getPermissionPanelSnapshot();
    expect(next.rules).toContainEqual(expect.objectContaining({ pattern: 'Bash(echo panel-fixture)', action: 'ask', destination: 'localSettings' }));
    expect(policy.evaluate('bash', { command: 'echo panel-fixture' })).toBe('ask');
    await expect(policy.editPanelRule('removeRules', 'ask', 'Bash(echo panel-fixture)', 'localSettings', initial.version)).rejects.toThrow();
    await policy.editPanelRule('removeRules', 'ask', 'Bash(echo panel-fixture)', 'localSettings', next.version);
    expect(policy.getPermissionPanelSnapshot().rules.some(r => r.pattern === 'Bash(echo panel-fixture)')).toBe(false);
    const directory = await realpath(home);
    await policy.editPanelDirectory('addDirectories', directory, 'localSettings', policy.getPolicyVersion());
    const grant = policy.getPermissionPanelSnapshot().directories.find(d => d.path === directory);
    expect(grant?.destination).toBe('localSettings');
    expect(new PermissionPolicy(workspace, home).getAdditionalWorkingDirectories().has(directory)).toBe(true);
    await policy.editPanelDirectory('removeDirectories', directory, 'localSettings', policy.getPolicyVersion(), grant?.configuredValue);
    expect(policy.getAdditionalWorkingDirectories().has(directory)).toBe(false);
  });


  it('defaults to auto and ignores project/local auto/bypass escalation', async () => {
    const { workspace, home } = await createRoots();
    expect(new PermissionPolicy(workspace, home).getSelectedMode()).toBe('auto');
    await mkdir(path.join(home, '.ocean'));
    await writeFile(path.join(home, '.ocean', 'settings.json'), JSON.stringify({ mode: 'manual' }));
    await mkdir(path.join(workspace, '.claude'));
    await writeFile(path.join(workspace, '.claude', 'settings.json'),
      JSON.stringify({ mode: 'bypass' }));
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.local.json'),
      JSON.stringify({ permissions: { defaultMode: 'bypass' } }));
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.getSelectedMode()).toBe('manual');
    expect(policy.getAutoPolicies()).toEqual({});
    expect(policy.evaluate('bash', { command: 'rm -rf build' })).toBe('ask');
  });

  it('removes only the selected session rule and leaves persisted rules intact', async () => {
    const { workspace, home } = await createRoots();
    const policy = new PermissionPolicy(workspace, home, { sessionId: 'panel-session' });
    try {
      await policy.editPanelRule('addRules', 'ask', 'Bash(echo session-fixture)', 'localSettings', policy.getPolicyVersion());
      policy.applySessionUpdates([{ type: 'addRules', destination: 'session', behavior: 'ask', rules: [{ toolName: 'Bash', ruleContent: 'echo session-fixture' }] }]);
      const before = policy.getPermissionPanelSnapshot();
      expect(before.rules.filter(r => r.pattern === 'Bash(echo session-fixture)').map(r => r.destination).sort()).toEqual(['localSettings', 'session']);
      await policy.editPanelRule('removeRules', 'ask', 'Bash(echo session-fixture)', 'session', before.version);
      const after = policy.getPermissionPanelSnapshot();
      expect(after.rules.filter(r => r.pattern === 'Bash(echo session-fixture)').map(r => r.destination)).toEqual(['localSettings']);
      await expect(policy.editPanelRule('removeRules', 'ask', 'Bash(echo session-fixture)', 'session', after.version)).rejects.toThrow();
    } finally { policy.clearSessionUpdates(); }
  });

  it('exempts scoped internal memory and plan tools without granting arbitrary file access', async () => {
    const { workspace, home } = await createRoots();
    const policy = new PermissionPolicy(workspace, home);
    const input = { action: 'save', key: 'note', text: 'project fact' };
    expect(policy.evaluateDecision('project_memory', input)).toMatchObject({
      action: 'allow', ruleId: 'internal:projectMemory',
    });
    expect(policy.evaluateDecision('task_plan', { action: 'start', subjects: ['inspect'] })).toMatchObject({
      action: 'allow', ruleId: 'internal:plan',
    });
    expect(policy.evaluate('project_memory', { ...input, path: '/unrelated' })).toBe('ask');
    // Protected paths deny at evaluate time: no card (docs/specs/permissions-and-approval.md).
    expect(policy.evaluate('file_write', { path: '.ocean/settings.json' })).toBe('deny');
    await mkdir(path.join(workspace, '.ocean'));
    const settings = path.join(workspace, '.ocean', 'settings.json');
    await writeFile(settings, JSON.stringify({ deny: ['project_memory'] }));
    expect(new PermissionPolicy(workspace, home).evaluate('project_memory', input)).toBe('deny');
    await writeFile(settings, JSON.stringify({ ask: ['project_memory'] }));
    expect(new PermissionPolicy(workspace, home).evaluate('project_memory', input)).toBe('ask');
    await writeFile(settings, JSON.stringify({ mode: 'manual', planning: true }));
    expect(new PermissionPolicy(workspace, home).evaluate('project_memory', input)).toBe('deny');
    await writeFile(settings, JSON.stringify({ mode: 'auto', autoPolicies: { dontAsk: true } }));
    expect(new PermissionPolicy(workspace, home).evaluate('project_memory', input)).toBe('deny');
  });

  it('does not read or create project memory through a redirected internal directory', async () => {
    const { workspace, home } = await createRoots();
    if (process.platform === 'win32') return;
    const external = path.join(tempRoot, 'external');
    await mkdir(external);
    await symlink(external, path.join(home, '.ocean'));
    await expect(updateProjectMemory(workspace, 'note', 'project fact', home))
      .rejects.toThrow('Unsafe Ocean project memory directory.');
    // A missing memory subtree must not be created through the symlink.
    await expect(readFile(path.join(external, 'memory', 'notes.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(readProjectMemory(workspace, home)).toEqual([]);
  });

  it('does not let structured memory exemptions override explicit backing file restrictions', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    const settings = path.join(workspace, '.ocean', 'settings.json');
    const input = { action: 'save', key: 'note', text: 'project fact' };
    await writeFile(settings, JSON.stringify({ deny: ['Read(~/.ocean/memory/**)'] }));
    expect(new PermissionPolicy(workspace, home).evaluate('project_memory', input)).toBe('deny');
    expect(new PermissionPolicy(workspace, home).evaluate('project_memory', { action: 'list' })).toBe('deny');
    await writeFile(settings, JSON.stringify({ ask: ['Edit(~/.ocean/memory/**)'] }));
    expect(new PermissionPolicy(workspace, home).evaluate('project_memory', input)).toBe('ask');
    expect(new PermissionPolicy(workspace, home).evaluate('project_memory', { action: 'list' })).toBe('allow');
  });

  it('requires all internal path forms to match one Host-owned resource', async () => {
    const { workspace } = await createRoots();
    const notes = path.join(workspace, 'notes.json');
    const other = path.join(workspace, 'other.json');
    const resource = { kind: 'projectMemory', path: notes, scope: 'file', readable: true, editable: true } as const;
    expect(checkEditableInternalPath([notes, notes], [resource]).behavior).toBe('allow');
    expect(checkReadableInternalPath([notes, notes], [resource]).behavior).toBe('allow');
    expect(checkEditableInternalPath([notes, other], [resource]).behavior).toBe('passthrough');
    expect(checkReadableInternalPath([notes], [resource]).behavior).toBe('passthrough');
    expect(checkEditableInternalPath([other, other], [resource]).behavior).toBe('passthrough');
    expect(checkEditableInternalPath([notes, notes], [{ ...resource, editable: false }]).behavior).toBe('passthrough');
  });

  it('returns reason, ruleId and a stable policyVersion for decisions', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mode: 'manual', allow: ['Bash(*)'], deny: ['Bash(rm:*)'],
    }));
    const policy = new PermissionPolicy(workspace, home);
    const denied = policy.evaluateDecision('bash', { command: 'rm -rf build' });
    expect(denied).toMatchObject({ action: 'deny', source: 'deny-rule' });
    expect(denied.ruleId).toBe('rule:deny:Bash(rm:*)');
    expect(denied.reason).toContain('Bash(rm:*)');
    expect(denied.policyVersion).toMatch(/^sha256-[a-f0-9]{64}$/);
    expect(policy.evaluateDecision('file_write', { path: 'a.txt' }).reason).toContain('requires approval');
    expect(policy.evaluateDecision('file_write', { path: 'a.txt' }).policyVersion).toBe(denied.policyVersion);
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mode: 'manual', allow: ['Bash(*)'], deny: ['Bash(rm:*)', 'Bash(dd:*)'],
    }));
    // An approval checkpoint must see the external edit on the same
    // instance even if the ordinary lookup cache has not expired.
    const currentVersion = policy.getPolicyVersion();
    expect(currentVersion).not.toBe(denied.policyVersion);
    expect(policy.evaluateDecision('file_write', { path: 'a.txt' }).policyVersion).toBe(currentVersion);
  });

  it('persists hook rules atomically and invalidates other active policy instances', async () => {
    const { workspace, home } = await createRoots();
    const reader = new PermissionPolicy(workspace, home);
    const writer = new PermissionPolicy(workspace, home);
    // Default mode is auto: scoped workspace edits are allowed without a rule.
    expect(reader.evaluate('file_write', { path: 'notes.md' })).toBe('allow');
    await writer.applyHookUpdates([{
      type: 'addRules', destination: 'localSettings', behavior: 'allow', rules: [{ toolName: 'file_write' }],
    }]);
    expect(reader.evaluate('file_write', { path: 'notes.md' })).toBe('allow');
    await writer.applyHookUpdates([{
      type: 'removeRules', destination: 'localSettings', behavior: 'allow', rules: [{ toolName: 'file_write' }],
    }]);
    expect(reader.evaluate('file_write', { path: 'notes.md' })).toBe('allow');
    await expect(writer.applyHookUpdates([
      { type: 'setAutoPolicy', destination: 'localSettings', policy: 'acceptEdits', enabled: true },
      { type: 'addDirectories', destination: 'session', directories: ['/tmp'] },
    ])).rejects.toThrow('Unsupported hook permission update');
    expect(reader.getSelectedMode()).toBe('auto');
  });

  it('removes equivalent rule spellings from only the selected settings source', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    await mkdir(path.join(home, '.ocean'));
    const localFile = path.join(workspace, '.ocean', 'settings.local.json');
    const userFile = path.join(home, '.ocean', 'settings.json');
    const userSettings = { permissions: { deny: ['Bash(*)'] } };
    await writeFile(userFile, JSON.stringify(userSettings));
    await writeFile(localFile, JSON.stringify({
      allow: ['Bash(*)', 'Read'], permissions: { allow: ['Bash()'], deny: ['Write'] },
      rules: [{ action: 'allow', pattern: 'Bash' }, { action: 'ask', pattern: 'Bash' }],
    }));
    const reader = new PermissionPolicy(workspace, home);
    const before = reader.getPolicyVersion();
    await new PermissionPolicy(workspace, home).applyHookUpdates([
      { type: 'removeRules', destination: 'localSettings', behavior: 'allow', rules: [{ toolName: 'Bash' }] },
      { type: 'addRules', destination: 'localSettings', behavior: 'allow', rules: [{ toolName: 'Read', ruleContent: '*' }] },
    ]);
    expect(JSON.parse(await readFile(localFile, 'utf8'))).toEqual({
      allow: ['Read'], permissions: { allow: [], deny: ['Write'] },
      rules: [{ action: 'ask', pattern: 'Bash' }],
    });
    expect(JSON.parse(await readFile(userFile, 'utf8'))).toEqual(userSettings);
    expect(reader.getPolicyVersion()).not.toBe(before);
    expect(reader.evaluate('bash', { command: 'pwd' })).toBe('deny');
  });

  it('only grants Skill command authority from explicit live activation rules', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    const file = path.join(workspace, '.ocean', 'settings.json');
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.skillCommandPolicyVersion('review')).toBeUndefined();
    await writeFile(file, JSON.stringify({ mode: 'manual', allow: ['Skill(review)'] }));
    const version = policy.skillCommandPolicyVersion('review');
    expect(version).toBe(policy.getPolicyVersion());
    expect(policy.skillCommandPolicyVersion('other')).toBeUndefined();
    await writeFile(file, JSON.stringify({ mode: 'bypass', allow: ['Skill(review)'], ask: ['Skill(review)'] }));
    expect(policy.skillCommandPolicyVersion('review')).toBeUndefined();
  });

  it('applies exact session grants after deny checks and scopes them to one session', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({ mode: 'manual', deny: ['Edit(secrets/**)'] }));
    const grants = new SessionPermissionGrants();
    const policy = new PermissionPolicy(workspace, home, { grants, sessionId: 'session-1' });
    expect(policy.evaluate('file_write', { path: 'notes.txt' })).toBe('ask');
    policy.grantSession('file_write', { path: 'notes.txt' });
    expect(policy.evaluate('file_write', { path: 'notes.txt' })).toBe('allow');
    expect(policy.evaluate('file_write', { path: 'other.txt' })).toBe('ask');
    expect(new PermissionPolicy(workspace, home, { grants, sessionId: 'session-2' }).evaluate('file_write', { path: 'notes.txt' })).toBe('ask');
    expect(policy.evaluate('file_edit', { path: 'secrets/token.txt' })).toBe('deny');
    policy.grantSession('file_edit', { path: 'secrets/token.txt' });
    expect(policy.evaluate('file_edit', { path: 'secrets/token.txt' })).toBe('deny');
    expect(policy.clearSessionGrants()).toBe(2);
  });

  it('binds exact session grants to the policy version and rejects stale approval commits', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    const file = path.join(workspace, '.ocean', 'settings.json');
    await writeFile(file, JSON.stringify({ mode: 'manual' }));
    const grants = new SessionPermissionGrants();
    const policy = new PermissionPolicy(workspace, home, { grants, sessionId: 's1' });
    const args = { path: 'notes.txt' };
    const approval = { sessionId: 's1', policyVersion: policy.getPolicyVersion() };
    policy.grantSession('file_write', args, undefined, approval);
    expect(policy.evaluate('file_write', args)).toBe('allow');
    await writeFile(file, JSON.stringify({ mode: 'manual', deny: ['Read(private/**)'] }));
    expect(policy.evaluate('file_write', args)).toBe('ask');
    expect(() => policy.grantSession('file_write', args, undefined, approval)).toThrow('changed during approval');
    await writeFile(file, JSON.stringify({ mode: 'manual' }));
    expect(policy.evaluate('file_write', args)).toBe('ask');
    expect(() => policy.grantSession('file_write', args, undefined, { ...approval, sessionId: 's2' })).toThrow('changed during approval');
  });

  it('expires session grants and rejects malformed grant identities', async () => {
    const grants = new SessionPermissionGrants();
    grants.grant('s', 'file_write', { path: 'a' }, 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(grants.allows('s', 'file_write', { path: 'a' })).toBe(false);
    expect(() => grants.grant('', 'file_write', {})).toThrow('session id');
    expect(() => grants.grant('s', 'file_write', { nested: { a: 1, b: 2 } }, 1000)).not.toThrow();
    expect(grants.allows('s', 'file_write', { nested: { b: 2, a: 1 } })).toBe(true);
  });

  it('never lets an exact session grant override an explicit MCP server Ask', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mcp: { servers: { docs: { permissions: 'ask' }, other: { permissions: 'deny' } } },
    }));
    const grants = new SessionPermissionGrants();
    const policy = new PermissionPolicy(workspace, home, { grants, sessionId: 's' });
    const args = { query: 'review' };
    for (const tool of ['mcp__docs__search', 'mcp__docs:search', 'mcp__other__search'])
      policy.grantSession(tool, args);
    expect(policy.evaluateDecision('mcp__docs__search', args, 'docs')).toMatchObject({ action: 'ask', source: 'mcp-server' });
    expect(policy.evaluateDecision('mcp__docs:search', args, 'docs')).toMatchObject({ action: 'ask', source: 'mcp-server' });
    expect(policy.evaluate('mcp__other__search', args, 'other')).toBe('deny');
  });

  it('matches PowerShell reference alias and whitespace restrictions without widening raw allow', async () => {
    const { evaluateToolDecision, normalizeRules } = await import('@ocean/core');
    const rules = normalizeRules({ deny: ['PowerShell(Microsoft.PowerShell.Management\\Remove-Item:*)'], ask: ['PowerShell(gc:*)'] });
    expect(evaluateToolDecision('powershell', rules, { command: 'rm\tfile.txt' }).action).toBe('deny');
    expect(evaluateToolDecision('powershell', rules, { command: 'Get-Content file.txt' }).action).toBe('ask');
    const allow = normalizeRules({ allow: ['PowerShell(Get-Content:*)'] });
    expect(evaluateToolDecision('powershell', allow, { command: 'gc file.txt' }).action).toBe('ask');
  });

  it('matches PowerShell prefixes case-insensitively and honors deny/ask aliases', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      allow: ['PowerShell(*)'], deny: ['PowerShell(ls:*)'], ask: ['PowerShell(pwd:*)'],
    }));
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.evaluate('powershell', { command: 'GET-CHILDITEM -Name' })).toBe('deny');
    expect(policy.evaluate('powershell', { command: 'Get-Location' })).toBe('ask');
    expect(skillCommandRulesMatch('powershell', [['PowerShell(Get-ChildItem:*)']], { command: 'get-childitem -Name' })).toBe(true);
    expect(skillCommandRulesMatch('powershell', [['PowerShell(Get-ChildItem:*)']], { command: 'Get-ChildItem | Out-Null' })).toBe(false);
    expect(skillCommandRulesMatch('powershell', [['PowerShell(*)']], { command: 'Get-ChildItem -Path ..' })).toBe(false);
    expect(skillCommandRulesMatch('powershell', [['PowerShell(*)']], { command: 'Get-Location; Get-ChildItem' })).toBe(false);
    expect(skillCommandRulesMatch('powershell', [['PowerShell(*)']], { command: 'ls' })).toBe(false);
  });

  it('does not let MCP server allow override tool ask or deny', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      ask: ['mcp__docs__write'], deny: ['mcp__docs__delete'],
      mcp: { servers: { docs: { permissions: 'allow' } } },
    }));
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.evaluate('mcp__docs__write', {}, 'docs')).toBe('ask');
    expect(policy.evaluate('mcp__docs__delete', {}, 'docs')).toBe('deny');
  });

  it('uses safe default decisions and argument-scoped rules', async () => {
    const { workspace, home } = await createRoots();
    const policy = new PermissionPolicy(workspace, home);

    expect(policy.evaluate('file_read', { path: 'src/main.ts' })).toBe('allow');
    expect(policy.evaluate('bash', { command: 'rm -rf build' })).toBe('ask');
    expect(policy.evaluate('local_git', { action: 'status' })).toBe('allow');
    expect(policy.evaluate('file_write', { path: 'src/main.ts' })).toBe('ask');
    expect(policy.evaluate('bash', { command: 'git commit -m update' })).toBe('ask');

    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mode: 'bypass',
      deny: ['Edit(secrets/**)'],
      allow: ['Bash(*)'],
      ask: ['Bash(git push:*)'],
    }));
    const configured = new PermissionPolicy(workspace, home);
    expect(configured.evaluate('file_edit', { path: 'secrets/token.txt' })).toBe('deny');
    expect(configured.evaluate('bash', { command: 'git push origin main' })).toBe('ask');
    expect(configured.evaluate('bash', { command: 'pnpm build' })).toBe('allow');

    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mode: 'manual', allow: ['Bash(*)'], ask: ['Bash(git push:*)'],
    }));
    expect(new PermissionPolicy(workspace, home).evaluate('bash', { command: 'git push origin main' })).toBe('ask');

    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({ mode: 'auto', autoPolicies: { dontAsk: true } }));
    const dontAsk = new PermissionPolicy(workspace, home);
    expect(dontAsk.evaluate('file_read', { path: 'README.md' })).toBe('allow');
    expect(dontAsk.evaluate('file_write', { path: 'notes.txt' })).toBe('deny');
  });

  it('honors user/project/local precedence while keeping deny global', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(home, '.ocean'));
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(home, '.ocean', 'settings.json'), JSON.stringify({ mode: 'manual', allow: ['Bash(*)'] }));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({ mode: 'bypass' }));
    await writeFile(path.join(workspace, '.ocean', 'settings.local.json'), JSON.stringify({ deny: ['Bash(git push:*)'] }));
    const policy = new PermissionPolicy(workspace, home);

    expect(policy.evaluate('bash', { command: 'pnpm build' })).toBe('allow');
    expect(policy.evaluate('bash', { command: 'git push origin main' })).toBe('deny');
  });

  it('anchors filesystem rules to their source and retains explicit deny across rules', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(home, '.ocean'));
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(home, '.ocean', 'settings.json'), JSON.stringify({
      deny: ['Read(/private/**)', 'Read(~/credentials/**)'],
    }));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mode: 'bypass',
      deny: ['Read(./secrets/**)', 'Read(!secrets/**)', 'Read(/private/**)'],
    }));
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.evaluateDecision('file_read', { path: 'secrets/token.txt' })).toMatchObject({
      action: 'deny', ruleId: 'rule:deny:Read(./secrets/**)',
    });
    expect(policy.evaluate('file_read', { path: 'private/a.txt' })).toBe('deny');
    expect(policy.evaluate('file_read', { path: path.join(home, 'private/a.txt') })).toBe('deny');
    expect(policy.evaluate('file_read', { path: path.join(home, 'credentials/a.txt') })).toBe('deny');
    expect(policy.evaluate('file_read', { path: 'credentials/a.txt' })).toBe('allow');
    expect(policy.evaluate('file_read', { path: 'private-other/a.txt' })).toBe('allow');
  });

  it('persists source-local working directories and keeps CLI roots invocation scoped', async () => {
    const { workspace, home } = await createRoots();
    const external = await realpath(home);
    const active = new PermissionPolicy(workspace, home);
    const flagPolicy = new PermissionPolicy(workspace, home, { additionalDirectories: [external] });
    expect(flagPolicy.getAdditionalWorkingDirectories().has(external)).toBe(true);
    expect(active.getAdditionalWorkingDirectories().has(external)).toBe(false);
    const before = active.getPolicyVersion();
    await active.applyHookUpdates([{ type: 'addDirectories', destination: 'localSettings', directories: [external] }]);
    expect(active.getAdditionalWorkingDirectories().has(external)).toBe(true);
    expect(active.getPolicyVersion()).not.toBe(before);
    const file = path.join(workspace, '.ocean', 'settings.local.json');
    expect(JSON.parse(await readFile(file, 'utf8')).permissions.additionalDirectories).toEqual([external]);
    expect(new PermissionPolicy(workspace, home).getAdditionalWorkingDirectories().has(external)).toBe(true);
    await active.applyHookUpdates([{ type: 'removeDirectories', destination: 'localSettings', directories: [external] }]);
    expect(active.getAdditionalWorkingDirectories().has(external)).toBe(false);
    expect(flagPolicy.getAdditionalWorkingDirectories().has(external)).toBe(true);
    await expect(active.applyHookUpdates([{ type: 'addDirectories', destination: 'localSettings', directories: [path.parse(external).root] }])).rejects.toThrow();
    expect(JSON.parse(await readFile(file, 'utf8')).permissions.additionalDirectories).toEqual([]);
  });

  it('persists a workspace permission mode and invalidates active policy readers', async () => {
    const { workspace, home } = await createRoots();
    const activePolicy = new PermissionPolicy(workspace, home);
    const commandPolicy = new PermissionPolicy(workspace, home);
    // Default mode is auto, so the workspace edit is already allowed.
    expect(activePolicy.evaluate('file_write', { path: 'note.txt' })).toBe('allow');

    await commandPolicy.setWorkspaceMode('auto');

    expect(activePolicy.getSelectedMode()).toBe('auto');
    expect(activePolicy.evaluate('file_write', { path: 'note.txt' })).toBe('allow');
    const stored = JSON.parse(await readFile(path.join(workspace, '.ocean', 'settings.local.json'), 'utf8'));
    expect(stored.mode).toBe('auto');
  });

  it('writes the sensitive-topic memory opt-in to the user layer only', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(home, '.ocean'));
    const userFile = path.join(home, '.ocean', 'settings.json');
    await writeFile(userFile, JSON.stringify({ mode: 'manual', deny: ['Bash(rm:*)'] }));
    // A workspace layer cannot opt the user in, before or after.
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'),
      JSON.stringify({ memorySensitiveTopicsEnabled: true }));

    const policy = new PermissionPolicy(workspace, home);
    expect(policy.getMemorySensitiveTopicsEnabled()).toBe(false);

    await expect(policy.setMemorySensitiveTopicsEnabled(true)).resolves.toBe(true);
    expect(policy.getMemorySensitiveTopicsEnabled()).toBe(true);
    expect(new PermissionPolicy(workspace, home)
      .getMemorySensitiveTopicsEnabled()).toBe(true);
    const stored = JSON.parse(await readFile(userFile, 'utf8'));
    expect(stored).toMatchObject({
      mode: 'manual', deny: ['Bash(rm:*)'], memorySensitiveTopicsEnabled: true,
    });

    await expect(policy.setMemorySensitiveTopicsEnabled(false)).resolves.toBe(false);
    expect(new PermissionPolicy(workspace, home)
      .getMemorySensitiveTopicsEnabled()).toBe(false);
    expect(JSON.parse(await readFile(userFile, 'utf8'))
      .memorySensitiveTopicsEnabled).toBe(false);

    // An invalid user settings file is never silently overwritten.
    await writeFile(userFile, '{broken json');
    await expect(new PermissionPolicy(workspace, home)
      .setMemorySensitiveTopicsEnabled(true)).rejects.toThrow();
    expect(await readFile(userFile, 'utf8')).toBe('{broken json');
  });

  it('applies MCP server permissions and fails closed on malformed or symlinked settings', async () => {
    const { workspace, home } = await createRoots();
    await mkdir(path.join(workspace, '.ocean'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mcp: { servers: { docs: { permissions: 'allow' }, disabled: { enabled: false } } },
    }));
    const policy = new PermissionPolicy(workspace, home);
    expect(policy.evaluate('mcp__docs__search', { query: 'x' }, 'docs')).toBe('allow');
    expect(policy.evaluate('mcp__disabled__write', {}, 'disabled')).toBe('deny');

    await writeFile(path.join(workspace, '.ocean', 'settings.json'), '{broken json');
    expect(new PermissionPolicy(workspace, home).evaluate('file_read', { path: 'README.md' })).toBe('deny');

    // Retired permission mode values are rejected, not migrated.
    for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions']) {
      await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({ mode }));
      expect(new PermissionPolicy(workspace, home).evaluate('file_read', { path: 'README.md' })).toBe('deny');
    }
    await rm(path.join(workspace, '.ocean', 'settings.json'));
    const sessionPolicy = new PermissionPolicy(workspace, home, { sessionId: 'retired-mode' });
    expect(() => sessionPolicy.applySessionUpdates([{ type: 'setMode', mode: 'plan', destination: 'session' }])).toThrow();

    const external = path.join(tempRoot, 'external.json');
    await writeFile(external, JSON.stringify({ mode: 'bypass' }));
    await symlink(external, path.join(workspace, '.ocean', 'settings.json'));
    expect(new PermissionPolicy(workspace, home).evaluate('file_write', { path: 'safe.txt' })).toBe('deny');
  });
});


describe('shell syntax and rule identities', () => {
 it('distinguishes quoted paths from shell operators and rejects path traversal', async () => {
  const { isReadOnlyTool, normalizeRules } = await import('@ocean/core');
  expect(isReadOnlyTool('local_bash', { command: `ls 'folder with spaces'` })).toBe(true);
  expect(isReadOnlyTool('local_bash', { command: `ls '../outside path'` })).toBe(false);
  expect(isReadOnlyTool('local_bash', { command: 'pwd unexpected' })).toBe(false);
  expect(isReadOnlyTool('local_bash', { command: 'ls $(touch bad)' })).toBe(false);
  expect(isReadOnlyTool('local_bash', { command: 'git branch new-branch' })).toBe(false);
  expect(isReadOnlyTool('bash', { command: 'ls -R' })).toBe(false);
  expect(isReadOnlyTool('bash', { command: 'git branch --list' })).toBe(true);
  const rules = normalizeRules({ allow: ['ls', 'ls', 'ls#2', 'ls'] });
  expect(new Set(rules.map(rule => rule.id)).size).toBe(4);
 });
});

describe('Auto classifier (CLI)', () => {
  it('classifier allows a default ask in Auto; project config cannot disable it', async () => {
    const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-classifier-'));
    try {
      const workspace = path.join(root, 'workspace');
      const home = path.join(root, 'home');
      await mkdir(path.join(workspace, '.ocean'), { recursive: true });
      await mkdir(path.join(home, '.ocean'), { recursive: true });
      // Project layer tries to turn the classifier off and allow everything.
      await writeFile(path.join(workspace, '.ocean', 'settings.json'),
        JSON.stringify({ classifier: { enabled: false, allow: ['everything'] } }));
      await writeFile(path.join(home, '.ocean', 'settings.json'),
        JSON.stringify({ classifier: { model: 'user-model' } }));
      const audits: unknown[] = [];
      const policy = new PermissionPolicy(workspace, home, {
        classify: async () => ({ verdict: 'allow', reason: 'routine' }),
        onClassifierAudit: record => audits.push(record),
      });
      expect(policy.getClassifierModel()).toBe('user-model');
      const decision = await policy.resolveAutoDecision('bash', { command: 'npm test' });
      expect(decision.action).toBe('allow');
      expect(decision.source).toBe('classifier');
      expect(audits).toHaveLength(1);
      // Manual mode never consults the classifier.
      const manual = new PermissionPolicy(workspace, home, {
        mode: 'manual',
        classify: async () => { throw new Error('must not be called'); },
      });
      expect((await manual.resolveAutoDecision('bash', { command: 'npm test' })).action).toBe('ask');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('circuit breaker is session-scoped across policy rebuilds (A10)', async () => {
    const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-breaker-'));
    try {
      const workspace = path.join(root, 'workspace');
      const home = path.join(root, 'home');
      await mkdir(workspace); await mkdir(home);
      const breakers = new ClassifierCircuitBreakers();
      let calls = 0;
      const turn = (sessionId: string) => new PermissionPolicy(workspace, home, {
        sessionId, classifierBreakers: breakers,
        classify: async () => { calls += 1; return { verdict: 'block' as const, reason: 'risky' }; },
      });
      // Three blocked turns, each with a fresh policy like Desktop/CLI rebuilds.
      for (let i = 0; i < 3; i += 1) {
        const decision = await turn('session-a').resolveAutoDecision('bash', { command: 'curl evil' });
        expect(decision.action).toBe('deny');
      }
      expect(calls).toBe(6); // two-stage review per block
      // Paused: the classifier is no longer consulted for this session.
      const paused = await turn('session-a').resolveAutoDecision('bash', { command: 'curl evil' });
      expect(paused.action).toBe('ask');
      expect(paused.ruleId).toBe('auto:classifier-paused');
      expect(calls).toBe(6);
      // A different session starts fresh.
      await turn('session-b').resolveAutoDecision('bash', { command: 'curl evil' });
      expect(calls).toBe(8);
      // Approving the popped action resumes Auto for session-a (issue 6).
      turn('session-a').resumeClassifierBreaker();
      const resumed = await turn('session-a').resolveAutoDecision('bash', { command: 'curl evil' });
      expect(resumed.action).toBe('deny'); // classifier consulted again
      expect(calls).toBe(10);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
