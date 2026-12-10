import { beforeEach, describe, expect, it, vi } from 'vitest';

const generate = vi.hoisted(() => vi.fn());
vi.mock('ai', () => ({ generateText: generate }));

import { createAiSdkModelPort } from './core-model-adapter.js';

describe('AI SDK portable Agent Core adapter', () => {
 beforeEach(() => generate.mockReset());
 it.each(['length', 'error', 'content-filter', 'other', 'unknown', 'tool-calls'])('rejects incomplete model finish %s instead of completion', async finishReason => {
  generate.mockResolvedValueOnce({ finishReason, text: 'partial', toolCalls: [] });
  const port = createAiSdkModelPort({ model: {} as any, systemPrompt: 'system', tools: {} });
  await expect(port.next([{ role: 'user', content: 'hello' }])).rejects.toThrow('Model response incomplete');
 });
 it('uses actual tool calls even if the provider reports stop', async () => {
  generate.mockResolvedValueOnce({ finishReason: 'stop', text: '', toolCalls: [{ toolCallId: 'one', toolName: 'echo', input: {} }] });
  const port = createAiSdkModelPort({ model: {} as any, systemPrompt: 'system', tools: {} });
  expect(await port.next([{ role: 'user', content: 'hello' }])).toMatchObject({ kind: 'tools' });
 });
 it('passes tool schemas to the model but never exposes executors', async () => {
  const execute = vi.fn();
  generate.mockResolvedValueOnce({
   finishReason: 'tool-calls', text: 'Preparing echo.', toolCalls: [{ toolCallId: 'call', toolName: 'echo', input: { message: 'hi' } }],
  });
  const port = createAiSdkModelPort({
   model: {} as any,
   systemPrompt: 'system',
   tools: { echo: { description: 'Echo', inputSchema: {}, execute } },
  });
  const decision = await port.next([{ role: 'user', content: 'echo' }]);
  expect(decision).toEqual({ kind: 'tools', text: 'Preparing echo.', calls: [{ id: 'call', name: 'echo', input: { message: 'hi' } }] });
  expect(generate.mock.calls[0][0].tools.echo.execute).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
 });
 it('narrows each request to the intersection of active Skill scopes, including empty', async () => {
  generate.mockResolvedValue({ finishReason: 'stop', text: 'done', toolCalls: [] });
  const execute = vi.fn();
  const port = createAiSdkModelPort({
   model: {} as any, systemPrompt: 'system',
   tools: { read: { inputSchema: {}, execute }, write: { inputSchema: {}, execute } },
  });
  const messages = [{ role: 'user' as const, content: 'hello' }];
  await port.next(messages, undefined, { skillToolScopes: [null] });
  await port.next(messages, undefined, { skillToolScopes: [['read', 'write'], ['read']] });
  await port.next(messages, undefined, { skillToolScopes: [[]] });
  expect(generate.mock.calls.map(call => call[0].activeTools)).toEqual([undefined, ['read'], []]);
  expect(generate.mock.calls[2][0].tools.read.execute).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
 });
});


it('keeps native Anthropic signed and redacted blocks in generateText content', async () => {
  generate.mockResolvedValueOnce({ finishReason: 'stop', text: 'answer', toolCalls: [], content: [
    { type: 'reasoning', text: 'opaque', providerMetadata: { anthropic: { signature: 'sig' } } },
    { type: 'reasoning', text: '', providerMetadata: { anthropic: { redactedData: 'cipher' } } },
    { type: 'text', text: 'answer' },
  ] });
  const port = createAiSdkModelPort({ model: { provider: 'anthropic.messages' } as any, systemPrompt: '', tools: {} });
  expect(await port.next([])).toEqual({ kind: 'complete', text: 'answer', anthropicContent: [
    { type: 'thinking', text: 'opaque', signature: 'sig' }, { type: 'redacted_thinking', data: 'cipher' }, { type: 'text', text: 'answer' },
  ] });
});


