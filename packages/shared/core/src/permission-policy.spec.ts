import { describe, expect, it } from 'vitest';
import {
  evaluateToolDecision,
  normalizeRules,
  parsePermissionSettings,
  parsePermissionSettingsUpdate,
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

  it('strips auto and bypass modes from workspace-controlled layers', () => {
    expect(stripWorkspaceEscalation({ mode: 'bypass' }).mode).toBeUndefined();
    expect(stripWorkspaceEscalation({ mode: 'auto' }).mode).toBeUndefined();
    expect(stripWorkspaceEscalation({ mode: 'manual' }).mode).toBe('manual');
    expect(stripWorkspaceEscalation({ permissions: { defaultMode: 'bypass' } })
      .permissions?.defaultMode).toBeUndefined();
  });

});

describe('Life memory tool grant (A5)', () => {
  it('allows list/save/forget without prompting in manual and auto', () => {
    for (const mode of ['manual', 'auto'] as const) {
      for (const action of ['list', 'save', 'forget']) {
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
    // Planning: list stays readable, save/forget are blocked.
    expect(evaluateToolDecision('memory', [], { action: 'list' }, 'auto', 'unversioned', undefined,
      { planning: true }).action).toBe('allow');
    expect(evaluateToolDecision('memory', [], { action: 'save' }, 'auto', 'unversioned', undefined,
      { planning: true }).action).toBe('deny');
  });

  it('does not grant unknown actions', () => {
    expect(evaluateToolDecision('memory', [], { action: 'wipe' }, 'manual').action).toBe('ask');
    expect(evaluateToolDecision('memory', [], {}, 'manual').action).toBe('ask');
  });
});
