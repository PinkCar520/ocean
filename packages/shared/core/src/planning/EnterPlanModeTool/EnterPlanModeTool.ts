import { planModeInputSchema } from '@ocean/contracts';
import { ENTER_PLAN_MODE_TOOL_NAME } from './constants.js';
import { getEnterPlanModeToolPrompt } from './prompt.js';

/** Model-facing reference tool projected into Ocean's existing Tool Runtime.
 * Core planMode.ts owns consent, transition and the session-bound plan file. */
export const EnterPlanModeTool = {
  name: ENTER_PLAN_MODE_TOOL_NAME,
  description: getEnterPlanModeToolPrompt() + '\nRespect the user’s explicit task constraints. If AskUserQuestion is not exposed, ask a focused question in chat. For plan-only requests, return the proposal without requesting execution. Use only the private plan file path supplied by the host. Re-enter if new evidence invalidates the approved scope.',
  inputSchema: planModeInputSchema,
  requiresApproval: true as const,
};

/** Reference tool-result instructions, adapted to the private-file port. */
export function enterPlanModeResultMessage(planFilePath: string): string {
  return 'Entered Plan mode. You should now focus on exploring the codebase and designing an implementation approach.\n\n' +
    'In plan mode, you should:\n' +
    '1. Thoroughly explore the codebase to understand existing patterns\n' +
    '2. Identify similar features and architectural approaches\n' +
    '3. Consider multiple approaches and their trade-offs\n' +
    '4. Use AskUserQuestion if available, or ask a focused question in chat, to clarify the approach\n' +
    '5. Design a concrete implementation strategy\n' +
    '6. Write the complete plan to the private plan file at ' + planFilePath + ' and use ExitPlanMode to present your plan for approval.\n\n' +
    'Do not write or edit any other file. This is a read-only exploration and planning phase.';
}
