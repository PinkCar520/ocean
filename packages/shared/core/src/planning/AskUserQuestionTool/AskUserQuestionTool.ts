import { askUserQuestionInputSchema } from '@ocean/contracts';
import { ASK_USER_QUESTION_TOOL_NAME, ASK_USER_QUESTION_TOOL_PROMPT } from './prompt.js';

/** Reference tool definition for hosts with an available user interaction port.
 * An answer is not a permission grant or a plan approval. */
export const AskUserQuestionTool = {
  name: ASK_USER_QUESTION_TOOL_NAME,
  inputSchema: askUserQuestionInputSchema,
  description: ASK_USER_QUESTION_TOOL_PROMPT + '\nPreview content, if supplied, must be inert plain text. Never supply answers or annotations on behalf of the user. Call this tool alone and wait for the actual user response.',
  requiresUserInteraction: true as const,
};
