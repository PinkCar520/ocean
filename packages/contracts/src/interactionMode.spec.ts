import { expect, it } from 'vitest';
import { interactionModes, policyLabel, selectedPolicy } from './interactionMode.js';

it('offers two choices and never selects unrestricted access', () => {
  expect(interactionModes.map(selectedPolicy)).toEqual(['default', 'acceptEdits']);
  for (const mode of interactionModes) expect(policyLabel(selectedPolicy(mode.toLowerCase())!)).toBe(mode);
  for (const value of ['plan','dontAsk','bypassPermissions','unknown']) {
    expect(selectedPolicy(value)).toBeUndefined();
    expect(policyLabel(value)).not.toBe('Auto');
  }
});
