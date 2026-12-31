import { describe, expect, it } from 'vitest';
import {
  evaluateToolDecision,
  normalizeRules,
  parsePermissionSettings,
  parsePermissionSettingsUpdate,
  preciseAllowRulePattern,
  isArgsHashRulePattern,
  stripWorkspaceEscalation,
} from './permission-policy.js';

describe('Bypass permission tier', () => {
  it('allows by default with the mode:bypass rule id', () => {
    const decision = evaluateToolDecision('file_write', [], { path: 'a.txt' }, 'bypass');
    expect(decision).toMatchObject({ action: 'allow', source: 'mode', ruleId: 'mode:bypass' });
  });

  it('keeps deny rules, ask rules and planning ahead of the tier', () => {
    const rules = normalizeRules({ deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'] });
    expect(evaluateToolDecision('bash', rules, { command: 'rm -rf build' }, 'bypass').action).toBe('deny');
    expect(evaluateToolDecision('bash', rules, { command: 'git push origin main' }, 'bypass').action).toBe('ask');
    expect(evaluateToolDecision('file_write', [], { path: 'a.txt' }, 'bypass', 'unversioned', undefined,
      { planning: true }).action).toBe('deny');
    expect(evaluateToolDecision('ExitPlanMode', [], {}, 'bypass').action).toBe('ask');
  });

  it('rejects the retired autoPolicies.bypass switch instead of reading it', () => {
    expect(parsePermissionSettings({ mode: 'auto', autoPolicies: { bypass: true } })).toBeNull();
    expect(parsePermissionSettings({ permissions: { autoPolicies: { bypass: false } } })).toBeNull();
    expect(parsePermissionSettings({ mode: 'bypass' })).toMatchObject({ mode: 'bypass' });
    expect(() => parsePermissionSettingsUpdate(
      { destination: 'session', type: 'setAutoPolicy', policy: 'bypass', enabled: true },
    )).toThrow();
    expect(parsePermissionSettingsUpdate(
      { destination: 'userSettings', type: 'setMode', mode: 'bypass' },
    )).toMatchObject({ type: 'setMode', mode: 'bypass' });
  });

  it('validates rewind checkpoint settings and strips them from workspace layers', () => {
    expect(parsePermissionSettings({
      fileCheckpointingEnabled: false, cleanupPeriodDays: 7,
    })).toMatchObject({ fileCheckpointingEnabled: false, cleanupPeriodDays: 7 });
    expect(parsePermissionSettings({ cleanupPeriodDays: -1 })).toBeNull();
    expect(parsePermissionSettings({ cleanupPeriodDays: 1.5 })).toBeNull();
    expect(parsePermissionSettings({ fileCheckpointingEnabled: 'no' })).toBeNull();
    // A cloned repo must not disable the user's restore points.
    const stripped = stripWorkspaceEscalation({
      fileCheckpointingEnabled: false, cleanupPeriodDays: 0,
    });
    expect(stripped.fileCheckpointingEnabled).toBeUndefined();
    expect(stripped.cleanupPeriodDays).toBeUndefined();
  });

  it('validates the sensitive-topic memory switch and strips it from workspace layers', () => {
    expect(parsePermissionSettings({ memorySensitiveTopicsEnabled: true }))
      .toMatchObject({ memorySensitiveTopicsEnabled: true });
    expect(parsePermissionSettings({ memorySensitiveTopicsEnabled: 'yes' }))
      .toBeNull();
    // A cloned repo must not opt the user into sensitive-topic memory.
    expect(stripWorkspaceEscalation({ memorySensitiveTopicsEnabled: true })
      .memorySensitiveTopicsEnabled).toBeUndefined();
  });

  it('strips auto and bypass modes from workspace-controlled layers', () => {
    expect(stripWorkspaceEscalation({ mode: 'bypass' }).mode).toBeUndefined();
    expect(stripWorkspaceEscalation({ mode: 'auto' }).mode).toBeUndefined();
    expect(stripWorkspaceEscalation({ mode: 'manual' }).mode).toBe('manual');
    expect(stripWorkspaceEscalation({ permissions: { defaultMode: 'bypass' } })
      .permissions?.defaultMode).toBeUndefined();
  });

});

describe('Life memory tool grant (A5)', () => {
  it('allows list/search/save/forget without prompting in manual and auto', () => {
    for (const mode of ['manual', 'auto'] as const) {
      for (const action of ['list', 'search', 'save', 'forget']) {
        expect(evaluateToolDecision('memory', [], { action }, mode))
          .toMatchObject({ action: 'allow', ruleId: 'internal:lifeMemory' });
      }
    }
  });

  it('keeps explicit deny/ask rules and planning ahead of the grant', () => {
    const deny = normalizeRules({ deny: ['memory'] });
    expect(evaluateToolDecision('memory', deny, { action: 'save' }, 'auto').action).toBe('deny');
    const ask = normalizeRules({ ask: ['memory'] });
    expect(evaluateToolDecision('memory', ask, { action: 'save' }, 'manual').action).toBe('ask');
    // Planning: list/search stay readable, save/forget are blocked.
    expect(evaluateToolDecision('memory', [], { action: 'list' }, 'auto', 'unversioned', undefined,
      { planning: true }).action).toBe('allow');
    expect(evaluateToolDecision('memory', [], { action: 'search', query: 'x' }, 'auto', 'unversioned', undefined,
      { planning: true }).action).toBe('allow');
    expect(evaluateToolDecision('memory', [], { action: 'save' }, 'auto', 'unversioned', undefined,
      { planning: true }).action).toBe('deny');
  });

  it('does not grant unknown actions', () => {
    expect(evaluateToolDecision('memory', [], { action: 'wipe' }, 'manual').action).toBe('ask');
    expect(evaluateToolDecision('memory', [], {}, 'manual').action).toBe('ask');
  });
});

describe('precise always-allow patterns (A8)', () => {
  it('pins shell commands literally, including wildcards', () => {
    const pattern = preciseAllowRulePattern('bash', { command: 'echo *' });
    expect(pattern).toBeDefined();
    const rules = normalizeRules({ allow: [pattern!] });
    expect(evaluateToolDecision('bash', rules, { command: 'echo *' }, 'manual').action).toBe('allow');
    expect(evaluateToolDecision('bash', rules, { command: 'echo anything' }, 'manual').action).toBe('ask');
    expect(evaluateToolDecision('bash', rules, { command: 'echo * && rm -rf /' }, 'manual').action).toBe('ask');
  });

  it('pins file paths and git actions, not the whole tool', () => {
    const file = preciseAllowRulePattern('file_write', { path: 'src/a.ts', content: 'x' });
    expect(file).toBe('file_write(src/a.ts)');
    const fileRules = normalizeRules({ allow: [file!] });
    expect(evaluateToolDecision('file_write', fileRules, { path: 'src/a.ts', content: 'y' }, 'manual').action).toBe('allow');
    expect(evaluateToolDecision('file_write', fileRules, { path: 'src/b.ts', content: 'x' }, 'manual').action).toBe('ask');

    const git = preciseAllowRulePattern('local_git', { action: 'push', remote: 'origin' });
    expect(git).toBe('local_git(push)');
    const gitRules = normalizeRules({ allow: [git!] });
    expect(evaluateToolDecision('local_git', gitRules, { action: 'push', remote: 'upstream' }, 'manual').action).toBe('allow');
    expect(evaluateToolDecision('local_git', gitRules, { action: 'commit' }, 'manual').action).toBe('ask');
  });

  it('falls back to an exact argsHash pin for other tools', () => {
    const pattern = preciseAllowRulePattern('notify.send', { to: 'alice', text: 'hi' });
    expect(pattern).toMatch(/^notify\.send\(argsHash:[0-9a-f]{64}\)$/);
    expect(isArgsHashRulePattern(pattern!)).toBe(true);
    const rules = normalizeRules({ allow: [pattern!] });
    // Key order does not matter; any value change breaks the pin.
    expect(evaluateToolDecision('notify.send', rules, { text: 'hi', to: 'alice' }, 'manual').action).toBe('allow');
    expect(evaluateToolDecision('notify.send', rules, { to: 'bob', text: 'hi' }, 'manual').action).toBe('ask');
    expect(evaluateToolDecision('notify.send', rules, { to: 'alice', text: 'hi', extra: 1 }, 'manual').action).toBe('ask');
  });

  it('refuses inexpressible operations instead of widening', () => {
    expect(preciseAllowRulePattern('bad tool!', { a: 1 })).toBeUndefined();
    expect(preciseAllowRulePattern('bash', 'not-an-object')).toBeUndefined();
    // Overlong / multiline shell commands pin by hash, never by prefix.
    const long = preciseAllowRulePattern('bash', { command: `echo ${'x'.repeat(600)}` });
    expect(isArgsHashRulePattern(long!)).toBe(true);
  });
});
