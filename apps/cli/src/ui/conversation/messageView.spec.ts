import { expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { createMessageView, acceptAssistantMessage, acceptTranscript, failMessageView, applyContentStreamEvent, applyShellProgress, acceptToolResult } from './messageView.js';
import { assistantMessageFromDecision, visibleAssistantText } from '../../llm/messages.js';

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


it('keeps completed text visible across subsequent content blocks and clears it only on assistant arrival', () => {
  let view = createMessageView([{ role: 'user', content: 'inspect' }]);
  const apply = (event: Parameters<typeof applyContentStreamEvent>[1]) => { view = applyContentStreamEvent(view, event); };
  apply({ type: 'request-start' });
  apply({ type: 'block-start', id: 'a', kind: 'text' });
  apply({ type: 'block-delta', id: 'a', kind: 'text', text: 'first' });
  apply({ type: 'block-stop', id: 'a', kind: 'text' });
  apply({ type: 'block-start', id: 'r', kind: 'thinking' });
  expect(view.streamMode).toBe('thinking');
  expect(view.streamingText).toBe('first');
  apply({ type: 'block-stop', id: 'r', kind: 'thinking' });
  apply({ type: 'block-start', id: 'b', kind: 'text' });
  apply({ type: 'block-delta', id: 'b', kind: 'text', text: ' second' });
  apply({ type: 'block-stop', id: 'b', kind: 'text' });
  apply({ type: 'request-end' });
  expect(view.streamMode).toBeUndefined();
  expect(view.streamingText).toBe('first second');
  expect(failMessageView(view).uncommittedReply).toBe('first second');
  view = acceptAssistantMessage(view, assistantMessageFromDecision({ kind: 'complete', text: 'first second' }));
  expect(view.streamingText).toBe('');
  expect(view.streamBlocks).toEqual([]);
  expect(visibleAssistantText(view.pendingAssistant)).toBe('first second');
});

it('scopes shell progress to current invocation and retires it on result or transcript commit', () => {
  const view = { ...createMessageView([]), toolCalls: [{id:'a',name:'bash',args:{}},{id:'b',name:'powershell',args:{}}] };
  const progress = {stdout:'hello',stderr:'',bytes:5,elapsedMs:100,truncated:false};
  expect(applyShellProgress(view,'unknown','bash',progress,1)).toBe(view);
  expect(applyShellProgress(view,'a','powershell',progress,1)).toBe(view);
  const first = applyShellProgress(view,'a','bash',progress,1);
  const second = applyShellProgress(first,'b','powershell',{...progress,stdout:'other'},2);
  expect(second.shellProgress?.get('a')?.progress.stdout).toBe('hello');
  expect(second.shellProgress?.get('b')?.progress.stdout).toBe('other');
  const done = acceptToolResult(second,{id:'a',name:'bash',result:{data:{exitCode:0}}});
  expect(done.shellProgress?.has('a')).toBe(false);
  expect(done.shellProgress?.has('b')).toBe(true);
  expect(applyShellProgress(done,'a','bash',progress,3)).toBe(done);
  expect(acceptTranscript(done,[]).shellProgress).toBeUndefined();
  expect(failMessageView(second).shellProgress).toBeUndefined();
});
