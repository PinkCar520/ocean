import { expect, it } from 'vitest';
import { planningIntent } from './taskAnalysis.js';

it.each(['跨三端改造权限并验证恢复', '删除生产数据库', '等我批准后再执行', '只给方案', 'Explain /plan', '/planet', 'Refactor the entire project'])('leaves free text to the agent: %s', text => {
  expect(planningIntent(text)).toBe('execute');
});
it('reserves hard routing for explicit controls', () => {
  expect(planningIntent('  /PLAN task')).toBe('only');
  expect(planningIntent('/plan --review task')).toBe('review');
  expect(planningIntent('/plan --reviewed')).toBe('only');
  expect(planningIntent('task', {reviewBeforeExecution:true})).toBe('review');
  expect(planningIntent('/plan --review task', {planOnly:true})).toBe('only');
});
