import type { ModelMessage } from 'ai';
import type { AgentModelDecision } from '@ocean/core';

/** Reference claude.ts content_block_stop + query.ts: preserve structured
 * provider message content for model continuation, and project text separately
 * for display. Keep the established persisted shape for legacy text replies. */
export function assistantMessageFromDecision(decision: AgentModelDecision): ModelMessage {
  const reasoning = decision.deepseekReasoning === undefined ? [] :
    [{ type: 'reasoning' as const, text: decision.deepseekReasoning }];
  if (decision.anthropicContent) {
    const content: Exclude<Extract<ModelMessage, { role: 'assistant' }>['content'], string> = decision.anthropicContent.map<Exclude<Extract<ModelMessage, { role: 'assistant' }>['content'], string>[number]>(block => {
      if (block.type === 'text') return { type: 'text', text: block.text };
      if (block.type === 'thinking') return { type: 'reasoning', text: block.text, providerOptions: { anthropic: { signature: block.signature } } };
      return { type: 'reasoning', text: '', providerOptions: { anthropic: { redactedData: block.data } } };
    });
    if (decision.kind === 'complete' && !content.some(part => part.type === 'text')) content.push({ type: 'text', text: decision.text });
    if (decision.kind === 'tools') content.push(...decision.calls.map(call => ({ type: 'tool-call' as const, toolCallId: call.id, toolName: call.name, input: call.input })));
    return { role: 'assistant', content };
  }
  if (decision.kind === 'complete') return {
    role: 'assistant',
    content: reasoning.length ? [...reasoning, { type: 'text', text: decision.text }] : decision.text,
  };
  return {
    role: 'assistant',
    content: [...reasoning, ...(decision.text ? [{ type: 'text' as const, text: decision.text }] : []),
      ...decision.calls.map(call => ({ type: 'tool-call' as const, toolCallId: call.id, toolName: call.name, input: call.input }))],
  };
}
export function messagesFromDecision(decision: AgentModelDecision, result?: unknown, group?: { id: string; index: number; size: number }): ModelMessage[] {
  const projected = assistantMessageFromDecision(decision);
  const assistant = decision.providerMessageId === undefined ? projected : { ...projected,
    providerOptions: { ...projected.providerOptions, ocean: { providerMessageId: decision.providerMessageId } } };
  if (decision.kind === 'complete') return [assistant];
  // Core currently commits one executed invocation and its receipt atomically.
  if (decision.calls.length !== 1) throw new Error('Expected one settled tool invocation');
  const call = decision.calls[0];
  // Internal provenance lives on the persisted assistant message. The API
  // normalization step removes it before handing messages to the SDK.
  const grouped = group ? { ...assistant, providerOptions: { ...assistant.providerOptions, ocean: { ...assistant.providerOptions?.ocean, messageGroupId: group.id, messageGroupIndex: group.index, messageGroupSize: group.size } } } : assistant;
  return [grouped, { role: 'tool', content: [{ type: 'tool-result', toolCallId: call.id,
    toolName: call.name, output: { type: 'json', value: result ?? null } }] }] as ModelMessage[];
}
export function visibleAssistantText(message: ModelMessage | undefined): string {
  if (message?.role !== 'assistant') return '';
  if (typeof message.content === 'string') return message.content;
  return message.content.filter(part => part.type === 'text').map(part => part.text).join('');
}
