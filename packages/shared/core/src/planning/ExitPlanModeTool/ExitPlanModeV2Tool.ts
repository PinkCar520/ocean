import { planModeInputSchema } from '@ocean/contracts';
import { EXIT_PLAN_MODE_V2_TOOL_NAME } from './constants.js';
import { EXIT_PLAN_MODE_V2_TOOL_PROMPT } from './prompt.js';

/** External/root tool contract. Semantic permission grants and teammate
 * approval are intentionally not exposed before their authorization ports exist. */
export const ExitPlanModeV2Tool = {
  name: EXIT_PLAN_MODE_V2_TOOL_NAME,
  inputSchema: planModeInputSchema,
  description: EXIT_PLAN_MODE_V2_TOOL_PROMPT + '\nPlan approval restores the prior permission policy; it does not grant new tool permissions.',
  requiresApproval: true as const,
};

/** Root result is generated only after exact file-version approval and a
 * successful Core state transition. */
export function exitPlanModeResultMessage(plan: string, filePath: string, mode: string): string {
  return 'User has approved your plan. You can now start coding. Start with updating your todo list if applicable.\n\n' +
    'Your plan has been saved to: ' + filePath + '\nYou can refer back to it if needed during implementation.\n\n' +
    '## Approved Plan:\n' + plan + '\n\nRestored permission mode: ' + mode + '. Continue under all active permissions.';
}
