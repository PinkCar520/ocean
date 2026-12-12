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
  if (flags.reviewBeforeExecution || reviewCommand ||
      /(?:等我|待我|经我|由我|我)(?:确认|批准|审批|同意|审核)(?:之后|后)?(?:再|才|方可|开始|执行|实施|动手|修改)|(?:先|请)(?:给我|给|提供|提交)?(?:方案|计划).{0,24}(?:等我|待我)(?:确认|批准|同意)/.test(request) ||
      /\b(?:wait for (?:my )?(?:approval|confirmation)|after (?:my approval|I approve)|before (?:you )?implementing)\b/i.test(request)) return 'review';
  return 'execute';
}
