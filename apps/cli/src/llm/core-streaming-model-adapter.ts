import { streamText, type ModelMessage } from 'ai';
import { isNativeDeepSeek, providerMessages, modelStreamError } from './provider-continuation.js';
import { assertModelResponseComplete, skillScopesAllowTool, type AgentModelPort, type AgentModelDecision } from '@ocean/core';

/** Streaming AI SDK adapter. No tool execute callbacks are exposed to the model. */
export function createAiSdkStreamingModelPort(options: {
  model: Parameters<typeof streamText>[0]['model'];
  systemPrompt: string;
  tools: Record<string, any>;
  onText?: (delta: string) => void;
}): AgentModelPort<ModelMessage> {
  const definitions = Object.fromEntries(Object.entries(options.tools).map(([name, tool]) => {
    const { execute: _execute, ...definition } = tool;
    return [name, definition];
  }));
  return {
    async next(messages, signal, policy): Promise<AgentModelDecision> {
      let text = '';
      let reasoning = '';
      let failure: unknown;
      const deepseek = isNativeDeepSeek(options.model);
      const captureError = (error: unknown) => { failure ??= error; };
      const result = streamText({
        model: options.model,
        system: options.systemPrompt,
        messages: providerMessages(options.model, messages),
        tools: definitions,
        // Keep definitions for historical tool results and response validation;
        // activeTools narrows only the current provider request. [] means none.
        activeTools: policy?.skillToolScopes.some(scope => scope !== null)
          ? Object.keys(definitions).filter(name => skillScopesAllowTool(name, policy.skillToolScopes))
          : undefined,
        abortSignal: signal,
        maxRetries: 0,
        onError: ({ error }) => captureError(error),
        onChunk: ({ chunk }) => {
          if (chunk.type === 'text-delta') {
            text += chunk.text;
            options.onText?.(chunk.text);
          } else if (deepseek && chunk.type === 'reasoning-delta') {
            reasoning += chunk.text;
          }
        },
      });
      // Drain the provider stream before reading its final tool calls.
      let calls: Awaited<typeof result.toolCalls>;
      try {
        await result.consumeStream({ onError: captureError });
        signal?.throwIfAborted();
        if (failure !== undefined) throw modelStreamError(failure);
        calls = await result.toolCalls;
        assertModelResponseComplete(await result.finishReason, calls.length);
      } catch (error) {
        signal?.throwIfAborted();
        if (failure !== undefined) throw modelStreamError(failure);
        throw error;
      }
      const continuation = deepseek && reasoning ? { deepseekReasoning: reasoning } : {};
      if (calls.length) {
        return {
          kind: 'tools',
          ...continuation,
          text,
          calls: calls.map(call => ({ id: call.toolCallId, name: call.toolName, input: call.input })),
        };
      }
      return { kind: 'complete', text, ...continuation };
    },
  };
}
