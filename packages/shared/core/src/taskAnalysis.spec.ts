import { expect, it } from 'vitest';
import { planningIntent } from './taskAnalysis.js';

it.each(['只给我方案，不要改动文件','/plan check the project','Plan only: review the tests','Read-only analysis'])('keeps %s read-only', request => {
  expect(planningIntent(request)).toBe('only');
});
it.each(['先给方案，等我批准再改','等我确认后再执行','/plan --review migrate this feature','wait for my approval'])('requires a review for %s', request => {
  expect(planningIntent(request)).toBe('review');
});
it('keeps explicit read-only limits ahead of review and leaves routine work alone', () => {
  expect(planningIntent('fix it', {planOnly:true,reviewBeforeExecution:true})).toBe('only');
  expect(planningIntent('add tests and verify')).toBe('execute');
});

it.each(['修复错误，不要修改无关文件', 'Fix the tests, do not modify other files'])('preserves scoped work for %s', request => {
  expect(planningIntent(request)).toBe('execute');
});
