import { expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { createMessageView, acceptAssistantMessage, acceptTranscript, failMessageView } from './message-view.js';
import { assistantMessageFromDecision, visibleAssistantText } from '../llm/messages.js';

it('replaces streaming text atomically with the structured assistant message, then the durable receipt', () => {
  const user: ModelMessage = { role: 'user', content: 'inspect' };
  const assistant = assistantMessageFromDecision({ kind: 'complete', text: 'Final answer', deepseekReasoning: 'opaque' });
  const streamed = { ...createMessageView([user]), streamingText: 'Final answer' };
  const pending = acceptAssistantMessage(streamed, assistant);
  expect(pending.streamingText).toBe('');
  expect(visibleAssistantText(pending.pendingAssistant)).toBe('Final answer');
  expect(pending.messages).toEqual([user]);
  const saved = acceptTranscript(pending, [user, assistant]);
  expect(saved.pendingAssistant).toBeUndefined();
  expect(saved.streamingText).toBe('');
  expect(saved.messages).toEqual([user, assistant]);
  expect(visibleAssistantText(saved.messages.at(-1))).toBe('Final answer');
});
it('retires active tool receipts per persisted pair and preserves the next incomplete stream on failure', () => {
  const user: ModelMessage = { role: 'user', content: 'inspect' };
  const assistant = assistantMessageFromDecision({ kind: 'tools', text: 'I will read', calls: [{ id: 'one', name: 'peek', input: {} }] });
  const tool: ModelMessage = { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'one', toolName: 'peek', output: { type: 'text', value: 'evidence' } }] };
  const live = { ...acceptAssistantMessage(createMessageView([user]), assistant), toolCalls: [{ id: 'one', name: 'peek', args: {} }], toolResults: [{ id: 'one', name: 'peek', result: 'evidence' }] };
  const saved = acceptTranscript(live, [user, assistant, tool]);
  expect(saved.toolCalls).toEqual([]);
  expect(saved.toolResults).toEqual([]);
  expect(saved.pendingAssistant).toBeUndefined();
  const failed = failMessageView({ ...saved, streamingText: 'partial next reply' }, saved.messages);
  expect(failed.uncommittedReply).toBe('partial next reply');
  expect(failed.messages).toEqual(saved.messages);
});
it('does not duplicate a reply when a post-write failure leaves a durable receipt', () => {
  const user: ModelMessage = { role: 'user', content: 'inspect' };
  const answer = assistantMessageFromDecision({ kind: 'complete', text: 'saved answer', deepseekReasoning: 'opaque' });
  const pending = acceptAssistantMessage(createMessageView([user]), answer);
  expect(failMessageView(pending, [user, answer]).uncommittedReply).toBe('');
  expect(failMessageView(pending, [user]).uncommittedReply).toBe('saved answer');
});
