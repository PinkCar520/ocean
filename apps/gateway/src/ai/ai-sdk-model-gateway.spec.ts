jest.mock('ai', () => ({ streamText: jest.fn(), APICallError: { isInstance: jest.fn(() => false) } }));
jest.mock('./model.factory', () => ({
  createChatModel: jest.fn(),
  createChatProviderOptions: jest.fn(() => ({
    deepseek: { thinking: { type: 'enabled' }, reasoningEffort: 'high' },
  })),
  resolveChatModelSelection: jest.fn(() => ({
    provider: 'deepseek', modelId: 'deepseek-flash', priceTier: 'offPeak',
  })),
}));
import { toUiMessage } from './ai-sdk-model-gateway';

it('feeds notebook text and images back as multimodal tool content', () => {
  const message = toUiMessage({ role: 'tool', toolCallId: 'call', toolName: 'NotebookRead', result: {
    kind: 'notebook', parts: [{ type: 'text', text: 'cell' }, { type: 'image', mediaType: 'image/png', base64: 'aGVsbG8=' }],
  } });
  expect(message.content[0]).toMatchObject({ output: { type: 'content', value: [
    { type: 'text', text: 'cell' }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'aGVsbG8=' } },
  ] } });
});

it('feeds device image reads back as multimodal tool content', () => {
  const message = toUiMessage({ role: 'tool', toolCallId: 'call', toolName: 'local_file_read', result: {
    kind: 'image', path: 'image.png', mediaType: 'image/png', base64: 'aGVsbG8=',
  } });
  expect(message.content[0]).toMatchObject({ output: { type: 'content', value: [
    { type: 'text', text: 'Image: image.png' }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'aGVsbG8=' } },
  ] } });
});

it('feeds user attachments as file and text parts (A1)', () => {
  const message = toUiMessage({ role: 'user', text: 'what is this?', attachments: [
    { kind: 'file', name: 'photo.png', mediaType: 'image/png', dataBase64: 'aGVsbG8=' },
    { kind: 'file', name: 'doc.pdf', mediaType: 'application/pdf', dataBase64: 'JVBERi0=' },
    { kind: 'text', name: 'notes.md', mediaType: 'text/markdown', text: '# hi' },
  ] });
  expect(message).toEqual({ role: 'user', content: [
    { type: 'text', text: 'what is this?' },
    { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'aGVsbG8=' }, filename: 'photo.png' },
    { type: 'file', mediaType: 'application/pdf', data: { type: 'data', data: 'JVBERi0=' }, filename: 'doc.pdf' },
    { type: 'text', text: '[Attachment: notes.md]\n# hi' },
  ] });
});

it('omits the empty text part when a user message is attachment-only', () => {
  const message = toUiMessage({ role: 'user', text: '', attachments: [
    { kind: 'text', name: 'a.txt', mediaType: 'text/plain', text: 'body' },
  ] });
  expect(message).toEqual({ role: 'user', content: [{ type: 'text', text: '[Attachment: a.txt]\nbody' }] });
  expect(toUiMessage({ role: 'user', text: 'plain' })).toEqual({ role: 'user', content: 'plain' });
});

it('preserves provider input/output and cache usage without inventing missing counters', async () => {
 const { streamText } = require('ai');
 const { AiSdkModelGateway } = await import('./ai-sdk-model-gateway.js');
 const { ConfigService } = require('@nestjs/config');
 streamText.mockReturnValue({ textStream: (async function* () { yield 'ok'; })(), toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop'), reasoningText: Promise.resolve('provider continuation'),
  totalUsage: Promise.resolve({ inputTokens: 20, outputTokens: 3, totalTokens: 23, inputTokenDetails: { cacheReadTokens: 12, cacheWriteTokens: 4 } }) });
 const result = await new AiSdkModelGateway(new ConfigService()).generate({ system: 'System instructions', messages: [{ role: 'user', text: 'hello' }] });
 expect(result.reasoning).toBe('provider continuation');
 expect(toUiMessage({ role: 'assistant', reasoning: result.reasoning, text: result.text }).content).toEqual([
  {type: 'reasoning', text: 'provider continuation'}, {type: 'text', text: 'ok'},
 ]);
 expect(result.contextBreakdown?.systemTokens).toBeGreaterThan(0);
 expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 3, totalTokens: 23, cacheReadTokens: 12, cacheWriteTokens: 4 });
 // The actual serving model is reported for step output / cost accounting.
 expect(result.model).toEqual({ provider: 'deepseek', modelId: 'deepseek-flash', priceTier: 'offPeak' });
 expect(streamText).toHaveBeenCalledWith(expect.objectContaining({
  system: 'System instructions',
  providerOptions: { deepseek: { thinking: { type: 'enabled' }, reasoningEffort: 'high' } },
 }));
});