it('retries a transient initial HTTP request once with unchanged messages and retains the response identity', async () => {
  generate.mockReset();
  generate.mockRejectedValueOnce({ statusCode: 429, responseHeaders: { 'retry-after': '0' } });
  generate.mockResolvedValueOnce({ finishReason: 'stop', text: 'done', toolCalls: [], response: { id: 'msg_native' } });
  const port = createAiSdkModelPort({ model: {} as any, systemPrompt: '', tools: {} });
  expect(await port.next([{ role: 'user', content: 'hello' }])).toEqual({ kind: 'complete', text: 'done', providerMessageId: 'msg_native' });
  expect(generate).toHaveBeenCalledTimes(2);
  expect(generate.mock.calls[0][0]).toEqual(generate.mock.calls[1][0]);
});


it('publishes reference shell names but dispatches the stable host identity under Skill scopes', async () => {
  generate.mockReset();
  generate.mockResolvedValueOnce({ finishReason: 'tool-calls', text: '', toolCalls: [{ toolCallId: 'new', toolName: 'Bash', input: { command: 'git status' } }] });
  const execute = vi.fn();
  const port = createAiSdkModelPort({ model: {} as any, systemPrompt: '', tools: { bash: { inputSchema: {}, execute }, powershell: { inputSchema: {}, execute } } });
  const history = [
    { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: 'old', toolName: 'bash', input: { command: 'git log' } }] },
    { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'old', toolName: 'bash', output: { type: 'text' as const, value: 'receipt' } }] },
    { role: 'user' as const, content: 'continue' },
  ];
  const before = JSON.stringify(history);
  expect(await port.next(history, undefined, { skillToolScopes: [['bash']] })).toMatchObject({ kind: 'tools', calls: [{ id: 'new', name: 'bash', input: { command: 'git status' } }] });
  const request = generate.mock.calls[0][0];
  expect(Object.keys(request.tools)).toEqual(['Bash', 'PowerShell']);
  expect(request.activeTools).toEqual(['Bash']);
  expect(request.messages[0].content[0]).toMatchObject({ toolName: 'Bash', toolCallId: 'old' });
  expect(request.messages[1].content[0]).toMatchObject({ toolName: 'Bash', toolCallId: 'old' });
  expect(JSON.stringify(history)).toBe(before);
  expect(request.tools.Bash.execute).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
});


it('removes checkpoint-dependent Git mutations from the model contract without changing the host definition', async () => {
  generate.mockReset();
  const execute = vi.fn();
  const originalSchema = { legacy: true };
  const hostTools = { local_git: { inputSchema: originalSchema, execute }, bash: { inputSchema: {}, execute } };
  const port = createAiSdkModelPort({ model: {} as any, systemPrompt: '', tools: hostTools });
  generate.mockResolvedValueOnce({ finishReason: 'tool-calls', text: '', toolCalls: [{ toolCallId: 'git', toolName: 'local_git', input: { action: 'commit', paths: ['file.ts'], message: 'unsafe' } }] });
  await expect(port.next([{ role: 'user', content: 'commit' }])).rejects.toThrow('Legacy local_git is not a model tool');
  expect(Object.keys(generate.mock.calls[0][0].tools)).toEqual(['Bash']);
  generate.mockResolvedValueOnce({ finishReason: 'tool-calls', text: '', toolCalls: [{ toolCallId: 'read', toolName: 'local_git', input: { action: 'status' } }] });
  await expect(port.next([{ role: 'user', content: 'inspect' }])).rejects.toThrow('Legacy local_git is not a model tool');
  generate.mockResolvedValueOnce({ finishReason: 'tool-calls', text: '', toolCalls: [{ toolCallId: 'alias', toolName: 'bash', input: { command: 'git status' } }] });
  await expect(port.next([{ role: 'user', content: 'inspect' }])).rejects.toThrow('Internal shell tool alias is not a model tool');
  expect(hostTools.local_git.inputSchema).toBe(originalSchema);
  expect(execute).not.toHaveBeenCalled();
});
