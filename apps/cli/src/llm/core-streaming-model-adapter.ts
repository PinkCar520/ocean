import { streamText, type ModelMessage } from 'ai';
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
      const result = streamText({
        model: options.model,
        system: options.systemPrompt,
        messages: [...messages],
        tools: definitions,
        // Keep definitions for historical tool results and response validation;
        // activeTools narrows only the current provider request. [] means none.
        activeTools: policy?.skillToolScopes.some(scope => scope !== null)
          ? Object.keys(definitions).filter(name => skillScopesAllowTool(name, policy.skillToolScopes))
          : undefined,
        abortSignal: signal,
        maxRetries: 0,
        onChunk: ({ chunk }) => {
          if (chunk.type === 'text-delta') {
            text += chunk.text;
            options.onText?.(chunk.text);
          }
        },
      });
      // Drain the provider stream before reading its final tool calls.
      await result.consumeStream();
      const calls = await result.toolCalls;
      assertModelResponseComplete(await result.finishReason, calls.length);
      if (calls.length) {
        return {
          kind: 'tools',
          text,
          calls: calls.map(call => ({ id: call.toolCallId, name: call.toolName, input: call.input })),
        };
      }
      return { kind: 'complete', text };
    },
  };
}
