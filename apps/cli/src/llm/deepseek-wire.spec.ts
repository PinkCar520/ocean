import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { simulateReadableStream } from 'ai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModelRouter } from './model-router.js';
import { runOceanCoreLocal } from './core-local-runtime.js';
import { SessionStore, readCoreFinalText } from '../utils/session-store.js';

afterEach(() => vi.unstubAllGlobals());

it.each(['json', 'sse', 'fragmented-sse'] as const)('continues native DeepSeek after two tools, without another user input (%s)', async mode => {
  const streaming = mode !== 'json';
  const root = await mkdtemp(join(tmpdir(), 'ocean-deepseek-wire-'));
  const requests: any[] = [];
  const lifecycle: string[] = [];
  const streamEvents: string[] = [];
  const provider = vi.fn(async (_url, init) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    const step = requests.length;
    const calls = step <= 2 ? [{ id: 'call-' + step, type: 'function', function: { name: 'echo', arguments: JSON.stringify({ step }) } }] : undefined;
    const reasoning = 'fixture-reasoning-' + step + '-推理';
    if (step > 1) {
      const prior = body.messages.filter((m: any) => m.role === 'assistant');
      expect(prior.map((m: any) => m.reasoning_content)).toEqual(Array.from({ length: step - 1 }, (_, i) => 'fixture-reasoning-' + (i + 1) + '-推理'));
      const receipts = body.messages.filter((m: any) => m.role === 'tool');
      expect(receipts.map((m: any) => m.tool_call_id)).toEqual(Array.from({ length: step - 1 }, (_, i) => 'call-' + (i + 1)));
      for (let i = 0; i < receipts.length; i++) expect(JSON.stringify(receipts[i].content)).toContain(String(i + 1));
    }
    const finish = calls ? 'tool_calls' : 'stop';
    const meta = { id: 'fixture-' + step, created: 1, model: 'deepseek-flash' };
    if (!body.stream) return Response.json({ ...meta, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: calls ? null : 'FINAL_REPLY', reasoning_content: reasoning, ...(calls && { tool_calls: calls }) }, finish_reason: finish }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } });
    const chunk = (delta: any, finish_reason: string | null = null) => 'data: ' + JSON.stringify({ ...meta, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    const response = chunk({ role: 'assistant', reasoning_content: reasoning }) +
      (calls ? chunk({ tool_calls: calls.map(call => ({ ...call, index: 0 })) }) : chunk({ content: 'FINAL_REPLY' })) +
      chunk({}, finish) + 'data: [DONE]\n\n';
    if (mode !== 'fragmented-sse') return new Response(response, { headers: { 'content-type': 'text/event-stream' } });
    // Split at two independent layers: provider delta boundaries and transport
    // byte boundaries (including JSON, SSE delimiters and UTF-8 code points).
    const parts = [chunk({ role: 'assistant', reasoning_content: 'fixture-reasoning-' }),
      chunk({ reasoning_content: step + '-推理' })];
    if (calls) {
      const call = calls[0];
      const args = call.function.arguments;
      parts.push(chunk({ tool_calls: [{ index: 0, id: call.id, type: 'function',
        function: { name: call.function.name, arguments: args.slice(0, 4) } }] }));
      parts.push(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(4) } }] }));
    } else {
      parts.push(chunk({ content: 'FINAL_' }), chunk({ content: 'REPLY' }));
    }
    parts.push(chunk({}, finish), 'data: [DONE]\n\n');
    const bytes = new TextEncoder().encode(parts.join(''));
    const fragments: Uint8Array[] = [];
    // Single-byte chunks force the decoder to handle incomplete multibyte text.
    for (let i = 0; i < bytes.length; i++) fragments.push(bytes.slice(i, i + 1));
    return new Response(simulateReadableStream({ chunks: fragments, initialDelayInMs: null, chunkDelayInMs: null }),
      { headers: { 'content-type': 'text/event-stream' } });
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
    expect(execute.mock.calls.map(call => call[0])).toEqual([{ step: 1 }, { step: 2 }]);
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


