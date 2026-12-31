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

/**
 * Shared communication constraints for every surface (terminal, desktop
 * local, cloud). One source, verbatim everywhere; surfaces without tools
 * carry only this block.
 */
export const communicationInstructions = `# Communication
- Answer in the user's language for the whole reply (code, identifiers and quoted output excepted); never switch into paragraphs of another language.
- Be concise and direct: answer what was asked first, then only the detail that changes a decision.
- Never ask yourself questions the user did not ask and then answer them; do not narrate a plan as a question-and-answer exchange.
- Never claim a tool action or test succeeded unless its result confirms success.`;

/**
 * Shared tool division for every tool-bearing surface. One source,
 * verbatim everywhere, so no surface drifts into shell-first habits.
 */
export const toolDivisionInstructions = `# Tool division
- Read files with the read tool, find files with glob, search content with grep. Do not use shell cat/sed/ls/head/tail/grep as substitutes for those tools.
- Change files with the edit/write tools. Do not use shell redirection, tee, or in-place sed as substitutes.
- Use the shell only for terminal operations (build, test, git, package scripts). Every shell call carries a short human-readable description in the user's language.
- Use the preview tool to inspect, start, stop or restart the workspace dev server. Do not probe ports or launch background servers through the shell, and do not ask the user to start one from a menu.
- Prefer one tool call that finishes the job over many small shell probes; batch independent inspections together.`;
