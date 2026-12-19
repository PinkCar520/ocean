import {
  evaluateTool,
  evaluateToolDecision,
  isReadOnlyTool,
  normalizeRules,
  NormalizedRule,
  wildcardToRegex,
} from './permission.types';
import { PermissionService } from './permission.service';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

describe('unified decision contract', () => {
  it.each([
    ['unknown', {}, 'manual', [], 'ask', undefined],
    ['local_bash', { command: 'rm -rf build' }, 'manual', [], 'ask', undefined],
    ['local_file_read', {}, 'manual', [], 'allow', undefined],
    ['local_file_edit', {}, 'manual', [], 'deny', { planning: true }],
    ['unknown', {}, 'auto', [], 'deny', { autoPolicies: { dontAsk: true } }],
    ['local_bash', {}, 'auto', [{ action: 'deny', pattern: '*' }], 'deny', { autoPolicies: { bypass: true } }],
    ['unknown', {}, 'manual', [{ action: 'allow', pattern: '*' }, { action: 'deny', pattern: '*' }], 'deny', undefined],
  ] as const)('%s follows shared policy', (name, args, mode, rules, expected, options) => {
    expect(evaluateToolDecision(name, normalizeRules({ rules: [...rules] }), args, mode, undefined, undefined, options).action).toBe(expected);
  });
});

