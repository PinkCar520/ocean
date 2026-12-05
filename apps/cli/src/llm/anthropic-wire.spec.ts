import { expect, it, vi } from 'vitest';
import { createAnthropic } from '@ai-sdk/anthropic';
import { z } from 'zod';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOceanCoreLocal } from './core-local-runtime.js';
import { SessionStore, readCoreFinalText } from '../utils/session-store.js';

it.each([false, true])('round trips signed Anthropic thinking and redacted blocks through the real SDK (streaming=%s)', async streaming => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-anthropic-wire-'));
  const requests: any[] = [];
  const signed = { type: 'thinking', thinking: 'fixture thinking', signature: 'fixture-signature' };
  const redacted = { type: 'redacted_thinking', data: 'fixture-encrypted-data' };
  const modelId = 'claude-sonnet-4-6';
  const nativeCalls = ['a', 'b'].map(value => ({ type: 'tool_use', id: 'toolu_' + value, name: 'echo', input: { value } }));
  const fetcher: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    const step = requests.length;
    const tool = step === 1;
    if (!tool) {
      expect(body.messages.find((message: any) => message.role === 'assistant').content).toEqual([
        signed, redacted, ...nativeCalls,
      ]);
      const receipts = body.messages.flatMap((message: any) => message.content).filter((part: any) => part.type === 'tool_result');
      expect(receipts.map((part: any) => part.tool_use_id)).toEqual(['toolu_a', 'toolu_b']);
      expect(body.messages.filter((message: any) => message.role === 'assistant')).toHaveLength(1);
    }
    const content = tool ? [signed, redacted, ...nativeCalls] : [{ type: 'text', text: 'FINAL_REPLY' }];
    const message = { id: 'msg_fixture_' + step, type: 'message', role: 'assistant', model: modelId, content, stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 20, output_tokens: 10 } };
    if (!body.stream) return Response.json(message);
    const event = (value: Record<string, unknown>) => 'event: ' + value.type + '\ndata: ' + JSON.stringify(value) + '\n\n';
    const events: Record<string, unknown>[] = [{ type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } }];
    if (tool) {
      events.push(
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: signed.thinking } },
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: signed.signature } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: redacted }, { type: 'content_block_stop', index: 1 },
        ...nativeCalls.flatMap((call, i) => [
          { type: 'content_block_start', index: i + 2, content_block: { ...call, input: {} } },
          { type: 'content_block_delta', index: i + 2, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } },
          { type: 'content_block_stop', index: i + 2 },
        ]));
    } else events.push({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'FINAL_REPLY' } }, { type: 'content_block_stop', index: 0 });
    events.push({ type: 'message_delta', delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 10 } }, { type: 'message_stop' });
    return new Response(events.map(event).join(''), { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const sessions = new SessionStore(join(root, 'sessions')), session = await sessions.create(root);
    const execute = vi.fn(async (_input: unknown) => ({ ok: true }));
    const reply = await runOceanCoreLocal({ sessionStore: sessions, sessionId: session.id, workspace: root,
      runtimeDirectory: join(root, 'events'), prompt: 'inspect', maxSteps: 4, streaming,
      model: createAnthropic({ apiKey: 'fixture', baseURL: 'https://fixture.invalid/v1', fetch: fetcher })(modelId),
      systemPrompt: 'test', tools: { echo: { inputSchema: z.object({ value: z.string() }), execute } },
      authorization: { evaluate: async () => 'allow' }, completion: { verify: async (_, text) => text ? ['verified'] : [] },
    });
    expect(reply.text).toBe('FINAL_REPLY');
    expect(requests).toHaveLength(2);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls.map(call => call[0])).toEqual([{ value: 'a' }, { value: 'b' }]);
    const restored = await new SessionStore(join(root, 'sessions')).loadPersisted(session.id, root);
    expect(restored.messages.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
    expect(restored.messages[1].providerOptions?.ocean?.messageGroupId).toBe(restored.messages[3].providerOptions?.ocean?.messageGroupId);
    expect(restored.messages[1].providerOptions?.ocean?.messageGroupId).toBeTruthy();
    expect(restored.messages[1].providerOptions?.ocean?.providerMessageId).toBe('msg_fixture_1');
    expect(restored.messages[3].providerOptions?.ocean?.providerMessageId).toBe('msg_fixture_1');
    expect(restored.messages[5].providerOptions?.ocean?.providerMessageId).toBe('msg_fixture_2');
    expect(JSON.stringify(requests[1])).not.toContain('providerMessageId');
    expect(JSON.stringify(restored.messages)).toContain(signed.signature);
    expect(JSON.stringify(restored.messages)).toContain(redacted.data);
    expect(readCoreFinalText(restored, reply.snapshot.runId)?.text).toBe('FINAL_REPLY');
  } finally { await rm(root, { recursive: true, force: true }); }
});
