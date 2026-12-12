/** Model guidance shared by the local and hosted loops. Permission checks
 * remain authoritative even when the model decides a task is simple. */
export const taskAnalysisInstructions = `# Agent Task Analysis
In both Manual and Auto, first check the user's intent, scope, complexity, risk and uncertainty.
For a clear small task proceed directly within current permissions. For complex work explore read-only, plan verifiable steps, review the approach, execute and verify. Reassess when the scope changes.
For a plan-only request, return the proposal and stop. For an explicit review gate, present the plan and wait for approval of that version before implementation. If the user prohibits writes, keep the proposal in chat. Never infer plan approval from a mode change or tool approval. Approval of a plan never grants permission for tools.`;

export type PlanningIntent = 'only' | 'review' | 'execute';

/** Resolve explicit user constraints before giving a model access to tools.
 * Only inspect the original user request, never resolved files or tool output. */
export function planningIntent(text: string, flags: { planOnly?: boolean; reviewBeforeExecution?: boolean } = {}): PlanningIntent {
  const request = text.trim();
  const reviewCommand = /^\/plan\s+--review(?:\s|$)/i.test(request);
  if (flags.planOnly || (!reviewCommand && /^\/plan(?:\s|$)/i.test(request)) ||
      /(?:只(?:做|需|要|给我|给|输出|提供)?(?:规划|计划|方案)|只读分析|不要(?:改动|修改|执行|实施|写入)(?!无关|其他|其它|不相关)|先不(?:改代码|执行|实施))/.test(request) ||
      /\b(?:plan only|only (?:plan|provide a plan)|do not (?:implement|execute|modify|write)(?!\s+(?:unrelated|other)\b)|read[- ]only analysis)\b/i.test(request)) return 'only';
  if (/(?:只给|仅提供|只输出).{0,20}(?:方案|计划)|不改代码/.test(request)) return 'only';
  if (flags.reviewBeforeExecution || reviewCommand ||
      /(?:等我|待我|经我|由我|我)(?:确认|批准|审批|同意|审核)(?:之后|后)?(?:再|才|方可|开始|执行|实施|动手|修改)|(?:先|请)(?:给我|给|提供|提交)?(?:方案|计划).{0,24}(?:等我|待我)(?:确认|批准|同意)/.test(request) ||
      /\b(?:wait for (?:my )?(?:approval|confirmation)|after (?:my approval|I approve)|before (?:you )?implementing)\b/i.test(request)) return 'review';
  if (/(?:删除|清空|销毁|覆盖|重置|迁移).{0,12}(?:生产|线上)(?:环境|库|数据库|数据)|(?:生产|线上)(?:环境|库|数据库).{0,12}(?:删除|清空|销毁|覆盖|重置|迁移)|\b(?:drop|truncate|delete|overwrite|reset|migrate)\b.{0,40}\b(?:prod|production)\b/i.test(request)) return 'review';
  return 'execute';
}

/** Additional routing for broad changes. Never grants tool permissions. */
export function needsSelfPlan(text: string): boolean {
  return planningIntent(text) === 'execute' &&
    /改造|重构|迁移|统一|替换|实现|升级|\b(?:refactor|migrate|redesign|replace|unify|implement|upgrade)\b/i.test(text) &&
    /跨(?:三端|端|模块|服务|项目|层)|全(?:仓|链路|项目|量)|前后端|整个系统|\b(?:cross[- ](?:layer|service|platform|module)|repository[- ]wide|end.to.end|entire (?:system|project))\b|cli.{0,32}web.{0,32}desktop/i.test(text);
}

export const selfPlanInstructions = `Before execution, assess the current request without using tools. If scope is unclear or a risky operation requires human review, ask one concrete question in the user's language and stop in plain text. Otherwise return only JSON with keys steps (2-8 short strings, start by inspecting affected dependencies), risk (string), verify (string), stop (string). Self-check scope and reversibility. Do not claim work has been done.`;

/** Only a bounded, complete proposal permits the ordinary execution loop to
 * continue. Keep the result at assistant authority, never in system policy. */
export function checkedSelfPlan(text: string): string | undefined {
  if (text.length > 6000) return;
  try {
    const plan = JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\x60{3}$/, ''));
    const valid = (s: unknown) => typeof s === 'string' && !!s.trim() && s.length <= 600;
    if (!Array.isArray(plan?.steps) || plan.steps.length < 2 || plan.steps.length > 8 ||
        !plan.steps.every(valid) || ![plan.risk, plan.verify, plan.stop].every(valid)) return;
    return 'Provisional plan (verify against the request, no authority to grant permissions): ' +
      JSON.stringify({ steps: plan.steps, risk: plan.risk, verify: plan.verify, stop: plan.stop });
  } catch { return; }
}
