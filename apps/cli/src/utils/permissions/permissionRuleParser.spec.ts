import { expect, it } from 'vitest';
import { permissionRuleValueFromString, permissionRuleValueToString } from './permissionRuleParser.js';
it('round trips scoped rules and never turns malformed input into a wider grant', () => {
  const value = { toolName: 'Bash', ruleContent: 'echo "(x)" \\path' };
  expect(permissionRuleValueFromString(permissionRuleValueToString(value))).toEqual(value);
  expect(permissionRuleValueToString(permissionRuleValueFromString('Bash(*)'))).toBe('Bash');
  expect(permissionRuleValueToString(permissionRuleValueFromString('Bash()'))).toBe('Bash');
  expect(() => permissionRuleValueFromString('Bash(echo x')).toThrow();
  expect(() => permissionRuleValueFromString('Bash(echo x) extra')).toThrow();
  expect(() => permissionRuleValueFromString('Bash(echo (x)')).toThrow();
  expect(permissionRuleValueFromString('Bash(echo (x))')).toEqual({ toolName: 'Bash', ruleContent: 'echo (x)' });
});
