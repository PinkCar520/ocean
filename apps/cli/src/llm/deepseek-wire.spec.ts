import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModelRouter } from './model-router.js';
import { runOceanCoreLocal } from './core-local-runtime.js';
import { SessionStore, readCoreFinalText } from '../utils/session-store.js';

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])('continues native DeepSeek after two tools, without another user input (streaming=%s)', async streaming => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-deepseek-wire-'));
  const requests: any[] = [];
  const lifecycle: string[] = [];
  const streamEvents: string[] = [];
  const provider = vi.fn(async (_url, init) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    const step = requests.length;
    const calls = step <= 2 ? [{ id: 'call-' + step, type: 'function', function: { name: 'echo', arguments: JSON.stringify({ step }) } }] : undefined;
    const reasoning = 'fixture-reasoning-' + step;
    if (step > 1) {
      const prior = body.messages.filter((m: any) => m.role === 'assistant');
      expect(prior.map((m: any) => m.reasoning_content)).toEqual(Array.from({ length: step - 1 }, (_, i) => 'fixture-reasoning-' + (i + 1)));
      expect(body.messages.filter((m: any) => m.role === 'tool')).toHaveLength(step - 1);
    }
    const finish = calls ? 'tool_calls' : 'stop';
    const meta = { id: 'fixture-' + step, created: 1, model: 'deepseek-flash' };
    if (!body.stream) return Response.json({ ...meta, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: calls ? null : 'FINAL_REPLY', reasoning_content: reasoning, ...(calls && { tool_calls: calls }) }, finish_reason: finish }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } });
    const chunk = (delta: any, finish_reason: string | null = null) => 'data: ' + JSON.stringify({ ...meta, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    const response = chunk({ role: 'assistant', reasoning_content: reasoning }) +
      (calls ? chunk({ tool_calls: calls.map(call => ({ ...call, index: 0 })) }) : chunk({ content: 'FINAL_REPLY' })) +
      chunk({}, finish) + 'data: [DONE]\n\n';
    return new Response(response, { headers: { 'content-type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', provider);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  const execute = vi.fn(async (input: unknown) => ({ data: input }));
  try {
    const result = await runOceanCoreLocal({
      sessionStore: sessions, sessionId: session.id, workspace: root, prompt: 'inspect',
      runtimeDirectory: join(root, 'events'), model: createModelRouter({ deepseekModel: 'deepseek-flash', deepseekApiKey: 'fixture', deepseekBaseUrl: 'https://fixture.invalid/v1' }).getModel('deepseek-flash'),
      systemPrompt: 'test', streaming, tools: { echo: { inputSchema: z.object({ step: z.number() }), execute } },
      authorization: { evaluate: async () => 'allow' }, completion: { verify: async (_, text) => text ? ['verified'] : [] },
      onAssistantMessage: message => lifecycle.push('assistant:' + (Array.isArray(message.content) && message.content.some(part => part.type === 'tool-call') ? 'tool' : 'final')),
      onTranscript: messages => lifecycle.push('saved:' + messages.length),
      onStreamEvent: event => streamEvents.push(event.type + ('kind' in event ? ':' + event.kind : '')),
    });
    expect(result.text).toBe('FINAL_REPLY');
    expect(requests).toHaveLength(3);
    expect(execute).toHaveBeenCalledTimes(2);
    const saved = await sessions.load(session.id, root);
    expect(JSON.stringify(saved.messages)).toContain('fixture-reasoning-1');
    expect(JSON.stringify(saved.messages)).toContain('fixture-reasoning-3');
    expect(readCoreFinalText(saved, result.snapshot.runId)?.text).toBe('FINAL_REPLY');
    expect(result.snapshot.state).toBe('completed');
    expect(lifecycle).toEqual(['saved:1', 'assistant:tool', 'saved:3', 'assistant:tool', 'saved:5', 'assistant:final', 'saved:6']);
    if (streaming) {
      expect(streamEvents.filter(event => event === 'request-start')).toHaveLength(3);
      expect(streamEvents.filter(event => event === 'request-end')).toHaveLength(3);
      expect(streamEvents).toContain('block-start:thinking');
      expect(streamEvents).toContain('block-stop:text');
    } else expect(streamEvents).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
