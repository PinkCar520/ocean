import { beforeEach, describe, expect, it, vi } from 'vitest';
const stream = vi.hoisted(() => vi.fn());
vi.mock('ai', () => ({ streamText: stream }));
import { createAiSdkStreamingModelPort } from './core-streaming-model-adapter.js';
import type { ContentStreamEvent } from './contentStream.js';
async function* chunks(...parts: unknown[]) { yield* parts; }

describe('streaming Agent Core model adapter', () => {
 beforeEach(() => stream.mockReset());
 it.each(['length', 'error', 'content-filter', 'other', 'unknown', 'tool-calls'])('rejects incomplete stream finish %s', async finishReason => {
  stream.mockReturnValueOnce({ fullStream: chunks(), toolCalls: Promise.resolve([]), finishReason: Promise.resolve(finishReason) });
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: 'system', tools: {} });
  await expect(port.next([{ role: 'user', content: 'hello' }])).rejects.toThrow('Model response incomplete');
 });
 it('streams text while keeping tool execution outside the provider', async () => {
  const execute = vi.fn();
  stream.mockReturnValueOnce({
   fullStream: chunks(),
   toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop'),
  });
  const onText = vi.fn();
  const port = createAiSdkStreamingModelPort({
   model: {} as any,
   systemPrompt: 'system',
   tools: { echo: { inputSchema: {}, execute } },
   onText,
  });
  const decision = await port.next([{ role: 'user', content: 'hello' }]);
  expect(decision).toEqual({ kind: 'complete', text: '' });
  expect(stream.mock.calls[0][0].tools.echo.execute).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
 });
 it('narrows each request to the intersection of active Skill scopes, including empty', async () => {
  stream.mockReturnValue({ fullStream: chunks(), toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop') });
  const execute = vi.fn();
  const port = createAiSdkStreamingModelPort({
   model: {} as any, systemPrompt: 'system',
   tools: { read: { inputSchema: {}, execute }, write: { inputSchema: {}, execute } },
  });
  const messages = [{ role: 'user' as const, content: 'hello' }];
  await port.next(messages, undefined, { skillToolScopes: [null] });
  await port.next(messages, undefined, { skillToolScopes: [['read', 'write'], ['read']] });
  await port.next(messages, undefined, { skillToolScopes: [[]] });
  expect(stream.mock.calls.map(call => call[0].activeTools)).toEqual([undefined, ['read'], []]);
  expect(stream.mock.calls[2][0].tools.read.execute).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
 });
});


it('surfaces the actual provider failure rather than the secondary no-output exception', async () => {
  stream.mockImplementationOnce(options => ({
    fullStream: chunks({ type: 'error', error: { statusCode: 400, message: 'Missing reasoning_content' } }),
    get toolCalls() { throw new Error('No output generated. Check the stream for errors.'); },
  }));
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: 'system', tools: {} });
  await expect(port.next([{ role: 'user', content: 'inspect' }])).rejects.toThrow('HTTP 400): Missing reasoning_content');
});
it('retains native DeepSeek reasoning deltas as continuation data, not visible text', async () => {
  stream.mockImplementationOnce(() => ({
    fullStream: chunks({ type: 'reasoning-start', id: 'r' },
      { type: 'reasoning-delta', id: 'r', text: 'opaque-' },
      { type: 'reasoning-delta', id: 'r', text: 'continuation' }, { type: 'reasoning-end', id: 'r' }),
    toolCalls: Promise.resolve([{ toolCallId: 'one', toolName: 'echo', input: {} }]),
    finishReason: Promise.resolve('tool-calls'),
  }));
  const onText = vi.fn();
  const port = createAiSdkStreamingModelPort({ model: { provider: 'deepseek.chat' } as any, systemPrompt: 'system', tools: {}, onText });
  expect(await port.next([{ role: 'user', content: 'inspect' }])).toMatchObject({ kind: 'tools', deepseekReasoning: 'opaque-continuation' });
  expect(onText).not.toHaveBeenCalled();
});


