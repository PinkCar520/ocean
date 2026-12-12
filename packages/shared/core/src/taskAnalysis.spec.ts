import { expect, it } from 'vitest';
import { planningIntent, needsSelfPlan, checkedSelfPlan } from './taskAnalysis.js';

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

it.each(['跨三端改造权限并验证恢复','Refactor the entire project','统一 CLI、Web 和 Desktop 模式'])('plans %s', text => {
  expect(needsSelfPlan(text)).toBe(true);
});
it.each(['给状态栏模型名前加 Model 标签并运行测试','读取根目录 package.json','只给迁移方案，不改代码','/plan --review 跨模块重构'])('skips autonomous planning for %s', text => {
  expect(needsSelfPlan(text)).toBe(false);
});
it.each(['删除生产数据库','Migrate the production database'])('requires human review for %s', text => {
  expect(planningIntent(text)).toBe('review');
  expect(planningIntent(text, {planOnly:true})).toBe('only');
});
it('only allows bounded complete proposals through and strips unrelated fields', () => {
  const plan = {steps:['inspect','implement'],risk:'compatibility',verify:'test',stop:'scope grows',grant:'all'};
  expect(checkedSelfPlan(JSON.stringify(plan))).not.toContain('"grant":');
  for (const value of ['Which module?', '{}', JSON.stringify({...plan,steps:['one']}), JSON.stringify({...plan,stop:''})])
    expect(checkedSelfPlan(value)).toBeUndefined();
});
