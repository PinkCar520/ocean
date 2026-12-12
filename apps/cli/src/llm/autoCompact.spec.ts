import { expect, it } from 'vitest';
import { AutoCompactFailureTracker, knownModelBlockingLimit, resolveAutoCompactPolicy, calculateTokenWarningState } from './autoCompact.js';

it('separates a verified proactive threshold from the last safe limit without widening unknown models', () => {
  const model = { contextWindow: 200000, outputReserve: 20000, toolReserve: 0, budget: 167000 };
  const hardBudget = knownModelBlockingLimit(model);
  expect(hardBudget).toBe(177000);
  expect(resolveAutoCompactPolicy({ ...model, hardBudget }, {})).toEqual({
    enabled: true, proactiveBudget: 167000, blockingBudget: 177000,
  });
  expect(resolveAutoCompactPolicy({}, {})).toMatchObject({ proactiveBudget: 24000, blockingBudget: 24000 });
  expect(resolveAutoCompactPolicy({ ...model, hardBudget }, { OCEAN_DISABLE_AUTO_COMPACT: 'true' }).enabled).toBe(false);
  expect(() => resolveAutoCompactPolicy({ ...model, hardBudget: 190000 }, {})).toThrow('blocking budget');
  expect(calculateTokenWarningState(167100, 167000, 177000)).toMatchObject({
    isAboveAutoCompactThreshold: true, isAtBlockingLimit: false,
  });
});
it('isolates failures and resets only a successfully compacted scope', () => {
  const tracker = new AutoCompactFailureTracker();
  for (let i = 0; i < 3; i++) tracker.recordFailure('a');
  expect(tracker.isBlocked('a')).toBe(true);
  expect(tracker.isBlocked('b')).toBe(false);
  tracker.reset('a');
  expect(tracker.isBlocked('a')).toBe(false);
});
