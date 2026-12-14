import { expect, it } from 'vitest';
import { interactionModes, policyLabel, selectedPolicy } from './interactionMode.js';

it('offers two choices and never selects unrestricted access', () => {
  expect(interactionModes.map(selectedPolicy)).toEqual(['manual', 'auto']);
  for (const mode of interactionModes) expect(policyLabel(selectedPolicy(mode.toLowerCase())!)).toBe(mode);
  for (const value of ['default','plan','acceptEdits','dontAsk','bypassPermissions','unknown']) {
    expect(selectedPolicy(value)).toBeUndefined();
    expect(policyLabel(value)).toBe('Unknown');
  }
});
