import { expect, it } from 'vitest';
import { validateAgentModelDecision } from '@ocean/core';
import type { ModelMessage } from 'ai';
import { assistantMessageFromDecision, visibleAssistantText } from './messages.js';
import { providerMessages } from './provider-continuation.js';

it('preserves provider-native continuation in a durable ModelMessage, but never forwards it across providers', () => {
  const message = assistantMessageFromDecision(validateAgentModelDecision({ kind: 'complete', text: 'answer', anthropicContent: [
    { type: 'thinking', text: 'opaque', signature: 'sig' }, { type: 'redacted_thinking', data: 'cipher' }, { type: 'text', text: 'answer' },
  ] }));
  const old = assistantMessageFromDecision({ kind: 'complete', text: 'old', deepseekReasoning: 'old thinking' });
  const messages: ModelMessage[] = [old, message, { role: 'user', content: 'continue' }];
  const saved = JSON.parse(JSON.stringify(messages));
  expect(visibleAssistantText(message)).toBe('answer');
  expect(providerMessages({ provider: 'anthropic.messages' }, saved)[1]).toEqual(message);
  expect(JSON.stringify(providerMessages({ provider: 'anthropic.messages' }, saved))).not.toContain('old thinking');
  const deepseek = providerMessages({ provider: 'deepseek.chat' }, saved);
  expect(deepseek[0]).toEqual(old);
  expect(JSON.stringify(deepseek)).not.toMatch(/opaque|cipher|"signature"/);
  expect(JSON.stringify(providerMessages({ provider: 'openai.chat' }, saved))).not.toMatch(/old thinking|opaque|cipher|"signature"/);
  expect(saved).toEqual(messages);
});

it('removes orphaned reasoning-only messages and trailing Anthropic reasoning in the request projection only', () => {
  const reasoning = { type: 'reasoning' as const, text: 'opaque', providerOptions: { anthropic: { signature: 'sig' } } };
  const messages: ModelMessage[] = [{ role: 'assistant', content: [reasoning] },
    { role: 'user', content: 'hello' }, { role: 'assistant', content: [{ type: 'text', text: 'reply' }, reasoning] }];
  expect(providerMessages({ provider: 'anthropic.messages' }, messages)).toEqual([
    messages[1], { role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
  ]);
  expect(messages).toHaveLength(3);
});

it('rejects malformed or inconsistent provider continuation', () => {
  expect(() => validateAgentModelDecision({ kind: 'complete', text: 'answer', anthropicContent: [{ type: 'thinking', text: 'opaque', signature: '' }] })).toThrow('Invalid Anthropic provider continuation');
  expect(() => validateAgentModelDecision({ kind: 'complete', text: 'answer', anthropicContent: [{ type: 'text', text: 'changed' }] })).toThrow('Invalid Anthropic provider continuation');
});
