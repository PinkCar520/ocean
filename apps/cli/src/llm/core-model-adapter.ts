import { modelToolDefinitions, projectModelToolNames, hostModelToolInput } from './model-tool-names.js';
import { captureModelResponse } from '../observability/contentCapture.js';
import { observeApiResponse } from '../observability/logging.js';
import { generateText, type ModelMessage } from 'ai';
import { isNativeDeepSeek, providerMessages, anthropicContinuation, providerMessageIdentity } from './provider-continuation.js';
import { canRetryInitialRequest, withProviderRetry } from './providerRetry.js';
import { recordAgentUsage, assertModelResponseComplete, skillScopesAllowTool, type AgentModelPort, type AgentModelDecision } from '@ocean/core';

/** AI SDK adapter for the portable Agent Core. The model never executes tools.
 * Tool effects are exclusively dispatched by the host ToolRuntime.
 */
export function createAiSdkModelPort(options: {
  model: Parameters<typeof generateText>[0]['model'];
  systemPrompt: string;
  tools: Record<string, any>;
  /** Actual successful response usage and the normalized messages it saw. */
  onUsage?: (usage: unknown, messages: readonly ModelMessage[]) => void;
}): AgentModelPort<ModelMessage> {
  const { definitions, hostName, validateModelCall } = modelToolDefinitions(options.tools);
  return {
    async next(messages, signal, policy): Promise<AgentModelDecision> {
      const requestMessages = projectModelToolNames(providerMessages(options.model, messages));
      const result = await withProviderRetry(async () => {
        const response = await generateText({
        model: options.model,
        system: options.systemPrompt,
        messages: requestMessages,
        tools: definitions,
        // Keep definitions for historical tool results and response validation;
        // activeTools narrows only the current provider request. [] means none.
        activeTools: policy?.skillToolScopes.some(scope => scope !== null)
          ? Object.keys(definitions).filter(name => skillScopesAllowTool(hostName(name), policy.skillToolScopes))
          : undefined,
        maxRetries: 0,
        abortSignal: signal,
      });
        captureModelResponse(response.text, response.toolCalls);
        signal?.throwIfAborted();
        observeApiResponse({ modelId: (options.model as { modelId?: string })?.modelId, usage: response.totalUsage, finishReason: response.finishReason, textLength: response.text.length, thinkingLength: response.reasoningText?.length, toolCount: response.toolCalls.length });
        assertModelResponseComplete(response.finishReason, response.toolCalls.length);
        return response;
      }, canRetryInitialRequest(messages), signal, { messageCount: requestMessages.length, streaming: false });
      try { recordAgentUsage(result.totalUsage); } catch { /* usage observation only */ }
      if (!policy?.skillToolScopes.some(scope => scope !== null))
        options.onUsage?.(result.totalUsage, requestMessages);
      const continuation = { ...providerMessageIdentity(result.response?.id), ...anthropicContinuation(options.model, result.content),
        ...(isNativeDeepSeek(options.model) && result.reasoningText ? { deepseekReasoning: result.reasoningText } : {}) };
      if (result.toolCalls.length) {
        for (const call of result.toolCalls) validateModelCall(call.toolName, call.input);
        return {
          kind: 'tools',
          ...continuation,
          text: result.text,
          calls: result.toolCalls.map(call => ({
            id: call.toolCallId,
            name: hostName(call.toolName),
            input: hostName(call.toolName) === 'file_read' ? hostModelToolInput(call.toolName, call.input) : call.input,
          })),
        };
      }
      return { kind: 'complete', text: result.text, ...continuation };
    },
  };
}