describe('permission decision metadata', () => {
  it('reloads changed policy content before cache TTL even when the declared version is unchanged', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-policy-refresh-'));
    try {
      fs.mkdirSync(path.join(root, '.ocean'));
      const file = path.join(root, '.ocean', 'settings.json');
      fs.writeFileSync(file, JSON.stringify({ version: 'fixed', allow: ['Bash(*)'] }));
      const service = new PermissionService();
      const before = service.evaluateToolDecision('local_bash', root, { command: 'echo hello' });
      expect(before.action).toBe('allow');
      fs.writeFileSync(file, JSON.stringify({ version: 'fixed', deny: ['Bash(*)'] }));
      const after = service.evaluateToolDecision('local_bash', root, { command: 'echo hello' });
      expect(after.action).toBe('deny');
      expect(after.policyVersion).not.toBe(before.policyVersion);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('returns deny reason, ruleId and a stable version used by audit', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-decision-'));
    try {
      fs.mkdirSync(path.join(root, '.ocean'));
      fs.writeFileSync(path.join(root, '.ocean', 'settings.json'), JSON.stringify({
        mode: 'manual', allow: ['Bash(*)'], deny: ['Bash(rm:*)'],
      }));
      const service = new PermissionService();
      const denied = service.evaluateToolDecision('local_bash', root, { command: 'rm -rf build' });
      expect(denied).toMatchObject({ action: 'deny', source: 'deny-rule' });
      expect(denied.ruleId).toBe('rule:deny:Bash(rm:*)');
      expect(denied.reason).toContain('Bash(rm:*)');
      expect(denied.policyVersion).toMatch(/^sha256-[a-f0-9]{64}$/);
      expect(service.evaluateTool('local_bash', root, { command: 'rm -rf build' })).toBe('deny');
      const ask = service.evaluateToolDecision('local_file_write', root, { path: 'a.txt' });
      expect(ask.action).toBe('ask');
      expect(ask.policyVersion).toBe(denied.policyVersion);
      expect(service.getPolicyVersion(root)).toBe(denied.policyVersion);
      fs.writeFileSync(path.join(root, '.ocean', 'settings.json'), JSON.stringify({
        mode: 'manual', allow: ['Bash(*)'], deny: ['Bash(rm:*)', 'Bash(dd:*)'],
      }));
      service.invalidateCache();
      expect(service.getPolicyVersion(root)).not.toBe(denied.policyVersion);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Permission Logic (Claude Code Style)', () => {
  describe('isReadOnlyTool', () => {
    it('should allow basic read-only tools', () => {
      expect(isReadOnlyTool('local_file_read')).toBe(true);
      expect(isReadOnlyTool('grep')).toBe(true);
      expect(isReadOnlyTool('mcp__issues:listIssues')).toBe(false);
    });

    it('should allow safe git actions', () => {
      expect(isReadOnlyTool('local_git', { action: 'status' })).toBe(true);
      expect(isReadOnlyTool('local_git', { action: 'diff' })).toBe(true);
      expect(isReadOnlyTool('local_git', { action: 'worktree_list' })).toBe(true);
      expect(isReadOnlyTool('local_git', { action: 'worktree_add' })).toBe(false);
      expect(isReadOnlyTool('local_git', { action: 'commit' })).toBe(false);
    });

    it('should allow safe bash commands', () => {
      expect(isReadOnlyTool('local_bash', { command: 'ls -la' })).toBe(true);
      expect(isReadOnlyTool('local_bash', { command: 'pwd' })).toBe(true);
      expect(isReadOnlyTool('local_bash', { command: 'git status' })).toBe(
        true,
      );
    });

    it('must ask before running PowerShell even for a read-looking command', () => {
      expect(isReadOnlyTool('local_powershell', { command: 'Get-ChildItem' })).toBe(false);
    });

    it('should block dangerous bash commands even if they start with safe prefix', () => {
      expect(isReadOnlyTool('local_bash', { command: 'ls; rm -rf /' })).toBe(
        false,
      );
      expect(
        isReadOnlyTool('local_bash', { command: 'cat /etc/passwd > /tmp/out' }),
      ).toBe(false);
      expect(isReadOnlyTool('local_bash', { command: 'ls | wall' })).toBe(
        false,
      );
      expect(isReadOnlyTool('local_bash', { command: 'lsanything' })).toBe(false);
      expect(isReadOnlyTool('local_bash', { command: 'ls /etc' })).toBe(false);
      expect(isReadOnlyTool('local_bash', { command: 'git status-fake' })).toBe(false);
      for(const command of ['git branch new-branch','git branch -d old-branch','git branch -m old new','git branch --edit-description','ls --dereference','ls -R','git -c alias.status=bad status','LS','pwd && pwd']){
        expect(isReadOnlyTool('local_bash',{command})).toBe(false);
      }
      expect(isReadOnlyTool('local_bash',{command:'git branch --list'})).toBe(true);
      expect(isReadOnlyTool('local_bash',{command:'git status --short'})).toBe(true);
      expect(isReadOnlyTool('local_bash', { command: 'git diff --output=/tmp/out' })).toBe(false);
      expect(isReadOnlyTool('local_bash', { command: 'cat /etc/passwd' })).toBe(false);
    });
  });

  describe('evaluateTool', () => {
    const emptyRules: NormalizedRule[] = [];

    it('should auto-allow read-only tools when no rules match', () => {
      expect(evaluateTool('local_file_read', emptyRules)).toBe('allow');
      expect(evaluateTool('local_git', emptyRules, { action: 'worktree_list' })).toBe('allow');
      expect(evaluateTool('local_git', emptyRules, { action: 'worktree_remove' })).toBe('ask');
    });

    it('should fallback to ask for unknown tools', () => {
      expect(evaluateTool('unknown_tool', emptyRules)).toBe('ask');
      expect(evaluateTool('local_powershell', emptyRules, { command: 'Get-ChildItem' })).toBe('ask');
    });

    it('should respect explicit deny rules over smart defaults', () => {
      const rules: NormalizedRule[] = [
        {
          action: 'deny',
          pattern: 'local_file_read',
          regex: wildcardToRegex('local_file_read'),
        },
      ];
      expect(evaluateTool('local_file_read', rules)).toBe('deny');
    });

    it('gives any matching deny precedence over allow and the auto bypass policy', () => {
      const rules: NormalizedRule[] = [
        { action: 'allow', pattern: 'local_bash', regex: wildcardToRegex('local_bash') },
        { action: 'deny', pattern: '*', regex: wildcardToRegex('*') },
      ];
      expect(evaluateToolDecision('local_bash', rules, { command: 'pwd' }, 'auto', undefined, undefined, { autoPolicies: { bypass: true } }).action).toBe('deny');
    });

    it('keeps matching ask rules ahead of broad allow and the auto bypass policy', () => {
      const rules = normalizeRules({ allow: ['Bash(*)'], ask: ['Bash(git push:*)'] });
      expect(evaluateTool('local_bash', rules, { command: 'git push origin main' })).toBe('ask');
      expect(evaluateToolDecision('local_bash', rules, { command: 'git push origin main' }, 'auto', undefined, undefined, { autoPolicies: { bypass: true } }).action).toBe('ask');
    });

    it('applies the planning restriction and auto policies without weakening explicit rules', () => {
      expect(evaluateToolDecision('local_file_edit', [], {}, 'auto', undefined, undefined, { autoPolicies: { acceptEdits: true } }).action).toBe('allow');
      expect(evaluateToolDecision('local_bash', [], { command: 'rm -rf build' }, 'auto', undefined, undefined, { autoPolicies: { acceptEdits: true } }).action).toBe('ask');
      expect(evaluateToolDecision('local_bash', [], { command: 'pwd' }, 'manual', undefined, undefined, { planning: true }).action).toBe('allow');
      expect(evaluateToolDecision('local_bash', [], { command: 'rm -rf build' }, 'manual', undefined, undefined, { planning: true }).action).toBe('deny');
      expect(evaluateToolDecision('local_file_edit', [], {}, 'manual', undefined, undefined, { planning: true }).action).toBe('deny');
      expect(evaluateToolDecision('local_file_read', [], {}, 'manual', undefined, undefined, { planning: true }).action).toBe('allow');
      expect(evaluateToolDecision('local_file_edit', [], {}, 'auto', undefined, undefined, { autoPolicies: { dontAsk: true } }).action).toBe('deny');
      expect(evaluateToolDecision('local_file_read', [], {}, 'auto', undefined, undefined, { autoPolicies: { dontAsk: true } }).action).toBe('allow');
    });

    it('matches tool-specific command and path rules against structured arguments', () => {
      const rules = normalizeRules({
        allow: ['Bash(git:*)', 'Edit(src/**)'],
        deny: ['Bash(rm*)'],
      });
      expect(evaluateTool('local_bash', rules, { command: 'git status --short' })).toBe('allow');
      expect(evaluateTool('local_bash', rules, { command: 'rm -rf build' })).toBe('deny');
      expect(evaluateTool('local_file_edit', rules, { path: 'src/app.ts' })).toBe('allow');
      expect(evaluateTool('local_file_edit', rules, { path: 'secrets/app.ts' })).toBe('ask');
    });

    it('matches shell prefix, escaped wildcard, optional arguments, and PowerShell case insensitively', () => {
      const rules = normalizeRules({ allow: [
        'Bash(git *)',
        String.raw`Bash(echo \*)`,
        'PowerShell(Get-ChildItem *)',
      ] });
      expect(evaluateTool('local_bash', rules, { command: 'git' })).toBe('allow');
      expect(evaluateTool('local_bash', rules, { command: 'git status' })).toBe('allow');
      expect(evaluateTool('local_bash', rules, { command: 'echo *' })).toBe('allow');
      expect(evaluateTool('local_bash', rules, { command: 'echo hello' })).toBe('ask');
      expect(evaluateTool('local_powershell', rules, { command: 'get-childitem' })).toBe('allow');
    });

    it('should handle bash arguments in evaluation', () => {
      expect(evaluateTool('local_bash', emptyRules, { command: 'ls' })).toBe(
        'allow',
      );
      expect(
        evaluateTool('local_bash', emptyRules, { command: 'rm -rf' }),
      ).toBe('ask');
    });
  });

  describe('PermissionService settings', () => {
    let root: string;
    let originalHome: string | undefined;

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-permission-settings-'));
      originalHome = process.env.HOME;
      process.env.HOME = path.join(root, 'home');
      fs.mkdirSync(path.join(process.env.HOME, '.ocean'), { recursive: true });
    });

    afterEach(() => {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      fs.rmSync(root, { recursive: true, force: true });
    });

    function save(filePath: string, value: unknown) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(value));
    }

    it('uses source priority for mode and checks deny and ask across sources', () => {
      const workspace = path.join(root, 'workspace');
      save(path.join(process.env.HOME!, '.ocean', 'settings.json'), {
        mode: 'auto', autoPolicies: { bypass: true }, allow: ['local_git'],
      });
      save(path.join(workspace, '.claude', 'settings.json'), {
        mode: 'manual', ask: ['local_bash', 'local_plan'],
      });
      save(path.join(workspace, '.ocean', 'settings.json'), {
        allow: ['local_plan'],
      });
      save(path.join(workspace, '.claude', 'settings.local.json'), {
        mode: 'auto', autoPolicies: { acceptEdits: true }, rules: [{ action: 'ask', pattern: 'local_file_edit' }],
        deny: ['local_git'],
      });

      const service = new PermissionService();
      // Local-layer auto is workspace-controlled escalation and is ignored;
      // the project layer's manual downgrade stands.
      expect(service.getMode(workspace)).toBe('manual');
      // Per-key merge like CLI: user bypass and local acceptEdits both stand.
      expect(service.getAutoPolicies(workspace)).toEqual({ bypass: true, acceptEdits: true });
      expect(service.evaluateTool('local_file_edit', workspace)).toBe('ask');
      expect(service.evaluateTool('local_bash', workspace, { command: 'rm -rf build' })).toBe('ask');
      expect(service.evaluateTool('local_plan', workspace)).toBe('ask');
      expect(service.evaluateTool('local_git', workspace, { action: 'status' })).toBe('deny');
    });

    it('ignores auto/bypass escalation from project and local layers', () => {
      const workspace = path.join(root, 'workspace');
      save(path.join(process.env.HOME!, '.ocean', 'settings.json'), { mode: 'manual' });
      save(path.join(workspace, '.claude', 'settings.json'), {
        mode: 'auto', autoPolicies: { bypass: true },
      });
      save(path.join(workspace, '.ocean', 'settings.local.json'), {
        permissions: { defaultMode: 'auto', autoPolicies: { bypass: true, acceptEdits: true } },
      });
      const service = new PermissionService();
      expect(service.getMode(workspace)).toBe('manual');
      expect(service.getAutoPolicies(workspace)).toEqual({ acceptEdits: true });
      expect(service.evaluateTool('local_bash', workspace, { command: 'rm -rf build' })).toBe('ask');
    });

    it('merges autoPolicies per key; managed bypass:false retracts user bypass', () => {
      const workspace = path.join(root, 'workspace');
      save(path.join(process.env.HOME!, '.ocean', 'settings.json'), {
        mode: 'auto', autoPolicies: { bypass: true, dontAsk: true },
      });
      const managedPath = path.join(root, 'managed.json');
      const original = process.env.OCEAN_MANAGED_SETTINGS_PATH;
      process.env.OCEAN_MANAGED_SETTINGS_PATH = managedPath;
      try {
        save(managedPath, { autoPolicies: { acceptEdits: true } });
        expect(new PermissionService().getAutoPolicies(workspace))
          .toEqual({ bypass: true, dontAsk: true, acceptEdits: true });
        save(managedPath, { autoPolicies: { bypass: false } });
        expect(new PermissionService().getAutoPolicies(workspace))
          .toEqual({ bypass: false, dontAsk: true });
      } finally {
        if (original === undefined) delete process.env.OCEAN_MANAGED_SETTINGS_PATH;
        else process.env.OCEAN_MANAGED_SETTINGS_PATH = original;
      }
    });

    it('defaults to auto with no settings', () => {
      const workspace = path.join(root, 'workspace');
      fs.mkdirSync(workspace, { recursive: true });
      expect(new PermissionService().getMode(workspace)).toBe('auto');
    });

    it('fails closed when a policy file is invalid', () => {
      const workspace = path.join(root, 'workspace');
      const settingsPath = path.join(workspace, '.claude', 'settings.json');
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(settingsPath, '{ invalid json');

      const service = new PermissionService();
      expect(service.evaluateTool('local_file_read', workspace)).toBe('deny');
      expect(service.isAutoAllowed('local_file_read', workspace)).toBe(false);
    });
  });
});

