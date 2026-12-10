import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { streamTextMock, stepCountIsMock, generateTextMock } = vi.hoisted(() => ({
  generateTextMock: vi.fn(),
  streamTextMock: vi.fn(),
  stepCountIsMock: vi.fn(),
}));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  streamText: streamTextMock,
  generateText: generateTextMock,
  stepCountIs: stepCountIsMock,
}));

import { activeSkillInstructions, runChatLoop } from './chat.js';
import { contextTokens, historyDigest } from './compaction.js';

describe('CLI Agent loop transcript', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    stepCountIsMock.mockReturnValue('step-limit');
  });

  it('rejects an already cancelled turn before contacting the model', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(runChatLoop([], { model: {}, systemPrompt: '', tools: {}, signal: controller.signal })).rejects.toThrow();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('blocks a late tool execution after cancellation', async () => {
    const controller = new AbortController();
    const execute = vi.fn();
    streamTextMock.mockImplementation(async (options) => {
      controller.abort();
      await expect(options.tools.read.execute({})).rejects.toThrow();
      return { text: Promise.resolve('late'), responseMessages: [] };
    });
    await expect(runChatLoop([], { model: {}, systemPrompt: '', tools: { read: { execute } }, signal: controller.signal })).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([0, -1, NaN, Infinity, 1.5])('rejects invalid step limit %s', async (maxSteps) => {
    await expect(runChatLoop([], { model: {}, systemPrompt: '', tools: {}, maxSteps })).rejects.toThrow();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('reports the explicit model-turn limit if the last step still asks for tools', async () => {
    streamTextMock.mockReturnValue({ text: '', finishReason: 'tool-calls', responseMessages: [] });
    const options = { model: {}, systemPrompt: '', tools: {}, maxSteps: 1, failAtStepLimit: true };
    await expect(runChatLoop([], options)).rejects.toThrow('Maximum model turns reached: 1');
    expect(stepCountIsMock).toHaveBeenCalledWith(1);
    streamTextMock.mockReturnValue({ text: 'Finished', finishReason: 'stop', responseMessages: [] });
    await expect(runChatLoop([], options)).resolves.toMatchObject({ text: 'Finished' });
  });

  it('returns complete assistant/tool response messages for the next turn', async () => {
    const responseMessages = [
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call-1', toolName: 'file_read', input: { path: 'a.ts' } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call-1', toolName: 'file_read', output: { content: 'source' } }] },
      { role: 'assistant', content: [{ type: 'text', text: 'I read the file.' }] },
    ];
    streamTextMock.mockResolvedValue({
      text: Promise.resolve('I read the file.'),
      responseMessages,
    });

    const result = await runChatLoop([], {
      model: {},
      systemPrompt: 'prompt',
      tools: {},
    });

    expect(result.text).toBe('I read the file.');
    expect(result.responseMessages).toEqual(responseMessages);
    expect(stepCountIsMock).toHaveBeenCalledWith(30);
  });

  it('rejects an interrupted stream instead of returning a completed turn', async () => {
    streamTextMock.mockResolvedValue({ text: Promise.resolve('partial'), finishReason: Promise.resolve('error'), responseMessages: [] });
    await expect(runChatLoop([], { model: {}, systemPrompt: '', tools: {} })).rejects.toThrow('incomplete');
  });

  it('automatically compacts before continuing the model with executable tools', async () => {
    generateTextMock.mockResolvedValue({ text: JSON.stringify({ goal: 'fix login', constraints: ['no dependencies'], fileChanges: [], failedTests: ['login'], completedTools: [], pendingWork: ['test'] }) });
    const messages = Array.from({ length: 12 }, (_, i) => ({ role: 'user' as const, content: `${i}: ${'x'.repeat(5000)}` }));
    expect((await import('./compaction.js')).contextTokens(messages)).toBeGreaterThan(5000);
    const persist = vi.fn();
    const execute = vi.fn().mockResolvedValue('tests passed');
    streamTextMock.mockImplementation(async (options) => {
      expect(persist).toHaveBeenCalledOnce();
      expect(JSON.stringify(options.messages).length).toBeLessThan(JSON.stringify(messages).length);
      expect(options.messages[0].content).toContain('no dependencies');
      await options.tools.test.execute({});
      return { text: 'done', responseMessages: [{ role: 'assistant', content: 'done' }] };
    });
    const result = await runChatLoop(messages, { model: {}, systemPrompt: '', tools: { test: { execute } }, compaction: { budget: 5000, persist } });
    expect(execute).toHaveBeenCalledOnce();
    expect(result.text).toBe('done');
    expect(messages).toHaveLength(12);
  });

  it('runs prompt, pre and post hooks around execution', async () => {
    const run = vi.fn().mockResolvedValue({ blocked: false, reason: '' });
    const execute = vi.fn().mockResolvedValue('result');
    streamTextMock.mockImplementation(async (options) => {
      await options.tools.read.execute({ path: 'x' });
      return { text: 'done', responseMessages: [] };
    });
    await runChatLoop([{ role: 'user', content: 'read' }], { model: {}, systemPrompt: '', tools: { read: { execute } }, hooks: { run } as any });
    expect(run.mock.calls.map((call) => call[0])).toEqual(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']);
    expect(run.mock.calls[2][1].tool_response).toBe('result');
  });

  it('cannot bypass mandatory denial and pre hooks can prevent execution', async () => {
    const execute = vi.fn();
    const run = vi.fn().mockImplementation(async (event) => ({ blocked: event === 'PreToolUse', reason: 'denied' }));
    streamTextMock.mockImplementation(async (options) => {
      await options.tools.read.execute({});
      return { text: 'done', responseMessages: [] };
    });
    await runChatLoop([], { model: {}, systemPrompt: '', tools: { read: { execute } }, hooks: { run } as any });
    expect(execute).not.toHaveBeenCalled();
    run.mockClear();
    await runChatLoop([], { model: {}, systemPrompt: '', tools: { read: { execute, beforeApproval: async () => ({ error: 'policy denied' }) } }, hooks: { run } as any });
    expect(execute).not.toHaveBeenCalled();
    expect(run.mock.calls.map((call) => call[0])).not.toContain('PreToolUse');
  });

  it('continues after Stop blocks once and bounds repeated Stop rejection', async () => {
    const run = vi.fn().mockImplementation(async (event) => ({ blocked: event === 'Stop', reason: 'finish tests' }));
    streamTextMock.mockResolvedValue({ text: 'done', responseMessages: [] });
    await expect(runChatLoop([], { model: {}, systemPrompt: '', tools: {}, hooks: { run } as any })).rejects.toThrow('continuation limit');
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.filter((call) => call[0] === 'UserPromptSubmit')).toHaveLength(1);
    expect(run.mock.calls.filter((call) => call[0] === 'Stop').map((call) => call[1].stop_hook_active)).toEqual([false, true]);
  });

  it('activates explicit skills and returns guidance for session persistence', async () => {
    const execute = vi.fn().mockResolvedValue({ skill: 'review', instructions: 'Check security', sourcePath: '/skills/review' });
    streamTextMock.mockResolvedValue({ text: 'done', responseMessages: [] });
    const result = await runChatLoop([{ role: 'user', content: '/review this diff' }], { model: {}, systemPrompt: '', tools: { activate_skill: { execute } } });
    expect(execute).toHaveBeenCalledWith({ skill_name: 'review' }, { abortSignal: undefined });
    expect(result.responseMessages[0].content).toContain('Check security');
    expect(activeSkillInstructions(JSON.parse(JSON.stringify(result.responseMessages)))).toContain('Check security');
  });

  it('recovers model-selected skill instructions independently of compacted history', () => {
    const transcript = [{ role: 'tool', content: [{ type: 'tool-result', toolName: 'activate_skill', toolCallId: 'skill-1', output: { type: 'json', value: { skill: 'review', instructions: 'Check security', sourcePath: '/skills/review' } } }] }] as any;
    expect(activeSkillInstructions(JSON.parse(JSON.stringify(transcript)))).toContain('Check security');
  });

  it('delegates through the actual loop, calls a restricted child tool and returns to the parent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-delegate-loop-'));
    try {
      await mkdir(join(root, '.ocean/agents'), { recursive: true });
      await writeFile(join(root, '.ocean/agents/review.md'), '---\nname: review\ndescription: Review code\ntools: file_read, bash\nmaxTurns: 2\n---\nFind the failing assertion.');
      const read = vi.fn().mockResolvedValue('expected 200, received 401');
      const write = vi.fn();
      streamTextMock.mockImplementation(async (options) => {
        if (options.tools.delegate_task) {
          const child = await options.tools.delegate_task.execute({ agent: 'review', task: 'Find why login test fails' }, { toolCallId: 'child-1' });
          expect(child.result).toBe('Expired token causes 401');
          return { text: 'Parent will repair token setup', responseMessages: [{ role: 'assistant', content: 'Parent will repair token setup' }] };
        }
        expect(options.messages).toEqual([{ role: 'user', content: 'Find why login test fails' }]);
        expect(options.tools.Bash).toBeUndefined();
        await options.tools.file_read.execute({ path: 'login.spec.ts' });
        return { text: 'Expired token causes 401', responseMessages: [] };
      });
      const result = await runChatLoop([{ role: 'user', content: 'Private parent conversation' }], { model: {}, systemPrompt: 'Policy', tools: { file_read: { execute: read }, bash: { execute: write } }, delegation: { workspace: root } });
      expect(result.text).toBe('Parent will repair token setup');
      expect(read).toHaveBeenCalledOnce();
      expect(write).not.toHaveBeenCalled();
      expect(streamTextMock).toHaveBeenCalledTimes(2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('compacts between tool steps before the next model request', async () => {
    generateTextMock.mockResolvedValue({ text: JSON.stringify({ goal: 'migrate', constraints: ['keep pairing'], fileChanges: [], failedTests: [], completedTools: [], pendingWork: [] }) });
    const persist = vi.fn();
    const messages = [{ role: 'user' as const, content: 'migrate the schema' }];
    const midTurn: any[] = [...messages];
    for (let i = 0; i < 12; i += 1) {
      midTurn.push(
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `call-${i}`, toolName: 'nonreplayable', input: { command: `step ${i}` } }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: `call-${i}`, toolName: 'nonreplayable', output: { type: 'text', value: 'z'.repeat(3000) } }] },
      );
    }
    streamTextMock.mockImplementation(async (options) => {
      expect(typeof options.prepareStep).toBe('function');
      const next = await options.prepareStep({ stepNumber: 1, messages: midTurn });
      expect(next?.messages.length).toBeLessThan(midTurn.length);
      expect(JSON.stringify(next.messages)).toContain('keep pairing');
      const snapshot = persist.mock.calls[0][0];
      expect(snapshot.digest).toBe(historyDigest(midTurn.slice(0, snapshot.covered)));
      await options.prepareStep({ stepNumber: 2, messages: [...next.messages, { role: 'assistant', content: 'more' }] });
      expect(generateTextMock).toHaveBeenCalledOnce();
      expect(persist).toHaveBeenCalledOnce();
      return { text: 'done', responseMessages: [{ role: 'assistant', content: 'done' }] };
    });
    const result = await runChatLoop(messages, { model: {}, systemPrompt: '', tools: {}, compaction: { budget: 5000, persist } });
    expect(result.text).toBe('done');
    expect(generateTextMock).toHaveBeenCalledOnce();
    expect(persist).toHaveBeenCalledOnce();
    expect(persist.mock.calls[0][0].covered).toBeGreaterThan(0);
  });

  it('skips the first step and leaves small mid-turn contexts untouched', async () => {
    const persist = vi.fn();
    streamTextMock.mockImplementation(async (options) => {
      expect(await options.prepareStep({ stepNumber: 0, messages: [{ role: 'user', content: 'small' }] })).toBeUndefined();
      expect(await options.prepareStep({ stepNumber: 1, messages: [{ role: 'user', content: 'small' }] })).toBeUndefined();
      return { text: 'done', responseMessages: [] };
    });
    await runChatLoop([{ role: 'user', content: 'small' }], { model: {}, systemPrompt: '', tools: {}, compaction: { budget: 5000, persist } });
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it('does not compact after cancellation and fails closed if the mid-turn summary fails', async () => {
    const persist = vi.fn();
    const big: any[] = [{ role: 'user', content: 'go' }];
    for (let i = 0; i < 12; i += 1) {
      big.push(
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `cancel-${i}`, toolName: 'nonreplayable', input: { command: `step ${i}` } }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: `cancel-${i}`, toolName: 'nonreplayable', output: { type: 'text', value: 'q'.repeat(3000) } }] },
      );
    }
    const controller = new AbortController();
    streamTextMock.mockImplementation(async (options) => {
      controller.abort();
      await expect(options.prepareStep({ stepNumber: 1, messages: big })).rejects.toThrow();
      return { text: 'done', responseMessages: [] };
    });
    await expect(runChatLoop([{ role: 'user', content: 'go' }], { model: {}, systemPrompt: '', tools: {}, signal: controller.signal, compaction: { budget: 5000, persist } })).rejects.toThrow();
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();

    generateTextMock.mockRejectedValue(new Error('summary unavailable'));
    streamTextMock.mockImplementation(async (options) => {
      await expect(options.prepareStep({ stepNumber: 1, messages: big })).rejects.toMatchObject({
        name: 'ContextCompactionError',
        cause: { message: 'summary unavailable' },
      });
      return { text: 'done', responseMessages: [] };
    });
    expect((await runChatLoop([{ role: 'user', content: 'go' }], { model: {}, systemPrompt: '', tools: {}, compaction: { budget: 5000, persist } })).text).toBe('done');
    expect(persist).not.toHaveBeenCalled();
  });

  it('returns provider usage and prefers it over the byte estimate on the next turn', async () => {
    streamTextMock.mockImplementation(async (options) => {
      options.onStepFinish({ usage: { inputTokens: 100, outputTokens: 20 }, toolCalls: [], toolResults: [] });
      return { text: 'done', responseMessages: [{ role: 'assistant', content: 'done' }] };
    });
    const result = await runChatLoop([{ role: 'user', content: 'small' }], { model: {}, systemPrompt: '', tools: {} });
    expect(result.usage).toEqual({ totalTokens: 120, messageCount: 2 });

    generateTextMock.mockClear();
    const large = Array.from({ length: 12 }, (_, i) => ({ role: 'user' as const, content: `${i}: ${'x'.repeat(3000)}` }));
    const persist = vi.fn();
    streamTextMock.mockResolvedValue({ text: 'done', responseMessages: [] });
    await runChatLoop(large, { model: {}, systemPrompt: '', tools: {}, compaction: { budget: 5000, usage: { totalTokens: 100, messageCount: large.length }, persist } });
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('supports a caller step limit', async () => {
    streamTextMock.mockResolvedValue({
      text: Promise.resolve('done'),
      responseMessages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }],
    });
    await runChatLoop([], { model: {}, systemPrompt: '', tools: {}, maxSteps: 12 });
    expect(stepCountIsMock).toHaveBeenCalledWith(12);
  });
  it('retains active skill instructions in model system and compaction budget', async () => {
    const messages = [
      { role: 'user' as const, content: '[Activated Skill: code-review]\\nFollow review protocol\\nResource directory: /skills/review' },
      ...Array.from({ length: 12 }, (_, i) => ({ role: 'user' as const, content: `turn ${i} ${'x'.repeat(3000)}` })),
    ];
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ goal: 'review', constraints: [], fileChanges: [], failedTests: [], completedTools: [], pendingWork: [] }),
    });
    streamTextMock.mockImplementation(async (options) => {
      expect(options.system).toContain('Follow review protocol');
      expect(options.system).toContain('code-review');
      return { text: 'done', responseMessages: [] };
    });
    await runChatLoop(messages, {
      model: {}, systemPrompt: 'base', tools: {},
      compaction: { budget: 5000, persist: vi.fn() },
    });
  });

  it('never retries an incomplete stream after a tool call was observed', async () => {
    streamTextMock.mockImplementation(async (options) => {
      options.onChunk({ chunk: { type: 'tool-call', toolName: 'bash', input: { command: 'touch marker' } } });
      return { text: 'partial', finishReason: 'other', responseMessages: [] };
    });
    await expect(runChatLoop([{ role: 'user', content: 'run command' }], {
      model: {}, systemPrompt: '', tools: {},
    })).rejects.toThrow('Model stream incomplete');
    expect(streamTextMock).toHaveBeenCalledTimes(1);
  });

  it('never replays a tool when provider omits tool-call chunks', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true });
    streamTextMock.mockImplementation(async (options) => {
      await options.tools.write.execute({ path: 'file.txt', content: 'data' });
      return { text: 'partial', finishReason: 'other', responseMessages: [] };
    });
    await expect(runChatLoop([{ role: 'user', content: 'write' }], {
      model: {}, systemPrompt: '', tools: { write: { execute } },
    })).rejects.toThrow('Model stream incomplete');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(streamTextMock).toHaveBeenCalledTimes(1);
  });

  it('reports provider cache usage without affecting the model result', async () => {
    const { modelUsageMetrics } = await import('./chat.js');
    expect(modelUsageMetrics({
      inputTokens: 1000, outputTokens: 200,
      inputTokenDetails: { cacheReadTokens: 750, cacheWriteTokens: 100 },
    })).toEqual({
      inputTokens: 1000, outputTokens: 200,
      cacheReadTokens: 750, cacheWriteTokens: 100,
    });
    expect(modelUsageMetrics({ inputTokens: -1, cachedInputTokens: 12 })).toEqual({
      inputTokens: undefined, outputTokens: undefined,
      cacheReadTokens: 12, cacheWriteTokens: undefined,
    });
  });

  it('classifies provider context overflow separately from transient stream failures', async () => {
    const { isPromptTooLongError } = await import('./chat.js');
    expect(isPromptTooLongError(new Error('context_length_exceeded'))).toBe(true);
    expect(isPromptTooLongError(new Error('maximum context length is 128000 tokens'))).toBe(true);
    expect(isPromptTooLongError(new Error('prompt is too long'))).toBe(true);
    expect(isPromptTooLongError(new Error('ECONNRESET'))).toBe(false);
    expect(isPromptTooLongError(new Error('Unterminated string in JSON'))).toBe(false);
  });

  it('does not retry a provider prompt overflow without changing the context', async () => {
    streamTextMock.mockResolvedValue({
      text: Promise.reject(new Error('context_length_exceeded')),
      finishReason: 'error', responseMessages: [],
    });
    await expect(runChatLoop([{ role: 'user', content: 'large request' }], {
      model: {}, systemPrompt: '', tools: {},
    })).rejects.toThrow('context_length_exceeded');
    expect(streamTextMock).toHaveBeenCalledTimes(1);
  });

  it('recovers once from prompt overflow using a smaller context budget', async () => {
    // Repeated characters tokenize very cheaply; construct a deterministic
    // token-rich fixture that fits the initial 20k budget but exceeds the
    // 14k retry budget, so recovery must actually compact the transcript.
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: 'user' as const,
      content: `history ${i}: ${Array.from({ length: 200 }, (_, j) => `item-${i}-${j}`).join(' ')}`,
    }));
    // Tokenization is expensive: grow the fixture in bounded batches instead
    // of re-tokenizing the entire transcript after every appended word.
    let extra = 0;
    let tokens = contextTokens(messages);
    while (tokens < 16000) {
      messages[0].content += Array.from({ length: 200 }, () => ` unique-token-${extra++}`).join('');
      tokens = contextTokens(messages);
    }
    expect(tokens).toBeLessThan(20000);
    const persist = vi.fn();
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ goal: 'complete task', constraints: [], fileChanges: [],
        failedTests: [], completedTools: [], pendingWork: ['finish'] }),
    });
    let requests = 0;
    streamTextMock.mockImplementation(async (options) => {
      requests++;
      if (requests === 1) return {
        text: Promise.reject(new Error('context_length_exceeded')),
        finishReason: 'error', responseMessages: [],
      };
      expect(options.messages.length).toBeLessThan(messages.length);
      return { text: 'recovered', finishReason: 'stop', responseMessages: [] };
    });
    const result = await runChatLoop(messages, {
      model: {}, systemPrompt: '', tools: {},
      compaction: { budget: 20000, persist },
    });
    expect(result.text).toBe('recovered');
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(persist).toHaveBeenCalled();
  });

});


