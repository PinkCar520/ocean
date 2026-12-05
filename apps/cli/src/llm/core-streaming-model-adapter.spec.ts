import { beforeEach, describe, expect, it, vi } from 'vitest';
const stream = vi.hoisted(() => vi.fn());
vi.mock('ai', () => ({ streamText: stream }));
import { createAiSdkStreamingModelPort } from './core-streaming-model-adapter.js';

describe('streaming Agent Core model adapter', () => {
 beforeEach(() => stream.mockReset());
 it.each(['length', 'error', 'content-filter', 'other', 'unknown', 'tool-calls'])('rejects incomplete stream finish %s', async finishReason => {
  stream.mockReturnValueOnce({ consumeStream: async () => undefined, toolCalls: Promise.resolve([]), finishReason: Promise.resolve(finishReason) });
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: 'system', tools: {} });
  await expect(port.next([{ role: 'user', content: 'hello' }])).rejects.toThrow('Model response incomplete');
 });
 it('streams text while keeping tool execution outside the provider', async () => {
  const execute = vi.fn();
  stream.mockReturnValueOnce({
   consumeStream: async () => undefined,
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
  stream.mockReturnValue({ consumeStream: async () => undefined, toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop') });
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
    consumeStream: async () => { options.onError({ error: { statusCode: 400, message: 'Missing reasoning_content' } }); },
    get toolCalls() { throw new Error('No output generated. Check the stream for errors.'); },
  }));
  const port = createAiSdkStreamingModelPort({ model: {} as any, systemPrompt: 'system', tools: {} });
  await expect(port.next([{ role: 'user', content: 'inspect' }])).rejects.toThrow('HTTP 400): Missing reasoning_content');
});
it('retains native DeepSeek reasoning deltas as continuation data, not visible text', async () => {
  stream.mockImplementationOnce(options => ({
    consumeStream: async () => {
      options.onChunk({ chunk: { type: 'reasoning-delta', text: 'opaque-' } });
      options.onChunk({ chunk: { type: 'reasoning-delta', text: 'continuation' } });
    },
    toolCalls: Promise.resolve([{ toolCallId: 'one', toolName: 'echo', input: {} }]),
    finishReason: Promise.resolve('tool-calls'),
  }));
  const onText = vi.fn();
  const port = createAiSdkStreamingModelPort({ model: { provider: 'deepseek.chat' } as any, systemPrompt: 'system', tools: {}, onText });
  expect(await port.next([{ role: 'user', content: 'inspect' }])).toMatchObject({ kind: 'tools', deepseekReasoning: 'opaque-continuation' });
  expect(onText).not.toHaveBeenCalled();
});
