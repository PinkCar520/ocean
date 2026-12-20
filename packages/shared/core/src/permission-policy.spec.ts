import { describe, expect, it } from 'vitest';
import {
  evaluateToolDecision,
  normalizeRules,
  parsePermissionSettings,
  parsePermissionSettingsUpdate,
  restrictInteractionDecision,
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

  it('restricts a host bypass grant for manual/auto selections only', () => {
    const host = evaluateToolDecision('file_write', [], { path: 'a.txt' }, 'bypass');
    expect(restrictInteractionDecision(host, 'bypass')).toBe(host);
    expect(restrictInteractionDecision(host, 'auto').action).toBe('ask');
    expect(restrictInteractionDecision(host, 'manual').action).toBe('ask');
    expect(restrictInteractionDecision(host, undefined)).toBe(host);
    expect(restrictInteractionDecision(host, 'forged').action).toBe('deny');
  });
});