it('publishes ordered content block events, with no reasoning or partial tool arguments in the UI', async () => {
  stream.mockReturnValueOnce({
    fullStream: chunks(
      { type: 'text-start', id: 'a' }, { type: 'text-delta', id: 'a', text: 'First' },
      { type: 'text-end', id: 'a' },
      { type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', text: 'OPAQUE' },
      { type: 'reasoning-end', id: 'r' },
      { type: 'tool-input-start', id: 't', toolName: 'echo' },
      { type: 'tool-input-delta', id: 't', delta: '{"private":true}' }, { type: 'tool-input-end', id: 't' },
      { type: 'text-start', id: 'b' }, { type: 'text-delta', id: 'b', text: ' second' }, { type: 'text-end', id: 'b' }),
    toolCalls: Promise.resolve([{ toolCallId: 't', toolName: 'echo', input: { private: true } }]),
    finishReason: Promise.resolve('tool-calls'),
  });
  const seen: ContentStreamEvent[] = [];
  const onText = vi.fn();
  const execute = vi.fn();
  const port = createAiSdkStreamingModelPort({ model: { provider: 'deepseek.chat' } as any, systemPrompt: '', tools: { echo: { execute } }, onText, onStreamEvent: event => seen.push(event) });
  expect(await port.next([])).toMatchObject({ kind: 'tools', text: 'First second', deepseekReasoning: 'OPAQUE' });
  expect(seen.map(event => event.type)).toEqual(['request-start', 'block-start', 'block-delta', 'block-stop', 'block-start', 'block-delta', 'block-stop', 'block-start', 'block-delta', 'block-stop', 'block-start', 'block-delta', 'block-stop', 'request-end']);
  expect(seen.filter(event => event.type === 'block-delta').map(event => event.length)).toEqual([5, 6, 16, 7]);
  expect(JSON.stringify(seen)).not.toContain('OPAQUE');
  expect(JSON.stringify(seen)).not.toContain('private');
  expect(onText.mock.calls.flat()).toEqual(['First', ' second']);
  expect(execute).not.toHaveBeenCalled();
});

it.each([
  { parts: [{ type: 'text-delta', id: 'missing', text: 'orphan' }] },
  { parts: [{ type: 'text-start', id: 'open' }, { type: 'text-delta', id: 'open', text: 'partial' }] },
])('rejects malformed or unfinished content blocks', async ({ parts }) => {
  stream.mockReturnValueOnce({ fullStream: chunks(...parts), toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop') });
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: '', tools: {} });
  await expect(port.next([])).rejects.toThrow(/content (delta|block)|unfinished content block/);
});


it('retains signed and redacted Anthropic reasoning from stream metadata without publishing it to UI', async () => {
  stream.mockReturnValueOnce({ fullStream: chunks(
    { type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', text: 'opaque' },
    { type: 'reasoning-delta', id: 'r', text: '', providerMetadata: { anthropic: { signature: 'signature-fixture' } } },
    { type: 'reasoning-end', id: 'r' },
    { type: 'reasoning-start', id: 'x', providerMetadata: { anthropic: { redactedData: 'cipher-fixture' } } },
    { type: 'reasoning-end', id: 'x' },
    { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', text: 'answer' }, { type: 'text-end', id: 't' }),
    toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop') });
  const events: ContentStreamEvent[] = [];
  const port = createAiSdkStreamingModelPort({ model: { provider: 'anthropic.messages' } as any, systemPrompt: '', tools: {}, onStreamEvent: event => events.push(event) });
  expect(await port.next([])).toEqual({ kind: 'complete', text: 'answer', anthropicContent: [
    { type: 'thinking', text: 'opaque', signature: 'signature-fixture' },
    { type: 'redacted_thinking', data: 'cipher-fixture' },
    { type: 'text', text: 'answer' },
  ] });
  expect(JSON.stringify(events)).not.toMatch(/opaque|signature-fixture|cipher-fixture/);
});

it('refuses an incomplete Anthropic thinking signature before any tool dispatch', async () => {
  stream.mockReturnValueOnce({ fullStream: chunks({ type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', text: 'opaque' }, { type: 'reasoning-end', id: 'r' }),
    toolCalls: Promise.resolve([{ toolCallId: 'call', toolName: 'echo', input: {} }]), finishReason: Promise.resolve('tool-calls') });
  const port = createAiSdkStreamingModelPort({ model: { provider: 'anthropic.messages' } as any, systemPrompt: '', tools: {} });
  await expect(port.next([])).rejects.toThrow('missing valid continuation metadata');
});


it('retries only a pre-content initial request, then publishes text exactly once', async () => {
  stream.mockReset();
  stream.mockReturnValueOnce({ fullStream: chunks({ type: 'error', error: { statusCode: 529, responseHeaders: { 'retry-after': '0' }, message: 'overloaded' } }) });
  stream.mockReturnValueOnce({ fullStream: chunks({ type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', text: 'answer' }, { type: 'text-end', id: 't' },
    { type: 'finish-step', response: { id: 'msg_native' } }), toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop') });
  const onText = vi.fn();
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: '', tools: {}, onText });
  expect(await port.next([{ role: 'user', content: 'hello' }])).toEqual({ kind: 'complete', text: 'answer', providerMessageId: 'msg_native' });
  expect(stream).toHaveBeenCalledTimes(2);
  expect(onText.mock.calls).toEqual([['answer']]);
});
it('does not retry after any content block started', async () => {
  stream.mockReset();
  stream.mockReturnValueOnce({ fullStream: chunks({ type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', text: 'partial' }, { type: 'error', error: { statusCode: 500, responseHeaders: { 'retry-after': '0' }, message: 'broken' } }) });
  const onText = vi.fn();
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: '', tools: {}, onText });
  await expect(port.next([{ role: 'user', content: 'hello' }])).rejects.toThrow('HTTP 500');
  expect(stream).toHaveBeenCalledTimes(1);
  expect(onText.mock.calls).toEqual([['partial']]);
});


it('uses reference shell names for streaming requests and stable host dispatch', async () => {
  stream.mockReset();
  stream.mockReturnValueOnce({ fullStream: chunks(), toolCalls: Promise.resolve([{ toolCallId: 'shell', toolName: 'PowerShell', input: { command: 'Get-Location' } }]), finishReason: Promise.resolve('tool-calls') });
  const execute = vi.fn();
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: '', tools: { bash: { inputSchema: {}, execute }, powershell: { inputSchema: {}, execute } } });
  expect(await port.next([{ role: 'user', content: 'inspect' }], undefined, { skillToolScopes: [['powershell']] })).toMatchObject({ kind: 'tools', calls: [{ id: 'shell', name: 'powershell' }] });
  const request = stream.mock.calls[0][0];
  expect(Object.keys(request.tools)).toEqual(['Bash', 'PowerShell']);
  expect(request.activeTools).toEqual(['PowerShell']);
  expect(request.tools.PowerShell.execute).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
});


it('rejects a provider attempt to invoke the legacy checkpoint-dependent Git commit', async () => {
  stream.mockReset();
  const execute = vi.fn();
  stream.mockReturnValueOnce({ fullStream: chunks(), toolCalls: Promise.resolve([{ toolCallId: 'legacy', toolName: 'local_git', input: { action: 'commit', message: 'test' } }]), finishReason: Promise.resolve('tool-calls') });
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: '', tools: { local_git: { inputSchema: {}, execute }, bash: { inputSchema: {}, execute } } });
  await expect(port.next([{ role: 'user', content: 'commit' }])).rejects.toThrow('Legacy local_git is not a model tool');
  stream.mockReturnValueOnce({ fullStream: chunks(), toolCalls: Promise.resolve([{ toolCallId: 'alias', toolName: 'bash', input: { command: 'git status' } }]), finishReason: Promise.resolve('tool-calls') });
  await expect(port.next([{ role: 'user', content: 'inspect' }])).rejects.toThrow('Internal shell tool alias is not a model tool');
  expect(execute).not.toHaveBeenCalled();
});

it('hands reasoning text to the dedicated observer only', async () => {
  stream.mockReset();
  const signed = { anthropic: { signature: 'signature-fixture' } };
  stream.mockReturnValueOnce({ fullStream: chunks(
    { type: 'reasoning-start', id: 'r', providerMetadata: signed },
    { type: 'reasoning-delta', id: 'r', text: 'opaque', providerMetadata: signed },
    { type: 'reasoning-end', id: 'r', providerMetadata: signed },
    { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', text: 'answer' }, { type: 'text-end', id: 't' }),
    toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop') });
  const reasoning: string[] = [];
  const events: ContentStreamEvent[] = [];
  const port = createAiSdkStreamingModelPort({
    model: { provider: 'anthropic.messages' } as any, systemPrompt: '', tools: {},
    onReasoning: delta => reasoning.push(delta),
    onStreamEvent: event => events.push(event),
  });
  await port.next([]);
  expect(reasoning).toEqual(['opaque']);
  // The general stream stays free of reasoning text, as before.
  expect(JSON.stringify(events)).not.toMatch(/opaque/);
});
