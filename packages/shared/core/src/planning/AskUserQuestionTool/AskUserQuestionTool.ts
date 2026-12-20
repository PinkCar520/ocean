import { askUserQuestionInputSchema, askUserQuestionResponseSchema, type AskUserQuestionResponse } from '@ocean/contracts';
import type { AutoPolicies, PermissionMode, PermissionAction } from '../../permission-policy.js';
import type { ToolPolicyContext } from '../../tool-runtime.js';
import { ASK_USER_QUESTION_TOOL_NAME, ASK_USER_QUESTION_TOOL_PROMPT } from './prompt.js';

/** Reference tool definition for hosts with an available user interaction port.
 * An answer is not a permission grant or a plan approval. */
export const AskUserQuestionTool = {
  name: ASK_USER_QUESTION_TOOL_NAME,
  inputSchema: askUserQuestionInputSchema,
  description: ASK_USER_QUESTION_TOOL_PROMPT + '\nPreview content, if supplied, must be inert plain text. Never supply answers or annotations on behalf of the user. Call this tool alone and wait for the actual user response.',
  requiresUserInteraction: true as const,
};

/** Validate the exact questions and distinguish custom text from multi-select.
 * Used by both inline CLI and durable Gateway hosts. */
export function resolveUserQuestions(input: unknown, response: unknown): AskUserQuestionResponse | undefined {
  const request = askUserQuestionInputSchema.safeParse(input);
  const answer = askUserQuestionResponseSchema.safeParse(response);
  if (!request.success || !answer.success) return undefined;
  if (answer.data.status === 'dismissed') return answer.data;
  const answers = answer.data.answers;
  if (Object.keys(answers).length !== request.data.questions.length ||
      request.data.questions.some(q => {
        if (!Object.hasOwn(answers, q.question)) return true;
        const value = answers[q.question];
        return Array.isArray(value) && (!q.multiSelect || new Set(value).size !== value.length ||
          value.some(label => !q.options.some(option => option.label === label)));
      })) return undefined;
  return answer.data;
}

/** The same live interaction gate is used by both inline and durable hosts.
 * A read-only planning restriction does not itself grant permission to ask. */
export function canAskUserQuestion(input: {
  activeSession: boolean; mode: PermissionMode; autoPolicies?: AutoPolicies; action: PermissionAction;
  policyVersion?: string; expectedVersion?: string;
}): boolean {
  const dontAsk = input.mode === 'auto' && input.autoPolicies?.dontAsk === true;
  return (input.mode === 'manual' || input.mode === 'auto' || input.mode === 'bypass') && input.activeSession && !dontAsk && input.action !== 'deny' &&
    (input.expectedVersion === undefined || input.policyVersion === input.expectedVersion);
}

/** Inline host port. A single-use receipt binds user answers to the validated
 * invocation, current session and current policy epoch. Neither an allow rule
 * nor a model-supplied answer can synthesize that receipt. */
export function createInteractiveAskUserQuestionTool(options: {
  policy: { evaluate(name: string, args?: Record<string, unknown>): PermissionAction;
    getPolicyVersion(): string; getMode(): PermissionMode;
    getAutoPolicies?(): AutoPolicies | undefined };
  sessionId: string; currentSessionId: () => string; signal: AbortSignal;
  verifyTrust?: () => void;
}) {
  const receipts = new Map<string, { input: string; policyVersion: string; response: AskUserQuestionResponse }>();
  const available = (input: Record<string, unknown>) => {
    try {
      options.verifyTrust?.();
      return canAskUserQuestion({
        activeSession: !options.signal.aborted && options.currentSessionId() === options.sessionId,
        mode: options.policy.getMode(), autoPolicies: options.policy.getAutoPolicies?.(),
        action: options.policy.evaluate(AskUserQuestionTool.name, input),
      });
    } catch { return false; }
  };
  return {
    tool: {
      ...AskUserQuestionTool,
      requiresApproval: true as const,
      beforeApproval: (input: unknown) => {
        const parsed = AskUserQuestionTool.inputSchema.safeParse(input);
        return parsed.success && available(parsed.data) ? undefined : 'User questions are unavailable in this session.';
      },
      execute: async (input: unknown, call: { toolCallId?: string; abortSignal?: AbortSignal }) => {
        const receipt = call.toolCallId ? receipts.get(call.toolCallId) : undefined;
        if (call.toolCallId) receipts.delete(call.toolCallId);
        const parsed = AskUserQuestionTool.inputSchema.safeParse(input);
        if (!receipt || !parsed.success || receipt.input !== JSON.stringify(parsed.data) ||
            call.abortSignal?.aborted || !available(parsed.data) ||
            receipt.policyVersion !== options.policy.getPolicyVersion())
          return { error: 'A fresh user response is required for these exact questions.' };
        return receipt.response;
      },
    },
    recordAnswer(context: ToolPolicyContext, policyVersion: string, response: unknown): boolean {
      const parsed = AskUserQuestionTool.inputSchema.safeParse(context.input);
      if (context.toolName !== AskUserQuestionTool.name || context.skillApprovalContext ||
          !parsed.success || !available(parsed.data) || receipts.has(context.invocationId) ||
          policyVersion !== options.policy.getPolicyVersion()) return false;
      const accepted = resolveUserQuestions(parsed.data, response);
      if (!accepted) return false;
      receipts.set(context.invocationId, { input: JSON.stringify(parsed.data), policyVersion,
        response: structuredClone(accepted) });
      return true;
    },
  };
}
