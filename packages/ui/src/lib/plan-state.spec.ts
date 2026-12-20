import { expect, it } from 'vitest';
import { isPlanningActive } from './plan-state';

const tool = (toolName: string, state = 'output-available') => ({
  role: 'assistant',
  parts: [{ type: 'tool-invocation', toolName, state, output: {} }],
});

it('is inactive without plan tools', () => {
  expect(isPlanningActive([], false)).toBe(false);
  expect(isPlanningActive([tool('Read')], false)).toBe(false);
});

it('activates on EnterPlanMode and clears on ExitPlanMode', () => {
  expect(isPlanningActive([tool('EnterPlanMode')], false)).toBe(true);
  expect(isPlanningActive([tool('EnterPlanMode'), tool('ExitPlanMode')], false)).toBe(false);
  expect(isPlanningActive(
    [tool('EnterPlanMode'), tool('ExitPlanMode'), tool('EnterPlanMode')], false)).toBe(true);
});

it('ignores failed or unfinished transitions', () => {
  expect(isPlanningActive([tool('EnterPlanMode', 'output-error')], false)).toBe(false);
  expect(isPlanningActive(
    [tool('EnterPlanMode'), { role: 'assistant', parts: [{ type: 'tool-invocation', toolName: 'ExitPlanMode', state: 'input-available' }] }],
    false)).toBe(true);
});

it('is active while a plan review is pending', () => {
  expect(isPlanningActive([], true)).toBe(true);
});
