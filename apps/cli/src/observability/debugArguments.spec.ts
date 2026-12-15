import { it, expect } from 'vitest';
import { normalizeDebugArguments } from './debugArguments.js';
it('preserves reference debug filter and stderr switches without consuming prompts', () => {
  expect(normalizeDebugArguments(['node', 'ocean', '--debug=api,!deepseek', '-d2e', 'hello'])).toEqual(['node', 'ocean', '--debug', '--debug-filter=api,!deepseek', '--debug-to-stderr', 'hello']);
  expect(normalizeDebugArguments(['node', 'ocean', '--', '--debug=literal'])).toEqual(['node', 'ocean', '--', '--debug=literal']);
});
