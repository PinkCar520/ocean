import { generateText, type ModelMessage } from 'ai';
import { isNativeDeepSeek, providerMessages, anthropicContinuation } from './provider-continuation.js';
import { assertModelResponseComplete, skillScopesAllowTool, type AgentModelPort, type AgentModelDecision } from '@ocean/core';

/** AI SDK adapter for the portable Agent Core. The model never executes tools.
 * Tool effects are exclusively dispatched by the host ToolRuntime.
 */
export function createAiSdkModelPort(options: {
  model: Parameters<typeof generateText>[0]['model'];
  systemPrompt: string;
  tools: Record<string, any>;
}): AgentModelPort<ModelMessage> {
  const definitions = Object.fromEntries(
    Object.entries(options.tools).map(([name, tool]) => {
      const { execute: _execute, ...definition } = tool;
      return [name, definition];
    }),
  );
  return {
    async next(messages, signal, policy): Promise<AgentModelDecision> {
      const result = await generateText({
        model: options.model,
        system: options.systemPrompt,
        messages: providerMessages(options.model, messages),
        tools: definitions,
        // Keep definitions for historical tool results and response validation;
        // activeTools narrows only the current provider request. [] means none.
        activeTools: policy?.skillToolScopes.some(scope => scope !== null)
          ? Object.keys(definitions).filter(name => skillScopesAllowTool(name, policy.skillToolScopes))
          : undefined,
        maxRetries: 0,
        abortSignal: signal,
      });
      assertModelResponseComplete(result.finishReason, result.toolCalls.length);
      const continuation = { ...anthropicContinuation(options.model, result.content),
        ...(isNativeDeepSeek(options.model) && result.reasoningText ? { deepseekReasoning: result.reasoningText } : {}) };
      if (result.toolCalls.length) {
        return {
          kind: 'tools',
          ...continuation,
          text: result.text,
          calls: result.toolCalls.map(call => ({
            id: call.toolCallId,
            name: call.toolName,
            input: call.input,
          })),
        };
      }
      return { kind: 'complete', text: result.text, ...continuation };
    },
  };
}