it.each(['length', 'error', 'content-filter', 'other', 'unknown', 'tool-calls'])('rejects incomplete provider finish %s', async finishReason => {
 const { streamText } = require('ai');
 const { AiSdkModelGateway } = await import('./ai-sdk-model-gateway.js');
 const { ConfigService } = require('@nestjs/config');
 streamText.mockReturnValue({ textStream: (async function* () { yield 'partial'; })(), toolCalls: Promise.resolve([]), finishReason: Promise.resolve(finishReason) });
 await expect(new AiSdkModelGateway(new ConfigService()).generate({ messages: [{ role: 'user', text: 'hello' }] })).rejects.toThrow('Model response incomplete');
});


it('does not publish reasoning as an answer after a non-DeepSeek stream failure', async () => {
  const { streamText } = require('ai');
  const { createChatProviderOptions } = require('./model.factory');
  const { AiSdkModelGateway } = await import('./ai-sdk-model-gateway.js');
  const { ConfigService } = require('@nestjs/config');
  createChatProviderOptions.mockReturnValueOnce(undefined);
  const failure = new Error('provider stream interrupted');
  const onDelta = jest.fn();
  streamText.mockReturnValue({
    textStream: (async function* () { yield 'partial'; throw failure; })(),
    reasoningText: Promise.resolve('not an answer'),
    toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop'),
  });
  await expect(new AiSdkModelGateway(new ConfigService()).generate({ messages: [], onDelta })).rejects.toBe(failure);
  expect(onDelta.mock.calls).toEqual([['partial']]);
});

it('rejects a tool projection failure even after visible text', async () => {
  const { streamText } = require('ai');
  const { AiSdkModelGateway } = await import('./ai-sdk-model-gateway.js');
  const { ConfigService } = require('@nestjs/config');
  const failure = new Error('tool call projection failed');
  streamText.mockReturnValue({
    textStream: (async function* () { yield 'partial'; })(),
    get toolCalls() { return Promise.reject(failure); },
    finishReason: Promise.resolve('stop'),
  });
  await expect(new AiSdkModelGateway(new ConfigService()).generate({ messages: [] })).rejects.toBe(failure);
});

it('retains an SDK error callback even when the text iterator terminates normally', async () => {
  const { streamText } = require('ai');
  const { AiSdkModelGateway } = await import('./ai-sdk-model-gateway.js');
  const { ConfigService } = require('@nestjs/config');
  const failure = new Error('upstream stream failure');
  const onDelta = jest.fn();
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    streamText.mockImplementationOnce((options: { onError: (value: { error: unknown }) => void }) => ({
      textStream: (async function* () { yield 'partial'; options.onError({ error: failure }); })(),
      toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop'),
    }));
    await expect(new AiSdkModelGateway(new ConfigService()).generate({ messages: [], onDelta })).rejects.toBe(failure);
    expect(onDelta.mock.calls).toEqual([['partial']]);
  } finally {
    log.mockRestore();
  }
});

it('does not return a successful result after a cancellation during streaming', async () => {
  const { streamText } = require('ai');
  const { AiSdkModelGateway } = await import('./ai-sdk-model-gateway.js');
  const { ConfigService } = require('@nestjs/config');
  const controller = new AbortController();
  const failure = new Error('cancelled by caller');
  const onDelta = jest.fn(() => controller.abort(failure));
  streamText.mockReturnValue({
    textStream: (async function* () { yield 'first'; yield 'late'; })(),
    toolCalls: Promise.resolve([]), finishReason: Promise.resolve('stop'),
  });
  await expect(new AiSdkModelGateway(new ConfigService()).generate({ messages: [], onDelta, signal: controller.signal })).rejects.toBe(failure);
  expect(onDelta.mock.calls).toEqual([['first']]);
});