it('aligns legacy model shell names while preserving host approval, hooks and transcript identity', async () => {
  streamTextMock.mockReset();
  const execute = vi.fn().mockResolvedValue({ data: { stdout: 'status', stderr: '', exitCode: 0 } });
  const approval = vi.fn(async (_name: string, _args: unknown) => 'approved' as const);
  const hook = vi.fn().mockResolvedValue({ blocked: false, reason: '' });
  const onToolCall = vi.fn(), onToolResult = vi.fn();
  const call = { type: 'tool-call', toolCallId: 'new', toolName: 'Bash', input: { command: 'git status' } };
  const result = { type: 'tool-result', toolCallId: 'new', toolName: 'Bash', output: { type: 'text', value: 'status' } };
  const history: any[] = [
    { role: 'assistant', content: [{ ...call, toolCallId: 'old', toolName: 'bash' }] },
    { role: 'tool', content: [{ ...result, toolCallId: 'old', toolName: 'bash' }] },
    { role: 'user', content: 'inspect again' },
  ];
  const before = JSON.stringify(history);
  streamTextMock.mockImplementation(async options => {
    expect(Object.keys(options.tools)).toEqual(['Bash', 'PowerShell', 'local_git']);
    expect(options.messages[0].content[0].toolName).toBe('Bash');
    expect(options.messages[1].content[0].toolName).toBe('Bash');
    options.onChunk({ chunk: call });
    await options.tools.Bash.execute(call.input, {});
    options.onStepFinish({ toolCalls: [call], toolResults: [result] });
    return { text: 'done', finishReason: 'stop', responseMessages: [{ role: 'assistant', content: [call] }, { role: 'tool', content: [result] }] };
  });
  const actual = await runChatLoop(history, {
    model: {}, systemPrompt: '', tools: {
      bash: { execute, requiresApproval: true },
      powershell: { execute },
      local_git: { execute },
    }, approvalHandler: approval, hooks: { run: hook } as any, onToolCall, onToolResult,
  });
  expect(approval).toHaveBeenCalledWith('bash', { command: 'git status' });
  expect(hook.mock.calls.some(c => c[0] === 'PreToolUse' && c[1].tool_name === 'bash')).toBe(true);
  expect(actual.toolCalls[0].toolName).toBe('bash');
  expect(actual.toolResults[0].toolName).toBe('bash');
  expect(actual.responseMessages).toEqual([{ role: 'assistant', content: [{ ...call, toolName: 'bash' }] }, { role: 'tool', content: [{ ...result, toolName: 'bash' }] }]);
  expect(onToolCall).toHaveBeenCalledWith('bash', call.input);
  expect(onToolResult).toHaveBeenCalledWith('bash', result.output);
  expect(JSON.stringify(history)).toBe(before);
  expect(execute).toHaveBeenCalledOnce();
});

it('blocks legacy structured Git writes before approval, hooks or execution', async () => {
  streamTextMock.mockReset();
  const execute = vi.fn();
  const approval = vi.fn();
  const hook = vi.fn().mockResolvedValue({ blocked: false, reason: '' });
  streamTextMock.mockImplementation(async options => {
    const git = options.tools.local_git;
    expect(git.inputSchema.safeParse({ action: 'status' }).success).toBe(true);
    expect(git.inputSchema.safeParse({ action: 'commit' }).success).toBe(false);
    expect(await git.execute({ action: 'commit', message: 'bad' }, {})).toHaveProperty('error', expect.stringContaining('read-only inspection'));
    return { text: 'blocked', finishReason: 'stop', responseMessages: [] };
  });
  await runChatLoop([], { model: {}, systemPrompt: '', tools: { local_git: { execute, requiresApproval: true } }, approvalHandler: approval, hooks: { run: hook } as any });
  expect(approval).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  expect(hook.mock.calls.some(c => c[0] === 'PreToolUse')).toBe(false);
});