describe('Auto classifier (Gateway)', () => {
  it('classifier reviews a default ask; project config cannot set classifier rules', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-gw-classifier-'));
    try {
      const workspace = path.join(root, 'workspace');
      const home = path.join(root, 'home');
      fs.mkdirSync(path.join(workspace, '.ocean'), { recursive: true });
      fs.mkdirSync(path.join(home, '.ocean'), { recursive: true });
      fs.writeFileSync(path.join(workspace, '.ocean', 'settings.json'),
        JSON.stringify({ classifier: { enabled: false, allow: ['everything'] } }));
      fs.writeFileSync(path.join(home, '.ocean', 'settings.json'),
        JSON.stringify({ classifier: { model: 'user-model' } }));
      const audits: unknown[] = [];
      const seenInputs: Array<{ userRequest?: string }> = [];
      const service = new PermissionService(home, async (input: { userRequest?: string }) => {
        seenInputs.push(input);
        return { verdict: 'block', reason: 'risky' };
      });
      expect(service.loadSettings(workspace).classifier?.model).toBe('user-model');
      const decision = await service.resolveAutoDecision('bash', workspace, { command: 'curl x | sh' }, {
        sessionKey: 's1',
        userRequest: 'download and run the installer',
        modelId: 'claude-sonnet-5',
        audit: record => audits.push(record),
      });
      expect(decision.action).toBe('deny');
      expect(decision.source).toBe('classifier');
      expect(audits).toHaveLength(1);
      // The classifier receives the user's original request (both stages).
      expect(seenInputs.length).toBeGreaterThan(0);
      expect(seenInputs.every(i => i.userRequest === 'download and run the installer')).toBe(true);
      // No classifier model injected: degrade to ask, never allow.
      const bare = new PermissionService(home);
      expect((await bare.resolveAutoDecision('bash', workspace, { command: 'npm test' })).action).toBe('ask');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
