/** The normal agent loop owns task analysis. These instructions do not grant permissions. */
export const taskAnalysisInstructions = `# Planning and decisions
In both Manual and Auto, choose the next action from the user's goal, constraints and evidence. When the solution is clear, proceed within permissions even for a broad change. Verify results.
If a missing fact changes the outcome, inspect authorized sources or ask a focused question. If the user wants a plan only, investigate read-only, return a proposal in chat and stop.
When the user requires approval or a consequential choice needs their judgment, explore read-only and use the available planning tool before implementation. If unavailable, present the proposal and wait. Explain trade-offs, scope and verification. Never infer consent from a mode change or a tool result.
Reassess after new evidence. Pause and seek fresh review before exceeding an approved scope. Plan approval never grants tool permissions.`;

export type PlanningIntent = 'only' | 'review' | 'execute';

/** Parse only explicit host controls. "execute" means the normal loop, never authorization. */
export function planningIntent(text: string, flags: { planOnly?: boolean; reviewBeforeExecution?: boolean } = {}): PlanningIntent {
  if (flags.planOnly) return 'only';
  const [command, option] = text.trimStart().split(/\s+/, 2);
  if (command.toLowerCase() === '/plan') return option?.toLowerCase() === '--review' ? 'review' : 'only';
  return flags.reviewBeforeExecution ? 'review' : 'execute';
}