// Use the native provider's HTTP error parser, rather than mocking streamText.
// Core deliberately disables implicit SDK retries; an ambiguous error must
// not repeat a settled local tool or fabricate a completed turn.
it.each([400, 429, 500])('provider faults after a settled tool preserve its receipt (HTTP %s)', async status => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-deepseek-fault-'));
  const requests: any[] = [];
  const errorMessage = 'fixture provider rejected continuation';
  const provider = vi.fn(async (_url, init) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (requests.length > 1) {
      const receipt = body.messages.find((m: any) => m.role === 'tool');
      expect(receipt?.tool_call_id).toBe('settled-call');
      expect(body.messages.find((m: any) => m.role === 'assistant')?.reasoning_content).toBe('opaque continuation');
      return Response.json({ error: { message: errorMessage, type: 'fixture_error', code: 'fixture_error' } }, { status });
    }
    const event = (delta: any, finish_reason: string | null = null) => 'data: ' + JSON.stringify({
      id: 'fault-fixture', object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n';
    return new Response(event({ role: 'assistant', reasoning_content: 'opaque continuation' }) +
      event({ tool_calls: [{ index: 0, id: 'settled-call', type: 'function',
        function: { name: 'echo', arguments: '{"step":1}' } }] }) +
      event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', provider);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  const execute = vi.fn(async (input: unknown) => ({ data: input }));
  const verify = vi.fn(async () => ['verified']);
  try {
    await expect(runOceanCoreLocal({
      sessionStore: sessions, sessionId: session.id, workspace: root, prompt: 'inspect',
      runtimeDirectory: join(root, 'events'),
      model: createModelRouter({ deepseekModel: 'deepseek-flash', deepseekApiKey: 'fixture', deepseekBaseUrl: 'https://fixture.invalid/v1' }).getModel('deepseek-flash'),
      systemPrompt: 'test', streaming: true,
      tools: { echo: { inputSchema: z.object({ step: z.number() }), execute } },
      authorization: { evaluate: async () => 'allow' }, completion: { verify },
    })).rejects.toThrow(new RegExp('HTTP ' + status + '.*' + errorMessage));
    expect(requests).toHaveLength(2);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toEqual({ step: 1 });
    expect(verify).not.toHaveBeenCalled();
    const saved = await sessions.load(session.id, root);
    expect(saved.messages.map(message => message.role)).toEqual(['user', 'assistant', 'tool']);
    expect(JSON.stringify(saved.messages)).toContain('settled-call');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['length', 'broken-transport'] as const)('does not execute an incomplete provider tool call (%s)', async fault => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-deepseek-incomplete-'));
  const event = (delta: any, finish_reason: string | null = null) => 'data: ' + JSON.stringify({
    id: 'incomplete-fixture', object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash',
    choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n';
  const partial = event({ role: 'assistant', reasoning_content: 'opaque' }) +
    event({ tool_calls: [{ index: 0, id: 'partial-call', type: 'function',
      function: { name: 'echo', arguments: '{"step":' } }] });
  const provider = vi.fn(async () => {
    const stream = fault === 'length'
      ? simulateReadableStream({ chunks: [new TextEncoder().encode(partial + event({}, 'length') + 'data: [DONE]\n\n')], initialDelayInMs: null, chunkDelayInMs: null })
      : new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new TextEncoder().encode(partial)); },
        pull(controller) { controller.error(new Error('fixture transport disconnected')); },
      });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', provider);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  const execute = vi.fn(async (input: unknown) => ({ data: input }));
  const verify = vi.fn(async () => ['verified']);
  try {
    await expect(runOceanCoreLocal({
      sessionStore: sessions, sessionId: session.id, workspace: root, prompt: 'inspect',
      runtimeDirectory: join(root, 'events'),
      model: createModelRouter({ deepseekModel: 'deepseek-flash', deepseekApiKey: 'fixture', deepseekBaseUrl: 'https://fixture.invalid/v1' }).getModel('deepseek-flash'),
      systemPrompt: 'test', streaming: true,
      tools: { echo: { inputSchema: z.object({ step: z.number() }), execute } },
      authorization: { evaluate: async () => 'allow' }, completion: { verify },
    })).rejects.toThrow();
    expect(provider).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    const saved = await sessions.load(session.id, root);
    expect(saved.messages.map(message => message.role)).toEqual(['user']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
