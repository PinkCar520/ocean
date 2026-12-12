import { describe, expect, it } from 'vitest';
import { permissionRuleValueFromString, permissionRuleValueToString } from './permissions/permissionRuleParser.js';
import { evaluateTool, normalizeRules, parsePermissionSettings, parsePermissionSettingsUpdate } from './permission-policy.js';

describe('shared reference permission rule parser', () => {
  it('round trips command content containing parentheses and backslashes', () => {
    const value = { toolName: 'Bash', ruleContent: 'echo "(x)" \\path' };
    expect(permissionRuleValueFromString(permissionRuleValueToString(value))).toEqual(value);
    expect(permissionRuleValueFromString('Bash(echo (x))')).toEqual({ toolName: 'Bash', ruleContent: 'echo (x)' });
    expect(permissionRuleValueFromString('Read(*)')).toEqual({ toolName: 'Read' });
    expect(permissionRuleValueFromString('Edit()')).toEqual({ toolName: 'Edit' });
    expect(permissionRuleValueFromString('NotebookRead')).toEqual({ toolName: 'NotebookRead' });
    expect(permissionRuleValueFromString('local_notebook_read')).toEqual({ toolName: 'local_notebook_read' });
  });
  it.each(['Bash(echo x', 'Bash(echo x) extra', 'Bash(echo (x)', 'Bash(echo x\\)', 'Bash)'])(
    'rejects invalid permission rule %s at settings ingestion', pattern => {
      expect(() => permissionRuleValueFromString(pattern)).toThrow();
      expect(parsePermissionSettings({ deny: [pattern] })).toBeNull();
    },
  );
  it('uses the shared parser for live path-scoped rules and hook updates', () => {
    const update = parsePermissionSettingsUpdate({
      type: 'addRules', destination: 'localSettings', behavior: 'deny',
      rules: [{ toolName: 'Edit', ruleContent: '/src/**' }],
    });
    expect(update).toMatchObject({ patterns: ['Edit(/src/**)'] });
    const rules = normalizeRules({ deny: ['*'] });
    expect(evaluateTool('file_write', rules, { path: '/src/a.ts' })).toBe('deny');
    expect(evaluateTool('Bash', normalizeRules({ deny: ['Bash(*)'] }), { command: 'echo ok' })).toBe('deny');
  });
});
