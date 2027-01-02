import { describe, expect, test, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LanguageModel } from 'ai';
import {
  createDesktopLocalHostHandler,
  createDesktopLocalRuntime,
  type DesktopLocalChatEvent,
  type DesktopLocalRuntime,
  type DesktopModelRouter,
} from './desktop-local-runtime.js';
import { SessionStore } from './utils/session-store.js';

const { createCliClassifier } = vi.hoisted(() => ({
  createCliClassifier: vi.fn(() => vi.fn(async () => 'allow')),
}));
vi.mock('./llm/auto-classifier.js', () => ({ createCliClassifier }));

// Friday 2026-12-18 10:00 Beijing time is a peak-pricing window;
// 20:00 the same day is off-peak.
const PEAK = new Date('2026-12-18T02:00:00Z');
const OFF_PEAK = new Date('2026-12-18T12:00:00Z');

function fakeRouter(selection: string | null = null) {
  const router: DesktopModelRouter = {
    getModel: vi.fn(() => ({ modelId: 'fake-model' }) as unknown as LanguageModel),
    getProviderModel: vi.fn(() => ({ modelId: 'classifier-model' }) as unknown as LanguageModel),
    resolveModel: vi.fn((modelId?: string) => ({
      id: modelId ?? 'routed-model',
      provider: 'deepseek',
    })),
    getSelection: vi.fn(() => ({ model: selection })),
  };
  return router;
}

function fakeEphemeral(text = 'hello from local') {
  return vi.fn(async (options: {
    onText?: (delta: string) => void;
  }) => {
    options.onText?.('hello ');
    options.onText?.('from local');
    return { text, snapshot: { state: 'completed' } };
  });
}

describe('desktop local runtime', () => {
  test('streams a pure conversation through the Core ephemeral runtime', async () => {
    const router = fakeRouter();
    const runEphemeral = fakeEphemeral();
    const classify = vi.fn(async () => 'allow');
    const runtime = await createDesktopLocalRuntime({
      env: {},
      router,
      classify,
      runEphemeral: runEphemeral as never,
      now: () => PEAK,
      workspace: '/workspace',
    });
    const events: DesktopLocalChatEvent[] = [];
    const controller = new AbortController();
    const result = await runtime.runChat(
      {
        prompt: 'hi',
        history: [
          { role: 'user', content: 'earlier question' },
          { role: 'assistant', content: 'earlier answer' },
        ],
        sessionId: 'session-1',
      },
      event => events.push(event),
      controller.signal,
    );

    expect(events).toEqual([
      {
        type: 'started',
        model: { id: 'routed-model', provider: 'deepseek' },
        priceTier: 'peak',
        classifier: { wired: true, triggered: false },
        tools: [],
        sandbox: expect.objectContaining({ available: expect.any(Boolean) }),
      },
      { type: 'text', delta: 'hello ' },
      { type: 'text', delta: 'from local' },
      {
        type: 'completed',
        text: 'hello from local',
        model: { id: 'routed-model', provider: 'deepseek' },
        priceTier: 'peak',
      },
    ]);
    expect(result.text).toBe('hello from local');
    // No explicit selection: resolveModel() is where applyPeakRouting runs.
    expect(router.resolveModel).toHaveBeenCalledWith(undefined);
    expect(router.getModel).toHaveBeenCalledWith(undefined, 'agent', undefined);
    // Wired into the authorization chain, never invoked without tools.
    expect(classify).not.toHaveBeenCalled();
    expect(typeof runtime.classify).toBe('function');

    const options = runEphemeral.mock.calls[0][0] as Record<string, never>;
    expect(options).toMatchObject({
      sessionId: 'session-1',
      prompt: 'hi',
      workspace: '/workspace',
      tools: {},
      streaming: true,
      history: [
        { role: 'user', content: 'earlier question' },
        { role: 'assistant', content: 'earlier answer' },
      ],
    });
    expect(options.signal).toBe(controller.signal);
    const authorization = options.authorization as { evaluate: () => Promise<string> };
    await expect(authorization.evaluate()).resolves.toBe('deny');
    const completion = options.completion as {
      verify: (messages: unknown, text: string) => Promise<readonly string[]>;
      onIncomplete: () => Promise<{ role: string; content: string }>;
    };
    await expect(completion.verify([], 'answer')).resolves.toEqual(['Local chat reply verified']);
    await expect(completion.verify([], '  ')).resolves.toEqual([]);
    await expect(completion.onIncomplete()).resolves.toMatchObject({ role: 'user' });
  });

  test('explicit CLI model selection wins over peak routing and tier follows routing config', async () => {
    const router = fakeRouter('chosen-model');
    const runtime = await createDesktopLocalRuntime({
      env: { OCEAN_MODEL_ROUTING: '{"peakPricing":false}' },
      router,
      classify: vi.fn(async () => 'allow'),
      runEphemeral: fakeEphemeral() as never,
      now: () => PEAK,
    });
    expect(runtime.status()).toMatchObject({
      model: { id: 'chosen-model', provider: 'deepseek' },
      priceTier: 'offPeak',
      classifier: { wired: true, triggered: false },
    });
    expect(runtime.status().tools).toContain('bash');
    expect(runtime.status().sandbox).toMatchObject({ platform: expect.any(String) });
    expect(router.resolveModel).toHaveBeenCalledWith('chosen-model');
  });

  test('explicit per-turn model pick wins over the CLI selection', async () => {
    const router = fakeRouter('cli-chosen-model');
    const runtime = await createDesktopLocalRuntime({
      env: {},
      router,
      classify: vi.fn(async () => 'allow'),
      runEphemeral: fakeEphemeral() as never,
      now: () => PEAK,
      workspace: '/workspace',
    });
    const events: DesktopLocalChatEvent[] = [];
    const result = await runtime.runChat(
      { prompt: 'hi', sessionId: 'session-1', modelId: 'picked-model' },
      event => events.push(event),
    );
    expect(router.resolveModel).toHaveBeenCalledWith('picked-model');
    expect(router.getModel).toHaveBeenCalledWith('picked-model', 'agent', undefined);
    expect(result.model).toEqual({ id: 'picked-model', provider: 'deepseek' });
    expect(events[0]).toMatchObject({
      type: 'started', model: { id: 'picked-model', provider: 'deepseek' },
    });
  });

  test('per-turn reasoning effort reaches the router, same pick as cloud', async () => {
    const router = fakeRouter();
    const runtime = await createDesktopLocalRuntime({
      env: {},
      router,
      classify: vi.fn(async () => 'allow'),
      runEphemeral: fakeEphemeral() as never,
      now: () => OFF_PEAK,
      workspace: '/workspace',
    });
    await runtime.runChat(
      { prompt: 'hi', sessionId: 'session-1', reasoningEffort: 'max' },
      () => undefined,
    );
    expect(router.getModel).toHaveBeenCalledWith(undefined, 'agent', 'max');
  });

  test('measured provider usage rides the completed event (§8)', async () => {
    const runtime = await createDesktopLocalRuntime({
      env: {},
      router: fakeRouter(),
      classify: vi.fn(async () => 'allow'),
      runEphemeral: vi.fn(async (options: {
        onText?: (delta: string) => void;
        onContextUsage?: (usage: {
          inputTokens: number; outputTokens?: number;
        }) => void;
      }) => {
        options.onContextUsage?.({ inputTokens: 18234, outputTokens: 512 });
        options.onText?.('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      }) as never,
      now: () => OFF_PEAK,
    });
    const events: DesktopLocalChatEvent[] = [];
    const result = await runtime.runChat(
      { prompt: 'hi' }, event => events.push(event));
    expect(result.usage).toEqual({ inputTokens: 18234, outputTokens: 512 });
    expect(events.at(-1)).toMatchObject({
      type: 'completed',
      usage: { inputTokens: 18234, outputTokens: 512 },
    });
  });

  test('off-peak tier outside peak windows', async () => {
    const runtime = await createDesktopLocalRuntime({
      env: {},
      router: fakeRouter(),
      classify: vi.fn(async () => 'allow'),
      runEphemeral: fakeEphemeral() as never,
      now: () => OFF_PEAK,
    });
    expect(runtime.status().priceTier).toBe('offPeak');
  });

  test('classifier is constructed over the same router by default', async () => {
    createCliClassifier.mockClear();
    const router = fakeRouter();
    const runtime = await createDesktopLocalRuntime({
      env: {},
      router,
      runEphemeral: fakeEphemeral() as never,
    });
    expect(createCliClassifier).toHaveBeenCalledTimes(1);
    expect(createCliClassifier).toHaveBeenCalledWith(router);
    expect(typeof runtime.classify).toBe('function');
  });

  test('real router resolves the shared env configuration and preference directory', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-local-'));
    try {
      const runtime = await createDesktopLocalRuntime({
        env: {
          DEFAULT_AI_PROVIDER: 'deepseek',
          DEEPSEEK_API_KEY: 'test-key',
          DEEPSEEK_MODEL: 'deepseek-chat',
        },
        home,
        userId: 'tester',
        runEphemeral: fakeEphemeral() as never,
        now: () => OFF_PEAK,
      });
      expect(runtime.status()).toMatchObject({
        model: { id: 'deepseek-chat', provider: 'deepseek' },
        priceTier: 'offPeak',
        classifier: { wired: true, triggered: false },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('unconfigured model surfaces in status and as a single terminal error event', async () => {
    const router = fakeRouter();
    (router.resolveModel as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('No supported Ocean model is configured.');
    });
    const runEphemeral = fakeEphemeral();
    const runtime = await createDesktopLocalRuntime({
      env: {},
      router,
      classify: vi.fn(async () => 'allow'),
      runEphemeral: runEphemeral as never,
      now: () => OFF_PEAK,
    });
    expect(runtime.status()).toMatchObject({
      priceTier: 'offPeak',
      error: 'No supported Ocean model is configured.',
    });
    const events: DesktopLocalChatEvent[] = [];
    await expect(runtime.runChat({ prompt: 'hi' }, event => events.push(event)))
      .rejects.toThrow('No supported Ocean model is configured.');
    expect(events).toEqual([
      { type: 'error', message: 'No supported Ocean model is configured.' },
    ]);
    expect(runEphemeral).not.toHaveBeenCalled();
  });

  test('runtime failure emits exactly one terminal error after started', async () => {
    const runtime = await createDesktopLocalRuntime({
      env: {},
      router: fakeRouter(),
      classify: vi.fn(async () => 'allow'),
      runEphemeral: vi.fn(async () => { throw new Error('provider unavailable'); }) as never,
      now: () => OFF_PEAK,
    });
    const events: DesktopLocalChatEvent[] = [];
    await expect(runtime.runChat({ prompt: 'hi' }, event => events.push(event)))
      .rejects.toThrow('provider unavailable');
    expect(events.map(event => event.type)).toEqual(['started', 'error']);
  });
});

describe('desktop local host message dispatch', () => {
  function fakeRuntime(overrides: Partial<DesktopLocalRuntime> = {}): DesktopLocalRuntime {
    return {
      status: () => ({
        model: { id: 'routed-model', provider: 'deepseek' },
        priceTier: 'offPeak',
        classifier: { wired: true, triggered: false },
        tools: [],
        sandbox: { enabled: false, platform: 'linux' as const, available: false },
      }),
      runChat: vi.fn(async (_input, onEvent) => {
        onEvent({ type: 'text', delta: 'hi' });
        onEvent({
          type: 'completed',
          text: 'hi',
          model: { id: 'routed-model', provider: 'deepseek' },
          priceTier: 'offPeak',
        });
        return { text: 'hi', model: { id: 'routed-model', provider: 'deepseek' }, priceTier: 'offPeak' as const };
      }),
      classify: vi.fn(async () => 'allow'),
      loadHistory: vi.fn(async () => ({
        turns: [], workspacePath: null, exists: false,
      })),
      listLocalSessions: vi.fn(async () => ({
        sessions: [], unreadableCount: 0, sideUnreadableCount: 0, unreadableFiles: [],
      })),
      searchLocalSessions: vi.fn(async () => ({
        hits: [], unreadableCount: 0, sideUnreadableCount: 0, unreadableFiles: [], truncated: false,
      })),
      setLocalSessionArchived: vi.fn(async () => true),
      deleteLocalSession: vi.fn(async () => true),
      clearLocalSession: vi.fn(async () => true),
      renameLocalSession: vi.fn(async () => true),
      setLocalSessionPinned: vi.fn(async () => true),
      exportLocalSession: vi.fn(async () => ({
        filename: 'session.md', markdown: '# Session',
      })),
      retryHistorySave: vi.fn(async () => true),
      listSideChats: vi.fn(async () => []),
      deleteSideChat: vi.fn(async () => true),
      clearSideChat: vi.fn(async () => true),
      updateSideChatDirectories: vi.fn(async () => true),
      listSkills: vi.fn(async () => []),
      workspaceTrust: vi.fn(async (path: string) => ({ trusted: true, path })),
      getMemorySensitiveTopics: vi.fn(async () => ({ enabled: false })),
      setMemorySensitiveTopics: vi.fn(async (enabled: boolean) => ({ enabled })),
      listRewind: vi.fn(async () => ({ turns: [], limits: {} as never, scopeNote: '' })),
      previewRewind: vi.fn(async () => ({
        restore: [], remove: [], conflicts: [], conflictReasons: {},
        skipped: [], failed: [], checkpointIds: [],
        counts: { restored: 0, skipped: 0, failed: 0 },
        warnings: [], scopeNote: '',
      })),
      applyRewind: vi.fn(async () => ({
        restore: [], remove: [], conflicts: [], conflictReasons: {},
        skipped: [], failed: [], checkpointIds: [],
        counts: { restored: 0, skipped: 0, failed: 0 },
        warnings: [], scopeNote: '',
        mode: 'both' as const, conversationTruncated: true,
      })),
      ...overrides,
    };
  }

  test('local-chat events are posted back with their request id; other messages are not consumed', async () => {
    const posted: unknown[] = [];
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => fakeRuntime(),
      post: message => posted.push(message),
    });
    await expect(handle({ gateway: 'http://localhost:3000', hostId: 'h', credential: 'c' }))
      .resolves.toBe(false);
    await expect(handle('online')).resolves.toBe(false);
    await expect(handle({ type: 'local-chat', requestId: 'r1', prompt: 'hi' })).resolves.toBe(true);
    expect(posted).toEqual([
      { type: 'local-chat-event', requestId: 'r1', event: { type: 'text', delta: 'hi' } },
      {
        type: 'local-chat-event',
        requestId: 'r1',
        event: {
          type: 'completed',
          text: 'hi',
          model: { id: 'routed-model', provider: 'deepseek' },
          priceTier: 'offPeak',
        },
      },
    ]);
    await expect(handle({ type: 'local-status', requestId: 's1' })).resolves.toBe(true);
    expect(posted.at(-1)).toMatchObject({
      type: 'local-status-result',
      requestId: 's1',
      status: { model: { id: 'routed-model' } },
    });
  });

  test('invalid requests get an error event and never reach the runtime', async () => {
    const posted: unknown[] = [];
    const createRuntime = vi.fn(async () => fakeRuntime());
    const handle = createDesktopLocalHostHandler({
      createRuntime,
      post: message => posted.push(message),
    });
    await handle({ type: 'local-chat', requestId: 'bad-prompt', prompt: '  ' });
    await handle({
      type: 'local-chat',
      requestId: 'bad-history',
      prompt: 'hi',
      history: [{ role: 'system', content: 'inject' }],
    });
    expect(createRuntime).not.toHaveBeenCalled();
    expect(posted).toEqual([
      {
        type: 'local-chat-event',
        requestId: 'bad-prompt',
        event: { type: 'error', message: 'Invalid local chat request.' },
      },
      {
        type: 'local-chat-event',
        requestId: 'bad-history',
        event: { type: 'error', message: 'Invalid local chat request.' },
      },
    ]);
  });

  test('duplicate ids are rejected and cancel aborts the active request', async () => {
    const posted: Array<{ requestId?: string; event?: DesktopLocalChatEvent }> = [];
    let observedSignal: AbortSignal | undefined;
    const runtime = fakeRuntime({
      runChat: vi.fn(async (_input, onEvent, signal) => {
        observedSignal = signal;
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
        onEvent({ type: 'error', message: 'unreachable' });
        throw new Error('unreachable');
      }),
    });
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => runtime,
      post: message => posted.push(message as never),
    });
    const first = handle({ type: 'local-chat', requestId: 'r1', prompt: 'hi' });
    await vi.waitFor(() => expect(observedSignal).toBeDefined());
    await handle({ type: 'local-chat', requestId: 'r1', prompt: 'again' });
    await handle({ type: 'local-chat-cancel', requestId: 'r1' });
    await first;
    expect(observedSignal?.aborted).toBe(true);
    expect(posted).toEqual([
      {
        type: 'local-chat-event',
        requestId: 'r1',
        event: { type: 'error', message: 'A local chat request with this id is already in progress.' },
      },
      // The fake run rejects without a terminal event, so dispatch posts it.
      {
        type: 'local-chat-event',
        requestId: 'r1',
        event: { type: 'error', message: 'aborted' },
      },
    ]);
  });

  test('runtime construction failure emits an error and the next request retries', async () => {
    const posted: unknown[] = [];
    let attempts = 0;
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('identity unavailable');
        return fakeRuntime();
      },
      post: message => posted.push(message),
    });
    await handle({ type: 'local-chat', requestId: 'r1', prompt: 'hi' });
    await handle({ type: 'local-chat', requestId: 'r2', prompt: 'hi' });
    expect(attempts).toBe(2);
    expect(posted[0]).toEqual({
      type: 'local-chat-event',
      requestId: 'r1',
      event: { type: 'error', message: 'identity unavailable' },
    });
    expect(posted.at(-1)).toMatchObject({
      requestId: 'r2',
      event: { type: 'completed', text: 'hi' },
    });
  });

  test('memory sensitive-topic switch round-trips through the host protocol', async () => {
    const posted: any[] = [];
    let enabled = false;
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => fakeRuntime({
        getMemorySensitiveTopics: vi.fn(async () => ({ enabled })),
        setMemorySensitiveTopics: vi.fn(async (next: boolean) => {
          enabled = next;
          return { enabled };
        }),
      }),
      post: message => posted.push(message),
    });
    await handle({ type: 'local-memory-sensitive-topics', requestId: 'm1' });
    await handle({
      type: 'local-memory-sensitive-topics', requestId: 'm2', enabled: true,
    });
    await handle({ type: 'local-memory-sensitive-topics', requestId: 'm3' });
    await handle({
      type: 'local-memory-sensitive-topics', requestId: 'm4', enabled: 'yes',
    });
    expect(posted).toEqual([
      {
        type: 'local-memory-sensitive-topics-result', requestId: 'm1',
        result: { enabled: false },
      },
      {
        type: 'local-memory-sensitive-topics-result', requestId: 'm2',
        result: { enabled: true },
      },
      {
        type: 'local-memory-sensitive-topics-result', requestId: 'm3',
        result: { enabled: true },
      },
      {
        type: 'local-memory-sensitive-topics-result', requestId: 'm4',
        error: 'Invalid local memory settings request.',
      },
    ]);
  });

  test('runtime mirrors the sensitive-topic switch into user settings', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const runtime = await createDesktopLocalRuntime({
        env: {}, home, workspace,
        router: fakeRouter(),
        classify: vi.fn(async () => 'allow') as never,
        runEphemeral: vi.fn(async () => ({ text: 'done' })) as never,
        now: () => OFF_PEAK, userId: 'tester',
      });
      await expect(runtime.getMemorySensitiveTopics())
        .resolves.toEqual({ enabled: false });
      await expect(runtime.setMemorySensitiveTopics(true))
        .resolves.toEqual({ enabled: true });
      const stored = JSON.parse(readFileSync(
        join(home, '.ocean', 'settings.json'), 'utf8'));
      expect(stored.memorySensitiveTopicsEnabled).toBe(true);
      await expect(runtime.getMemorySensitiveTopics())
        .resolves.toEqual({ enabled: true });
      await expect(runtime.setMemorySensitiveTopics(false))
        .resolves.toEqual({ enabled: false });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

});

describe('desktop local runtime with a bound workspace', () => {
  function workspaceRuntime(runEphemeral: unknown, classify?: unknown, home?: string) {
    return createDesktopLocalRuntime({
      env: {},
      home: home ?? mkdtempSync(join(tmpdir(), 'ocean-desktop-home-')),
      router: fakeRouter(),
      classify: (classify ?? vi.fn(async () => ({ verdict: 'allow', reason: 'ok' }))) as never,
      runEphemeral: runEphemeral as never,
      now: () => OFF_PEAK,
      userId: 'tester',
    });
  }

  test('live tool call events carry the same display fields as stored turns', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const runEphemeral = vi.fn(async (options: any) => {
        // A shell call with the human sentence the prompt asks the model for,
        // plus a field the transcript must never carry.
        options.onToolCall('bash', {
          command: 'git status', description: '查看工作区状态', content: 'secret',
        }, 'call-sh');
        options.onToolCall('bash', { command: 'git log' }, 'call-bare');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      const events: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'inspect', workspace, permissionMode: 'manual', approve: vi.fn(async () => ({ approved: true })) },
        event => events.push(event),
      );
      expect(events).toContainEqual({
        type: 'tool', name: 'bash', phase: 'call', toolCallId: 'call-sh',
        input: { command: 'git status', description: '查看工作区状态' },
      });
      // description stays optional: a call without one keeps the bare command.
      expect(events).toContainEqual({
        type: 'tool', name: 'bash', phase: 'call', toolCallId: 'call-bare',
        input: { command: 'git log' },
      });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('live tool result events carry bounded output text for the row', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const long = 'x'.repeat(5000);
      const runEphemeral = vi.fn(async (options: any) => {
        options.onToolCall('bash', { command: 'echo hi' }, 'call-out');
        options.onToolResult('bash', {
          data: { stdout: 'hi\n', stderr: '', exitCode: 0 },
          ui: { props: { command: 'echo hi', output: 'hi\n' } },
        }, 'call-out');
        options.onToolCall('bash', { command: 'ls missing' }, 'call-warn');
        options.onToolResult('bash', {
          data: { stdout: '', stderr: 'warn\n', exitCode: 0 },
          ui: { props: { output: '[stderr]\nwarn', status: 'warning' } },
        }, 'call-warn');
        options.onToolCall('grep', { pattern: 'x' }, 'call-trunc');
        options.onToolResult('grep', {
          data: { truncated: true, nextOffset: 100 },
          ui: { props: { output: 'a.ts:1:x', status: 'bogus' } },
        }, 'call-trunc');
        options.onToolCall('bash', { command: 'seq 1 90000' }, 'call-long');
        options.onToolResult('bash', {
          data: { stdout: long, stderr: '', exitCode: 0 },
          ui: { props: { output: long } },
        }, 'call-long');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      const events: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'run', workspace, permissionMode: 'manual', approve: vi.fn(async () => ({ approved: true })) },
        event => events.push(event),
      );
      expect(events).toContainEqual({
        type: 'tool', name: 'bash', phase: 'result', toolCallId: 'call-out',
        ok: true, output: 'hi',
      });
      // stderr with exit 0: warning mark rides along, ok stays true.
      expect(events).toContainEqual({
        type: 'tool', name: 'bash', phase: 'result', toolCallId: 'call-warn',
        ok: true, output: '[stderr]\nwarn', status: 'warning',
      });
      // Truncation is a bounded boolean; a non-enum status never crosses.
      expect(events).toContainEqual({
        type: 'tool', name: 'grep', phase: 'result', toolCallId: 'call-trunc',
        ok: true, output: 'a.ts:1:x', truncated: true,
      });
      const bounded = events.find(event =>
        event.type === 'tool' && event.phase === 'result'
        && event.toolCallId === 'call-long');
      // The channel is bounded: the row shows the head of the output.
      expect((bounded as { output?: string }).output).toHaveLength(4000);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('manual mode registers tools and asks before a write; approval executes', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.tools = Object.keys(options.tools);
        seen.workspace = options.workspace;
        const context = {
          runId: 'run-1', invocationId: 'call-1', toolName: 'file_write',
          input: { path: 'out.txt', content: 'written' },
        };
        seen.decision = await options.authorization.evaluate(context);
        seen.approved = await options.authorization.approve(context);
        if (seen.approved) {
          options.onToolCall('file_write', context.input, 'call-1');
          const result = await options.tools.file_write.execute(context.input, { toolCallId: 'call-1' });
          options.onToolResult('file_write', {
            ...result,
            ui: { props: { structuredDiff: { status: 'ready', rows: [], added: 1, removed: 0, omitted: 0 }, secret: 'nope' } },
          }, 'call-1');
        }
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      const events: DesktopLocalChatEvent[] = [];
      const approve = vi.fn(async () => ({ approved: true }));
      await runtime.runChat(
        { prompt: 'write out.txt', workspace, permissionMode: 'manual', approve },
        event => events.push(event),
      );
      expect(seen.workspace).toBe(workspace);
      expect(seen.tools).toEqual([
        'preview', 'bash', 'powershell', 'file_read', 'NotebookRead', 'file_write',
        'file_edit', 'file_patch', 'NotebookEdit', 'grep', 'glob', 'local_git',
        'project_memory', 'lsp', 'web_fetch', 'activate_skill',
        'EnterPlanMode', 'AskUserQuestion', 'ExitPlanMode',
      ]);
      expect(seen.decision).toBe('ask');
      expect(seen.approved).toBe(true);
      expect(approve).toHaveBeenCalledWith(expect.objectContaining({
        toolName: 'file_write',
        input: { path: 'out.txt', content: 'written' },
      }));
      expect(existsSync(join(workspace, 'out.txt'))).toBe(true);
      const started = events.find(event => event.type === 'started');
      expect(started).toMatchObject({
        permissionMode: 'manual',
        tools: expect.arrayContaining(['bash', 'file_write']),
        sandbox: { platform: expect.any(String) },
      });
      expect(events).toContainEqual(expect.objectContaining({
        type: 'approval-request', toolName: 'file_write',
      }));
      expect(events).toContainEqual({
        type: 'tool', name: 'file_write', phase: 'call', toolCallId: 'call-1',
        input: { path: 'out.txt' },
      });
      const resultEvent = events.find(
        event => event.type === 'tool' && event.phase === 'result',
      );
      expect(resultEvent).toMatchObject({
        ok: true,
        structuredDiff: { status: 'ready', added: 1 },
      });
      // Only the bounded diff crosses; other result fields stay in the host.
      expect(JSON.stringify(resultEvent)).not.toContain('secret');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('AskUserQuestion executes only with the user answer receipt (A6)', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const seen: Record<string, unknown> = {};
      const question = {
        questions: [{
          question: 'Which approach?', header: 'Approach', multiSelect: false,
          options: [
            { label: 'Fast', description: 'Ship quickly' },
            { label: 'Safe', description: 'Verify first' },
          ],
        }],
      };
      const runEphemeral = vi.fn(async (options: any) => {
        seen.delegation = options.delegation;
        seen.agentMcpHost = typeof options.agentMcpHost;
        seen.skills = options.skills?.map((skill: any) => skill.manifest.name);
        const context = {
          runId: 'run-1', invocationId: 'ask-1',
          toolName: 'AskUserQuestion', input: question,
        };
        seen.decision = await options.authorization.evaluate(context);
        seen.approved = await options.authorization.approve(context);
        seen.result = await options.tools.AskUserQuestion.execute(
          question, { toolCallId: 'ask-1' });
        // A second call without a fresh answer must not reuse the receipt.
        seen.replay = await options.tools.AskUserQuestion.execute(
          question, { toolCallId: 'ask-1' });
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      const approve = vi.fn(async () => ({
        approved: true,
        inquiryResponse: {
          status: 'answered' as const,
          answers: { 'Which approach?': 'Safe' },
        },
      }));
      await runtime.runChat(
        { prompt: 'ask me', workspace, permissionMode: 'manual', approve },
        () => undefined,
      );
      expect(seen.decision).toBe('ask');
      expect(seen.approved).toBe(true);
      expect(seen.result).toEqual({
        status: 'answered', answers: { 'Which approach?': 'Safe' },
      });
      expect(seen.replay).toMatchObject({ error: expect.any(String) });
      expect(seen.delegation).toEqual({});
      expect(seen.agentMcpHost).toBe('function');
      expect(Array.isArray(seen.skills)).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('workspace skill is discovered, catalogued and activatable (A6)', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const skillDir = join(workspace, '.ocean', 'skills', 'review');
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, 'SKILL.md'),
        '---\nname: review\ndescription: Review code\n---\nCheck the diff carefully.');
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.systemPrompt = options.systemPrompt;
        seen.skillNames = options.skills.map((skill: any) => skill.manifest.name);
        seen.activated = await options.tools.activate_skill.execute(
          { skill_name: 'review' }, { toolCallId: 'skill-1' });
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      await runtime.runChat(
        { prompt: 'review', workspace, permissionMode: 'auto', approve: async () => ({ approved: true }) },
        () => undefined,
      );
      expect(seen.skillNames).toContain('review');
      expect(String(seen.systemPrompt)).toContain('review');
      expect(JSON.stringify(seen.activated)).toContain('Check the diff carefully.');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('listSkills projects invocable workspace skills; skillName activates via manual channel', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const skillDir = join(workspace, '.ocean', 'skills', 'review');
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, 'SKILL.md'),
        '---\nname: review\ndescription: Review code\n---\nCheck the diff carefully.');
      const hiddenDir = join(workspace, '.ocean', 'skills', 'hidden');
      mkdirSync(hiddenDir, { recursive: true });
      writeFileSync(join(hiddenDir, 'SKILL.md'),
        '---\nname: hidden\ndescription: Hidden\nuser-invocable: false\n---\nSecret.');
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.prompt = options.prompt;
        seen.tools = Object.keys(options.tools);
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      const listed = await runtime.listSkills(workspace);
      expect(listed).toContainEqual(expect.objectContaining({
        name: 'review', description: 'Review code',
      }));
      expect(listed.map(skill => skill.name)).not.toContain('hidden');

      await runtime.runChat(
        { prompt: 'look at this', workspace, skillName: 'review',
          webSearch: false, permissionMode: 'auto',
          approve: async () => ({ approved: true }) },
        () => undefined,
      );
      // Manual-invocation prefix is what deterministically runs
      // activate_skill in the Core runtime before the model.
      expect(seen.prompt).toBe('/review look at this');
      // Web-search toggle off: web tools are not registered.
      expect(seen.tools).not.toContain('web_fetch');
      expect(seen.tools).not.toContain('web_search');
      expect(seen.tools).toContain('activate_skill');

      await runtime.runChat(
        { prompt: 'search it', workspace, webSearch: true,
          permissionMode: 'auto', approve: async () => ({ approved: true }) },
        () => undefined,
      );
      expect(seen.prompt).toBe('search it');
      expect(seen.tools).toContain('web_fetch');

      // Unknown skill fails explicitly instead of silently dropping.
      const events: DesktopLocalChatEvent[] = [];
      await expect(runtime.runChat(
        { prompt: 'hi', workspace, skillName: 'nope',
          permissionMode: 'auto', approve: async () => ({ approved: true }) },
        event => events.push(event),
      )).rejects.toThrow(/not available/);
      expect(events.at(-1)).toMatchObject({ type: 'error' });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('knowledge toggle registers rag_search locally; off or unconnected never pretends (18A)', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.tools = Object.keys(options.tools);
        if (options.tools.rag_search) {
          seen.result = await options.tools.rag_search.execute(
            { query: 'limit', limit: 2 }, { toolCallId: 'k1' });
        }
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const knowledgeSearch = vi.fn(async (..._args: unknown[]) => ({ status: 'Success', results: [] }));
      const runtime = await createDesktopLocalRuntime({
        env: {}, home: mkdtempSync(join(tmpdir(), 'ocean-desktop-home-')),
        router: fakeRouter(),
        classify: vi.fn(async () => ({ verdict: 'allow', reason: 'ok' })) as never,
        runEphemeral: runEphemeral as never, now: () => OFF_PEAK,
        userId: 'tester', knowledgeSearch,
      });
      await runtime.runChat(
        { prompt: 'ask kb', workspace, knowledge: true, webSearch: false,
          permissionMode: 'auto', approve: async () => ({ approved: true }) },
        () => undefined,
      );
      expect(seen.tools).toContain('rag_search');
      expect(seen.tools).not.toContain('web_search');
      expect(knowledgeSearch.mock.calls[0].slice(0, 2)).toEqual(['limit', 2]);
      // Workspace-bound main turn stamps work domain, memory on.
      expect(knowledgeSearch.mock.calls[0][3]).toEqual({
        memoryDomain: 'work', memoryEnabled: true,
      });
      // Per-session memory off reaches the RAG stamp: documents only.
      await runtime.runChat(
        { prompt: 'ask kb', workspace, knowledge: true, webSearch: false,
          memoryEnabled: false,
          permissionMode: 'auto', approve: async () => ({ approved: true }) },
        () => undefined,
      );
      expect(knowledgeSearch.mock.calls.at(-1)?.[3]).toEqual({
        memoryDomain: 'work', memoryEnabled: false,
      });
      await runtime.runChat(
        { prompt: 'plain', workspace, knowledge: false,
          permissionMode: 'auto', approve: async () => ({ approved: true }) },
        () => undefined,
      );
      expect(seen.tools).not.toContain('rag_search');
      const unconnected = await workspaceRuntime(runEphemeral);
      await expect(unconnected.runChat(
        { prompt: 'ask kb', workspace, knowledge: true,
          permissionMode: 'auto', approve: async () => ({ approved: true }) },
        () => undefined,
      )).rejects.toThrow(/Gateway connection/);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('skill discovery failure surfaces its cause; delegate_task is visible when definitions exist', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    try {
      const runtime = await createDesktopLocalRuntime({
        env: {}, home, workspace,
        router: fakeRouter(),
        classify: vi.fn(async () => 'allow') as never,
        runEphemeral: fakeEphemeral() as never,
        now: () => OFF_PEAK, userId: 'tester',
      });
      // Missing root: discovery throws instead of a silent empty list.
      await expect(runtime.listSkills(join(workspace, 'missing-root')))
        .rejects.toThrow(/Skill discovery failed/);
      // No subagent definitions yet: no delegate_task on the surface.
      // (User-level definitions on the test machine would also count,
      // so only assert the positive direction below.)
      const agentDir = join(workspace, '.ocean', 'agents');
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(join(agentDir, 'reviewer.md'),
        '---\nname: reviewer\ndescription: Review code\n---\nReview the diff.');
      expect(runtime.status().tools).toContain('delegate_task');
      const events: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'hi', workspace, permissionMode: 'auto',
          approve: async () => ({ approved: true }) },
        event => events.push(event),
      );
      const started = events.find(event => event.type === 'started');
      expect(started).toMatchObject({
        tools: expect.arrayContaining(['delegate_task']),
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('subagent load failure is never silent: status, warning, started, no delegate_task', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    try {
      // A file where the agents directory should be: loadSubagents
      // throws ENOTDIR instead of returning an empty definition list.
      writeFileSync(join(workspace, '.claude'), 'not a directory');
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.delegation = options.delegation;
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await createDesktopLocalRuntime({
        env: {}, home, workspace,
        router: fakeRouter(),
        classify: vi.fn(async () => 'allow') as never,
        runEphemeral: runEphemeral as never,
        now: () => OFF_PEAK, userId: 'tester',
      });
      const status = runtime.status();
      expect(status.tools).not.toContain('delegate_task');
      expect(status.delegationError).toBeTruthy();
      const events: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'hi', workspace, permissionMode: 'auto',
          approve: async () => ({ approved: true }) },
        event => events.push(event),
      );
      const started = events.find(event => event.type === 'started') as any;
      expect(started.tools).not.toContain('delegate_task');
      expect(started.delegationError).toBe(status.delegationError);
      expect(events).toContainEqual(expect.objectContaining({
        type: 'warning',
        message: expect.stringContaining('delegate_task is unavailable'),
      }));
      // The Core runtime is not handed a gate that re-loads and throws.
      expect(seen.delegation).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('sensitive-topic project memory: refused by default, saved with notice when on', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    try {
      const seen: Record<string, any> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.systemPrompt = options.systemPrompt;
        seen.result = await options.tools.project_memory.execute(
          { action: 'save', key: 'health', text: '用户患有糖尿病', sensitiveTopic: true },
          { toolCallId: 'mem-1' });
        options.onToolResult('project_memory', seen.result, 'mem-1');
        if (seen.result.saved) {
          await options.tools.project_memory.execute(
            { action: 'forget', key: 'health' }, { toolCallId: 'mem-2' });
        }
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral, undefined, home);
      const offEvents: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'hi', workspace, permissionMode: 'manual' },
        event => offEvents.push(event),
      );
      expect(seen.result.saved).toBe(false);
      expect(seen.result.error).toContain('sensitive-topic memory is off');
      expect(seen.systemPrompt).toContain('OFF');
      expect(offEvents.some(event => event.type === 'warning'
        && event.message.includes('sensitive-topic memory'))).toBe(false);

      mkdirSync(join(home, '.ocean'), { recursive: true, mode: 0o700 });
      writeFileSync(join(home, '.ocean', 'settings.json'),
        JSON.stringify({ memorySensitiveTopicsEnabled: true }));
      const onEvents: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'hi', workspace, permissionMode: 'manual' },
        event => onEvents.push(event),
      );
      expect(seen.result).toMatchObject({ saved: true, sensitiveTopic: true });
      expect(seen.systemPrompt).toContain('ON');
      expect(onEvents).toContainEqual(expect.objectContaining({
        type: 'warning',
        message: expect.stringContaining('Saved a sensitive-topic memory'),
      }));
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('skill/web without a bound folder runs on the restricted surface', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      mkdirSync(join(home, '.ocean'), { mode: 0o700 });
      const skillDir = join(home, '.ocean', 'skills', 'greet');
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, 'SKILL.md'),
        '---\nname: greet\ndescription: Greet\n---\nSay hello.');
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.prompt = options.prompt;
        seen.tools = Object.keys(options.tools);
        seen.systemPrompt = options.systemPrompt;
        seen.skills = options.skills?.map((skill: any) => skill.manifest.name);
        seen.delegation = options.delegation;
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await createDesktopLocalRuntime({
        env: {}, home, workspace,
        router: fakeRouter(),
        classify: vi.fn(async () => 'allow') as never,
        runEphemeral: runEphemeral as never,
        now: () => OFF_PEAK, userId: 'tester',
      });
      await runtime.runChat(
        { prompt: 'hi there', skillName: 'greet', webSearch: true,
          permissionMode: 'auto', approve: async () => ({ approved: true }) },
        () => undefined,
      );
      expect(seen.prompt).toBe('/greet hi there');
      expect(seen.skills).toContain('greet');
      expect(seen.tools).toContain('activate_skill');
      expect(seen.tools).toContain('web_fetch');
      expect(String(seen.systemPrompt)).toContain('Web search is on');
      // No silent widening: file/shell/plan/delegation stay out.
      expect(seen.tools).not.toContain('bash');
      expect(seen.tools).not.toContain('file_write');
      expect(seen.tools).not.toContain('EnterPlanMode');
      expect(seen.delegation).toBeUndefined();

      // Issue 11: skill-only restricted surface (toggle off or
      // absent) retains no web tools, and the prompt says so.
      for (const webSearch of [false, undefined] as const) {
        await runtime.runChat(
          { prompt: 'hi there', skillName: 'greet', webSearch,
            permissionMode: 'auto', approve: async () => ({ approved: true }) },
          () => undefined,
        );
        expect(seen.tools).toContain('activate_skill');
        expect(seen.tools).not.toContain('web_fetch');
        expect(seen.tools).not.toContain('web_search');
        expect(String(seen.systemPrompt)).toContain('Web search is off');
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('unreachable MCP server degrades to no MCP tools, run proceeds (A6)', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    try {
      mkdirSync(join(home, '.ocean'), { recursive: true, mode: 0o700 });
      writeFileSync(join(home, '.ocean', 'mcp.json'), JSON.stringify({
        mcpServers: [{
          id: 'broken', name: 'broken', enabled: true,
          command: 'ocean-nonexistent-mcp-binary', args: [],
        }],
      }), { mode: 0o600 });
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.tools = Object.keys(options.tools);
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral, undefined, home);
      const result = await runtime.runChat(
        { prompt: 'hi', workspace, permissionMode: 'auto', approve: async () => ({ approved: true }) },
        () => undefined,
      );
      expect(result.text).toBe('done');
      expect((seen.tools as string[]).some(name => name.startsWith('mcp__'))).toBe(false);
      expect(seen.tools).toContain('web_fetch');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('project memory is recalled into the prompt tail and writable via the tool (A5)', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    try {
      const { updateProjectMemory } = await import(
        '@ocean/local-tools/utils/project-context.js');
      await updateProjectMemory(workspace, 'lang', '偏好中文回答', home);
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.systemPrompt = options.systemPrompt;
        seen.tools = Object.keys(options.tools);
        // Auto write-back path: the tool executes without approval.
        seen.saved = await options.tools.project_memory.execute(
          { action: 'save', key: 'city', text: '住在南京' }, { toolCallId: 'call-1' });
        seen.refused = await options.tools.project_memory.execute(
          { action: 'save', key: 'secret', text: 'password: hunter2' }, { toolCallId: 'call-2' });
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral, undefined, home);
      await runtime.runChat(
        { prompt: 'hi', workspace, permissionMode: 'manual' },
        () => {},
      );
      expect(seen.tools).toContain('project_memory');
      expect(seen.systemPrompt).toContain('## Project memory');
      expect(seen.systemPrompt).toContain('偏好中文回答');
      // Tail placement: recalled notes after the stable prompt prefix.
      expect((seen.systemPrompt as string).indexOf('## Project memory'))
        .toBeGreaterThan((seen.systemPrompt as string).indexOf('Tool calls may require'));
      expect(seen.saved).toMatchObject({ saved: true });
      expect(seen.refused).toMatchObject({ saved: false });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('denied project_memory gets no write guidance and no recall (issue 5)', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    try {
      const { updateProjectMemory } = await import(
        '@ocean/local-tools/utils/project-context.js');
      await updateProjectMemory(workspace, 'lang', '偏好中文回答', home);
      mkdirSync(join(workspace, '.ocean'), { recursive: true });
      writeFileSync(join(workspace, '.ocean', 'settings.json'),
        JSON.stringify({ deny: ['project_memory'] }));
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.systemPrompt = options.systemPrompt;
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral, undefined, home);
      await runtime.runChat(
        { prompt: 'hi', workspace, permissionMode: 'manual' },
        () => {},
      );
      expect(seen.systemPrompt).not.toContain('project_memory tool');
      expect(seen.systemPrompt).not.toContain('偏好中文回答');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('worktree opt-in isolates the run workspace and reports the branch', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-wt-'));
    try {
      const { execFileSync } = await import('node:child_process');
      const { writeFileSync } = await import('node:fs');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: workspace, stdio: 'pipe' });
      git('init', '-q');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test');
      writeFileSync(join(workspace, 'file.txt'), 'base\n');
      writeFileSync(join(workspace, '.gitignore'), '.ocean/\n');
      git('add', '.');
      git('commit', '-qm', 'base');
      const seen: Record<string, unknown> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        seen.workspace = options.workspace;
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      const events: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'edit', workspace, sessionId: 'wt-session', worktree: true },
        event => events.push(event),
      );
      expect(seen.workspace).toContain(join('.ocean', 'worktrees'));
      expect(seen.workspace).not.toBe(workspace);
      const started = events.find(event => event.type === 'started');
      expect(started).toMatchObject({
        worktree: { branch: expect.stringMatching(/^ocean\/session-/), created: true },
      });
      // Second turn of the same session resumes, never recreates.
      await runtime.runChat(
        { prompt: 'again', workspace, sessionId: 'wt-session', worktree: true },
        event => events.push(event),
      );
      const startedAgain = events.filter(event => event.type === 'started')[1];
      expect(startedAgain).toMatchObject({ worktree: { created: false } });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('branch pick bases the run: switch in place, dirty refuses, worktree from tip', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-branch-'));
    try {
      const { execFileSync } = await import('node:child_process');
      const { writeFileSync } = await import('node:fs');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: workspace, encoding: 'utf8' });
      git('init', '-q');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test');
      writeFileSync(join(workspace, 'file.txt'), 'base\n');
      writeFileSync(join(workspace, '.gitignore'), '.ocean/\n');
      git('add', '.');
      git('commit', '-qm', 'base');
      const initial = git('branch', '--show-current').trim();
      git('checkout', '-qb', 'feat/picked');
      writeFileSync(join(workspace, 'picked.txt'), 'picked\n');
      git('add', '.');
      git('commit', '-qm', 'picked');
      git('checkout', '-q', initial);
      const runEphemeral = vi.fn(async (options: any) => {
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      // Dirty checkout: the switch refuses explicitly, model never runs.
      writeFileSync(join(workspace, 'file.txt'), 'dirty\n');
      const dirtyEvents: DesktopLocalChatEvent[] = [];
      await expect(runtime.runChat(
        { prompt: 'edit', workspace, sessionId: 'br-session', branch: 'feat/picked' },
        event => dirtyEvents.push(event),
      )).rejects.toThrow(/uncommitted or untracked/);
      expect(runEphemeral).not.toHaveBeenCalled();
      expect(dirtyEvents).toContainEqual(expect.objectContaining({
        type: 'error',
        message: expect.stringMatching(/uncommitted or untracked/),
      }));
      expect(git('branch', '--show-current').trim()).toBe(initial);
      // Clean retry with the same pick switches and runs there.
      git('checkout', '--', 'file.txt');
      await runtime.runChat(
        { prompt: 'edit', workspace, sessionId: 'br-session', branch: 'feat/picked' },
        () => {},
      );
      expect(runEphemeral).toHaveBeenCalledTimes(1);
      expect(git('branch', '--show-current').trim()).toBe('feat/picked');
      // Worktree pick: session branch starts at the picked tip,
      // main checkout stays where it is.
      git('checkout', '-q', initial);
      const wtEvents: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'edit', workspace, sessionId: 'br-wt', worktree: true, branch: 'feat/picked' },
        event => wtEvents.push(event),
      );
      const started = wtEvents.find(event => event.type === 'started') as any;
      expect(started.worktree.branch).toMatch(/^ocean\/session-/);
      expect(existsSync(join(started.worktree.path, 'picked.txt'))).toBe(true);
      expect(git('branch', '--show-current').trim()).toBe(initial);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('local plan review carries plan text and approval mode choice', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const seen: Record<string, any> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        const enter = { runId: 'run-1', invocationId: 'enter-1', toolName: 'EnterPlanMode', input: {} };
        seen.enterApproved = await options.authorization.approve(enter);
        const entered = await options.tools.EnterPlanMode.execute({}, { toolCallId: 'enter-1' });
        seen.planPath = entered.data.filePath;
        await options.tools.file_write.execute(
          { path: seen.planPath, content: 'Inspect, then update tests.' },
          { toolCallId: 'write-1' });
        const exit = { runId: 'run-1', invocationId: 'exit-1', toolName: 'ExitPlanMode', input: {} };
        seen.exitApproved = await options.authorization.approve(exit);
        seen.exited = await options.tools.ExitPlanMode.execute({}, { toolCallId: 'exit-1' });
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      const requests: any[] = [];
      await runtime.runChat(
        { prompt: 'plan it', workspace, permissionMode: 'manual',
          approve: async (request: any) => {
            requests.push(request);
            return request.toolName === 'ExitPlanMode'
              ? { approved: true, mode: 'auto' as const } : { approved: true };
          } },
        () => {},
      );
      expect(seen.enterApproved).toBe(true);
      expect(seen.exitApproved).toBe(true);
      expect(requests.at(-1).planReview.text).toContain('Inspect, then update tests.');
      expect(requests.at(-1).planReview.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(seen.exited.data.message).toContain('User has approved your plan');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('ExitPlanMode without data warns explicitly and keeps the previous mode', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const seen: Record<string, any> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        const enter = { runId: 'run-1', invocationId: 'enter-1', toolName: 'EnterPlanMode', input: {} };
        await options.authorization.approve(enter);
        const entered = await options.tools.EnterPlanMode.execute({}, { toolCallId: 'enter-1' });
        await options.tools.file_write.execute(
          { path: entered.data.filePath, content: 'Inspect, then update tests.' },
          { toolCallId: 'write-1' });
        const exit = { runId: 'run-1', invocationId: 'exit-1', toolName: 'ExitPlanMode', input: {} };
        seen.exitApproved = await options.authorization.approve(exit);
        // No data: the receipt is bound to exit-1, this call is not.
        seen.failed = await options.tools.ExitPlanMode.execute({}, { toolCallId: 'other' });
        // The real exit still settles, restoring the previous mode:
        // the chosen auto mode was not applied by the failed call.
        seen.exited = await options.tools.ExitPlanMode.execute({}, { toolCallId: 'exit-1' });
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      const events: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        { prompt: 'plan it', workspace, permissionMode: 'manual',
          approve: async (request: any) => request.toolName === 'ExitPlanMode'
            ? { approved: true, mode: 'auto' as const } : { approved: true } },
        event => events.push(event),
      );
      expect(seen.exitApproved).toBe(true);
      expect(seen.failed.data).toBeUndefined();
      expect(seen.failed.warning).toContain('was not applied');
      expect(seen.failed.warning).toContain('previous permission mode remains');
      expect(seen.failed.error).toContain('was not applied');
      expect(events).toContainEqual(expect.objectContaining({
        type: 'warning',
        message: expect.stringContaining('Plan exit did not complete'),
      }));
      expect(seen.exited.data.mode).toBe('manual');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('always-allow writes a precise rule, not the whole tool (A8)', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-home-'));
    try {
      const seen: Record<string, any> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        const write = { runId: 'run-1', invocationId: 'call-1', toolName: 'file_write',
          input: { path: 'out.txt', content: 'written' } };
        seen.writeVerdict = await options.authorization.approve(write);
        await seen.writeVerdict.apply();
        seen.samePath = await options.authorization.evaluate(write);
        seen.otherPath = await options.authorization.evaluate({ ...write,
          input: { path: 'other.txt', content: 'written' } });
        const bash = { runId: 'run-1', invocationId: 'call-2', toolName: 'bash',
          input: { command: 'npm test' } };
        seen.bashVerdict = await options.authorization.approve(bash);
        await seen.bashVerdict.apply();
        seen.sameCommand = await options.authorization.evaluate(bash);
        seen.otherCommand = await options.authorization.evaluate({ ...bash,
          input: { command: 'npm run build' } });
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral, undefined, home);
      await runtime.runChat(
        { prompt: 'write and test', workspace, sessionId: 'precise-session',
          permissionMode: 'manual',
          approve: async (request: any) => request.toolName === 'bash'
            ? { approved: true, ruleScope: 'session' as const }
            : { approved: true, ruleScope: 'persistent' as const } },
        () => {},
      );
      expect(seen.writeVerdict.kind).toBe('permission_update_allow');
      expect(seen.samePath).toBe('allow');
      expect(seen.otherPath).toBe('ask');
      expect(seen.bashVerdict.kind).toBe('permission_update_allow');
      expect(seen.sameCommand).toBe('allow');
      expect(seen.otherCommand).toBe('ask');
      const settings = readFileSync(join(workspace, '.ocean', 'settings.local.json'), 'utf8');
      expect(settings).toContain('file_write(out.txt)');
      expect(settings).not.toContain('"file_write"');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('approve-and-switch-to-auto applies the tier; denial feedback is explicit', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const seen: Record<string, any> = {};
      const runEphemeral = vi.fn(async (options: any) => {
        const bash = { runId: 'run-1', invocationId: 'call-1', toolName: 'bash',
          input: { command: 'npm test' } };
        seen.before = await options.authorization.evaluate(bash);
        seen.verdict = await options.authorization.approve(bash);
        await seen.verdict.apply();
        seen.after = await options.authorization.evaluate(bash);
        seen.denied = await options.authorization.approve({ ...bash, invocationId: 'call-2' });
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      let calls = 0;
      await runtime.runChat(
        { prompt: 'test', workspace, sessionId: 'auto-switch-session',
          permissionMode: 'manual',
          approve: async () => (++calls === 1
            ? { approved: true, mode: 'auto' as const }
            : { approved: false, feedback: 'use staging instead' }) },
        () => {},
      );
      expect(seen.before).toBe('ask');
      expect(seen.verdict.kind).toBe('permission_update_allow');
      expect(seen.after).not.toBe('ask');
      expect(seen.denied).toEqual({
        kind: 'explicit_denial', feedback: 'use staging instead',
      });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('manual denial and missing approver both deny', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const approvals: unknown[] = [];
      const runEphemeral = vi.fn(async (options: any) => {
        approvals.push(await options.authorization.approve({
          runId: 'run-1', invocationId: 'call-1', toolName: 'bash',
          input: { command: 'rm -rf build' },
        }));
        return { text: 'ok', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral);
      await runtime.runChat(
        { prompt: 'clean', workspace, permissionMode: 'manual', approve: async () => ({ approved: false }) },
        () => {},
      );
      await runtime.runChat(
        { prompt: 'clean', workspace, permissionMode: 'manual' },
        () => {},
      );
      expect(approvals).toEqual([false, false]);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('auto mode triggers the classifier with the user request', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const classify = vi.fn(async (_input: any) => ({ verdict: 'allow', reason: 'routine' }));
      const decisions: unknown[] = [];
      const runEphemeral = vi.fn(async (options: any) => {
        decisions.push(await options.authorization.evaluate({
          runId: 'run-1', invocationId: 'call-1', toolName: 'bash',
          input: { command: 'npm test' },
        }));
        return { text: 'ok', snapshot: { state: 'completed' } };
      });
      const runtime = await workspaceRuntime(runEphemeral, classify);
      await runtime.runChat(
        { prompt: 'run the tests', workspace, permissionMode: 'auto' },
        () => {},
      );
      expect(decisions).toEqual(['allow']);
      expect(classify).toHaveBeenCalled();
      expect(classify.mock.calls[0][0]).toMatchObject({
        toolName: 'bash',
        userRequest: 'run the tests',
      });
      expect(runtime.status().classifier.triggered).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('invalid workspace paths fail before any tool registration', async () => {
    const runEphemeral = fakeEphemeral();
    const runtime = await workspaceRuntime(runEphemeral);
    const events: DesktopLocalChatEvent[] = [];
    await expect(runtime.runChat(
      { prompt: 'hi', workspace: 'relative/path' },
      event => events.push(event),
    )).rejects.toThrow('must be absolute');
    await expect(runtime.runChat(
      { prompt: 'hi', workspace: join(tmpdir(), 'ocean-missing-workspace-xyz') },
      () => {},
    )).rejects.toThrow('does not exist');
    expect(runEphemeral).not.toHaveBeenCalled();
    expect(events).toEqual([
      { type: 'error', message: 'Local workspace path must be absolute.' },
    ]);
  });
});

describe('desktop local host approval and branch protocol', () => {
  test('approval request is posted and the response settles it', async () => {
    const posted: any[] = [];
    let approved: unknown;
    const runtime: DesktopLocalRuntime = {
      status: () => ({
        priceTier: 'offPeak',
        classifier: { wired: true, triggered: false },
        tools: [],
        sandbox: { enabled: false, platform: 'linux', available: false },
      }),
      runChat: vi.fn(async (input: any, onEvent: any) => {
        onEvent({
          type: 'approval-request', approvalId: 'a1',
          toolName: 'bash', input: { command: 'ls' },
        });
        approved = await input.approve({
          approvalId: 'a1', toolName: 'bash', input: { command: 'ls' },
        });
        onEvent({
          type: 'completed', text: 'ok',
          model: { id: 'm', provider: 'deepseek' }, priceTier: 'offPeak',
        });
        return { text: 'ok', model: { id: 'm', provider: 'deepseek' }, priceTier: 'offPeak' as const };
      }) as never,
      classify: vi.fn(async () => 'allow') as never,
      loadHistory: vi.fn(async () => ({
        turns: [], workspacePath: null, exists: false,
      })),
      listLocalSessions: vi.fn(async () => ({
        sessions: [], unreadableCount: 0, sideUnreadableCount: 0, unreadableFiles: [],
      })),
      searchLocalSessions: vi.fn(async () => ({
        hits: [], unreadableCount: 0, sideUnreadableCount: 0, unreadableFiles: [], truncated: false,
      })),
      setLocalSessionArchived: vi.fn(async () => true),
      deleteLocalSession: vi.fn(async () => true),
      clearLocalSession: vi.fn(async () => true),
      renameLocalSession: vi.fn(async () => true),
      setLocalSessionPinned: vi.fn(async () => true),
      exportLocalSession: vi.fn(async () => ({
        filename: 'session.md', markdown: '# Session',
      })),
      retryHistorySave: vi.fn(async () => true),
      listSideChats: vi.fn(async () => []),
      deleteSideChat: vi.fn(async () => true),
      clearSideChat: vi.fn(async () => true),
      updateSideChatDirectories: vi.fn(async () => true),
      listSkills: vi.fn(async () => []),
      workspaceTrust: vi.fn(async (path: string) => ({ trusted: true, path })),
      getMemorySensitiveTopics: vi.fn(async () => ({ enabled: false })),
      setMemorySensitiveTopics: vi.fn(async (enabled: boolean) => ({ enabled })),
      listRewind: vi.fn(async () => ({ turns: [], limits: {} as never, scopeNote: '' })),
      previewRewind: vi.fn(async () => ({
        restore: [], remove: [], conflicts: [], conflictReasons: {},
        skipped: [], failed: [], checkpointIds: [],
        counts: { restored: 0, skipped: 0, failed: 0 },
        warnings: [], scopeNote: '',
      })),
      applyRewind: vi.fn(async () => ({
        restore: [], remove: [], conflicts: [], conflictReasons: {},
        skipped: [], failed: [], checkpointIds: [],
        counts: { restored: 0, skipped: 0, failed: 0 },
        warnings: [], scopeNote: '',
        mode: 'both' as const, conversationTruncated: true,
      })),
    };
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => runtime,
      post: message => posted.push(message),
    });
    const chat = handle({
      type: 'local-chat', requestId: 'r1', prompt: 'hi',
      workspace: '/tmp', permissionMode: 'manual',
    });
    await vi.waitFor(() => expect(posted).toContainEqual(expect.objectContaining({
      type: 'local-approval-request', requestId: 'r1', approvalId: 'a1',
    })));
    // The ask travels as its own message, not duplicated as a chat event.
    expect(posted.filter(m => m.type === 'local-chat-event')).toEqual([]);
    await handle({
      type: 'local-approval-response', requestId: 'r1', approvalId: 'a1',
      approved: true, ruleScope: 'persistent',
    });
    await chat;
    expect(approved).toEqual({ approved: true, ruleScope: 'persistent' });
  });

  test('approval timeout denies', async () => {
    const posted: any[] = [];
    let approved: unknown;
    const runtime: DesktopLocalRuntime = {
      status: () => ({
        priceTier: 'offPeak',
        classifier: { wired: true, triggered: false },
        tools: [],
        sandbox: { enabled: false, platform: 'linux', available: false },
      }),
      runChat: vi.fn(async (input: any, onEvent: any) => {
        approved = await input.approve({
          approvalId: 'a1', toolName: 'bash', input: { command: 'ls' },
        });
        onEvent({
          type: 'completed', text: 'ok',
          model: { id: 'm', provider: 'deepseek' }, priceTier: 'offPeak',
        });
        return { text: 'ok', model: { id: 'm', provider: 'deepseek' }, priceTier: 'offPeak' as const };
      }) as never,
      classify: vi.fn(async () => 'allow') as never,
      loadHistory: vi.fn(async () => ({
        turns: [], workspacePath: null, exists: false,
      })),
      listLocalSessions: vi.fn(async () => ({
        sessions: [], unreadableCount: 0, sideUnreadableCount: 0, unreadableFiles: [],
      })),
      searchLocalSessions: vi.fn(async () => ({
        hits: [], unreadableCount: 0, sideUnreadableCount: 0, unreadableFiles: [], truncated: false,
      })),
      setLocalSessionArchived: vi.fn(async () => true),
      deleteLocalSession: vi.fn(async () => true),
      clearLocalSession: vi.fn(async () => true),
      renameLocalSession: vi.fn(async () => true),
      setLocalSessionPinned: vi.fn(async () => true),
      exportLocalSession: vi.fn(async () => ({
        filename: 'session.md', markdown: '# Session',
      })),
      retryHistorySave: vi.fn(async () => true),
      listSideChats: vi.fn(async () => []),
      deleteSideChat: vi.fn(async () => true),
      clearSideChat: vi.fn(async () => true),
      updateSideChatDirectories: vi.fn(async () => true),
      listSkills: vi.fn(async () => []),
      workspaceTrust: vi.fn(async (path: string) => ({ trusted: true, path })),
      getMemorySensitiveTopics: vi.fn(async () => ({ enabled: false })),
      setMemorySensitiveTopics: vi.fn(async (enabled: boolean) => ({ enabled })),
      listRewind: vi.fn(async () => ({ turns: [], limits: {} as never, scopeNote: '' })),
      previewRewind: vi.fn(async () => ({
        restore: [], remove: [], conflicts: [], conflictReasons: {},
        skipped: [], failed: [], checkpointIds: [],
        counts: { restored: 0, skipped: 0, failed: 0 },
        warnings: [], scopeNote: '',
      })),
      applyRewind: vi.fn(async () => ({
        restore: [], remove: [], conflicts: [], conflictReasons: {},
        skipped: [], failed: [], checkpointIds: [],
        counts: { restored: 0, skipped: 0, failed: 0 },
        warnings: [], scopeNote: '',
        mode: 'both' as const, conversationTruncated: true,
      })),
    };
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => runtime,
      post: message => posted.push(message),
      approvalTimeoutMs: 20,
    });
    await handle({ type: 'local-chat', requestId: 'r1', prompt: 'hi', workspace: '/tmp' });
    expect(approved).toEqual({ approved: false });
    expect(posted).toContainEqual(expect.objectContaining({
      type: 'local-approval-request', approvalId: 'a1',
    }));
  });

  test('invalid workspace, permission mode and reasoning effort are rejected by the handler', async () => {
    const posted: any[] = [];
    const createRuntime = vi.fn(async () => { throw new Error('must not run'); });
    const handle = createDesktopLocalHostHandler({
      createRuntime: createRuntime as never,
      post: message => posted.push(message),
    });
    await handle({ type: 'local-chat', requestId: 'r1', prompt: 'hi', workspace: 'relative' });
    await handle({ type: 'local-chat', requestId: 'r2', prompt: 'hi', permissionMode: 'yolo' });
    await handle({ type: 'local-chat', requestId: 'r3', prompt: 'hi', reasoningEffort: 'medium' });
    expect(createRuntime).not.toHaveBeenCalled();
    expect(posted).toEqual([
      { type: 'local-chat-event', requestId: 'r1', event: { type: 'error', message: 'Invalid local chat request.' } },
      { type: 'local-chat-event', requestId: 'r2', event: { type: 'error', message: 'Invalid local chat request.' } },
      { type: 'local-chat-event', requestId: 'r3', event: { type: 'error', message: 'Invalid local chat request.' } },
    ]);
  });

  test('branch query round-trips through the host protocol', async () => {
    const posted: any[] = [];
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => { throw new Error('branch needs no runtime'); },
      post: message => posted.push(message),
      queryBranch: async workspacePath => ({
        status: 'branch', branch: 'feat/x', verified: true,
      }),
    });
    await handle({ type: 'local-branch', requestId: 'b1', workspacePath: '/tmp/repo' });
    await handle({ type: 'local-branch', requestId: 'b2', workspacePath: 'relative' });
    expect(posted).toEqual([
      {
        type: 'local-branch-result', requestId: 'b1',
        result: { status: 'branch', branch: 'feat/x', verified: true },
      },
      {
        type: 'local-branch-result', requestId: 'b2',
        error: 'Invalid local branch request.',
      },
    ]);
  });

  test('branch list, session lookup and commit-first removal round-trip', async () => {
    const posted: any[] = [];
    const removeWorktree = vi.fn(async () => ({
      name: 'session-x', branch: 'ocean/session-x', committed: true,
    }));
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => { throw new Error('worktree needs no runtime'); },
      post: message => posted.push(message),
      listBranches: async workspacePath => workspacePath === '/tmp/repo'
        ? { git: true, current: 'main', branches: ['main', 'feat/x'] }
        : { git: false, current: null, branches: [] },
      getSessionWorktree: async ({ sessionId }) => sessionId === 's1'
        ? { name: 'session-x', path: '/tmp/repo/.ocean/worktrees/session-x',
            branch: 'ocean/session-x', dirty: true, missing: false }
        : null,
      removeWorktree,
    });
    await handle({ type: 'local-branches', requestId: 'g1', workspacePath: '/tmp/repo' });
    await handle({ type: 'local-branches', requestId: 'g2', workspacePath: '/tmp/plain' });
    await handle({ type: 'local-session-worktree', requestId: 'w1', workspacePath: '/tmp/repo', sessionId: 's1' });
    await handle({ type: 'local-session-worktree', requestId: 'w2', workspacePath: '/tmp/repo', sessionId: 's2' });
    await handle({
      type: 'local-worktree-remove', requestId: 'r1',
      workspacePath: '/tmp/repo', name: 'session-x', commitFirst: true,
    });
    await handle({
      type: 'local-worktree-remove', requestId: 'r2',
      workspacePath: '/tmp/repo', name: 'session-x', commitFirst: 'yes',
    });
    expect(removeWorktree).toHaveBeenCalledTimes(1);
    expect(removeWorktree).toHaveBeenCalledWith({
      workspace: '/tmp/repo', name: 'session-x', commitFirst: true,
    });
    expect(posted).toEqual([
      { type: 'local-branches-result', requestId: 'g1',
        result: { git: true, current: 'main', branches: ['main', 'feat/x'] } },
      { type: 'local-branches-result', requestId: 'g2',
        result: { git: false, current: null, branches: [] } },
      {
        type: 'local-session-worktree-result', requestId: 'w1',
        result: { name: 'session-x', path: '/tmp/repo/.ocean/worktrees/session-x',
          branch: 'ocean/session-x', dirty: true, missing: false },
      },
      { type: 'local-session-worktree-result', requestId: 'w2', result: null },
      {
        type: 'local-worktree-remove-result', requestId: 'r1',
        result: { name: 'session-x', branch: 'ocean/session-x', committed: true },
      },
      {
        type: 'local-worktree-remove-result', requestId: 'r2',
        error: 'Invalid worktree request.',
      },
    ]);
  });

  test('branch switch message switches the folder immediately, dirty refuses', async () => {
    // Real path: a draft folder that is not any default workspace,
    // picked before any send. The checkout must already be on the
    // picked branch when the message returns; no chat runs.
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-switch-'));
    try {
      const { execFileSync } = await import('node:child_process');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: workspace, encoding: 'utf8' });
      git('init', '-q');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test');
      writeFileSync(join(workspace, 'file.txt'), 'base\n');
      git('add', '.');
      git('commit', '-qm', 'base');
      const initial = git('branch', '--show-current').trim();
      git('branch', 'feat/picked');
      const posted: any[] = [];
      const handle = createDesktopLocalHostHandler({
        createRuntime: async () => { throw new Error('switch needs no runtime'); },
        post: message => posted.push(message),
      });
      await handle({
        type: 'local-branch-switch', requestId: 's1',
        workspacePath: workspace, branch: 'feat/picked',
      });
      expect(git('branch', '--show-current').trim()).toBe('feat/picked');
      expect(posted.at(-1)).toEqual({
        type: 'local-branch-switch-result', requestId: 's1',
        result: { branch: 'feat/picked', switched: true },
      });
      // Dirty folder: refusal carries the reason, branch unchanged.
      writeFileSync(join(workspace, 'file.txt'), 'dirty\n');
      await handle({
        type: 'local-branch-switch', requestId: 's2',
        workspacePath: workspace, branch: initial,
      });
      expect(git('branch', '--show-current').trim()).toBe('feat/picked');
      expect(posted.at(-1).type).toBe('local-branch-switch-result');
      expect(posted.at(-1).error).toMatch(/uncommitted or untracked/);
      // Missing branch and malformed requests refuse explicitly.
      git('checkout', '--', 'file.txt');
      await handle({
        type: 'local-branch-switch', requestId: 's3',
        workspacePath: workspace, branch: 'feat/gone',
      });
      expect(posted.at(-1).error).toMatch(/does not exist/);
      await handle({
        type: 'local-branch-switch', requestId: 's4',
        workspacePath: workspace, branch: 42,
      });
      expect(posted.at(-1).error).toBe('Invalid worktree request.');
      expect(git('branch', '--show-current').trim()).toBe('feat/picked');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('history persists locally and is restored by a fresh runtime', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-desktop-history-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-desktop-ws-'));
    try {
      const store = () => new SessionStore(join(home, '.ocean', 'sessions'));
      const first = await createDesktopLocalRuntime({
        env: {}, router: fakeRouter(), classify: vi.fn(async () => 'allow'),
        runEphemeral: fakeEphemeral('first answer') as never,
        sessionStore: store(), workspace, now: () => OFF_PEAK,
      });
      await first.runChat(
        { prompt: 'first question', sessionId: 'panel-1', workspace },
        () => undefined,
      );
      const saved = await store().loadPersisted('panel-1', workspace);
      expect(saved.messages).toEqual([
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: 'first answer' },
      ]);

      const runEphemeral = fakeEphemeral('second answer');
      const second = await createDesktopLocalRuntime({
        env: {}, router: fakeRouter(), classify: vi.fn(async () => 'allow'),
        runEphemeral: runEphemeral as never,
        sessionStore: store(), workspace, now: () => OFF_PEAK,
      });
      await second.runChat(
        { prompt: 'second question', sessionId: 'panel-1', workspace },
        () => undefined,
      );
      const options = runEphemeral.mock.calls[0][0] as Record<string, never>;
      expect(options.history).toEqual([
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: 'first answer' },
      ]);
      expect((await store().loadPersisted('panel-1', workspace)).messages).toHaveLength(4);
      // Reopening restores the same turns for the main message flow.
      await expect(second.loadHistory('panel-1', workspace)).resolves.toEqual({
        turns: [
          { role: 'user', content: 'first question' },
          { role: 'assistant', content: 'first answer' },
          { role: 'user', content: 'second question' },
          { role: 'assistant', content: 'second answer' },
        ],
        workspacePath: workspace,
        exists: true,
      });
      // By id alone: a different guessed folder still restores.
      await expect(second.loadHistory('panel-1', home))
        .resolves.toMatchObject({ workspacePath: workspace, exists: true });
      await expect(second.loadHistory('missing', workspace)).resolves.toEqual({
        turns: [], workspacePath: null, exists: false,
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe('desktop local rewind (#5)', () => {
  test('turn checkpoints roll back files and truncate history at the fork', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rewind-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rewind-ws-'));
    // Write tools journal under homedir(); point it at the test home so
    // the rewind manifest and the checkpoints share one ~/.ocean.
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    try {
      writeFileSync(join(workspace, 'a.txt'), 'original');
      let writeCount = 0;
      const runEphemeral = vi.fn(async (options: any) => {
        writeCount++;
        const input = { path: 'a.txt', content: `edit ${writeCount}` };
        options.onToolCall('file_write', input, `call-${writeCount}`);
        const result = await options.tools.file_write.execute(
          input, { toolCallId: `call-${writeCount}` });
        options.onToolResult('file_write', result, `call-${writeCount}`);
        options.onText(`done ${writeCount}`);
        return { text: `done ${writeCount}`, snapshot: { state: 'completed' } };
      });
      const runtime = await createDesktopLocalRuntime({
        env: {},
        home,
        router: fakeRouter(),
        classify: vi.fn(async () => ({ verdict: 'allow', reason: 'ok' })) as never,
        runEphemeral: runEphemeral as never,
        now: () => OFF_PEAK,
        userId: 'tester',
        sessionStore: new SessionStore(join(home, '.ocean', 'sessions')),
      });
      const events: DesktopLocalChatEvent[] = [];
      const approve = vi.fn(async () => ({ approved: true }));
      await runtime.runChat(
        { prompt: 'first edit', workspace, sessionId: 's-rewind', approve },
        event => events.push(event),
      );
      await runtime.runChat(
        { prompt: 'second edit', workspace, sessionId: 's-rewind', approve },
        event => events.push(event),
      );
      expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('edit 2');
      // Diff-card revert target rides the tool result event.
      expect(events).toContainEqual(expect.objectContaining({
        type: 'tool', phase: 'result',
        checkpointId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      }));

      const list = await runtime.listRewind('s-rewind', workspace);
      expect(list.turns.map(turn => turn.turnIndex)).toEqual([0, 1]);
      expect(list.turns[1].files).toEqual(['a.txt']);

      const preview = await runtime.previewRewind(
        's-rewind', workspace, { turnIndex: 1 });
      expect(preview).toMatchObject({ restore: ['a.txt'], remove: [], conflicts: [] });

      const applied = await runtime.applyRewind(
        's-rewind', workspace, { turnIndex: 1 });
      expect(applied.retainedTurns).toBe(2);
      expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('edit 1');
      await expect(runtime.loadHistory('s-rewind', workspace)).resolves.toEqual({
        turns: [
          { role: 'user', content: 'first edit' },
          { role: 'assistant', content: 'done 1' },
        ],
        workspacePath: workspace,
        exists: true,
      });
      const after = await runtime.listRewind('s-rewind', workspace);
      expect(after.turns.map(turn => turn.turnIndex)).toEqual([0]);
      expect(after.fork).toMatchObject({ turnIndex: 1, retainedTurns: 2 });
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('rewind re-verification carries session additional roots; revocation fails closed', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rewind-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rewind-ws-'));
    const extra = mkdtempSync(join(tmpdir(), 'ocean-rewind-extra-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    try {
      writeFileSync(join(extra, 'ext.txt'), 'original');
      const runEphemeral = vi.fn(async (options: any) => {
        const input = { path: join(extra, 'ext.txt'), content: 'edited' };
        options.onToolCall('file_write', input, 'call-ext');
        const result = await options.tools.file_write.execute(
          input, { toolCallId: 'call-ext' });
        options.onToolResult('file_write', result, 'call-ext');
        options.onText('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await createDesktopLocalRuntime({
        env: {},
        home,
        router: fakeRouter(),
        classify: vi.fn(async () => ({ verdict: 'allow', reason: 'ok' })) as never,
        runEphemeral: runEphemeral as never,
        now: () => OFF_PEAK,
        userId: 'tester',
        sessionStore: new SessionStore(join(home, '.ocean', 'sessions')),
      });
      await runtime.runChat(
        {
          prompt: 'edit external', workspace, sessionId: 's-extra',
          additionalDirectories: [extra],
          approve: vi.fn(async () => ({ approved: true })),
        },
        () => {},
      );
      expect(readFileSync(join(extra, 'ext.txt'), 'utf8')).toBe('edited');
      // No roots passed: the last turn's registration re-verifies.
      const preview = await runtime.previewRewind(
        's-extra', workspace, { turnIndex: 0 });
      expect(preview.restore).toHaveLength(1);
      expect(preview.restore[0]).toContain('ext.txt');
      expect(preview.conflicts).toEqual([]);
      // The caller stating the root was removed revokes immediately.
      const revoked = await runtime.previewRewind(
        's-extra', workspace, { turnIndex: 0 }, []);
      expect(revoked.restore).toEqual([]);
      expect(revoked.conflicts.length + revoked.failed.length)
        .toBeGreaterThan(0);
      expect(readFileSync(join(extra, 'ext.txt'), 'utf8')).toBe('edited');
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
      rmSync(extra, { recursive: true, force: true });
    }
  });

  test('checkpoint capture failure emits a non-blocking rewind-warning', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rewind-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rewind-ws-'));
    // A regular file where the rewind manifest directory belongs
    // makes the checkpoint record write fail.
    mkdirSync(join(home, '.ocean'), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, '.ocean', 'rewind'), 'x');
    const fileHome = home;
    try {
      const runtime = await createDesktopLocalRuntime({
        env: {},
        home: fileHome,
        router: fakeRouter(),
        classify: vi.fn(async () => ({ verdict: 'allow', reason: 'ok' })) as never,
        runEphemeral: fakeEphemeral() as never,
        now: () => OFF_PEAK,
        userId: 'tester',
        sessionStore: new SessionStore(join(home, '.ocean', 'sessions')),
      });
      const events: DesktopLocalChatEvent[] = [];
      const result = await runtime.runChat(
        {
          prompt: 'edit something', workspace, sessionId: 's-warn',
          approve: vi.fn(async () => ({ approved: true })),
        },
        event => events.push(event),
      );
      expect(result.text).toBe('hello from local');
      expect(events).toContainEqual(expect.objectContaining({
        type: 'rewind-warning', turnIndex: 0, status: 'failed',
        message: expect.stringContaining('could not be written'),
      }));
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('host handler validates and dispatches rewind messages', async () => {
    const posted: any[] = [];
    const previewRewind = vi.fn(async () => ({
      restore: ['a.txt'], remove: [], conflicts: [], conflictReasons: {},
      skipped: [], failed: [], checkpointIds: [],
      counts: { restored: 1, skipped: 0, failed: 0 },
      warnings: [], scopeNote: '',
    }));
    const handle = createDesktopLocalHostHandler({
      createRuntime: async () => ({
        status: () => ({
          priceTier: 'offPeak' as const,
          classifier: { wired: true as const, triggered: false },
          tools: [],
          sandbox: { enabled: false, platform: 'linux' as const, available: false },
        }),
        runChat: vi.fn() as never,
        classify: vi.fn(async () => 'allow') as never,
        loadHistory: vi.fn(async () => ({
        turns: [], workspacePath: null, exists: false,
      })),
      listLocalSessions: vi.fn(async () => ({
        sessions: [], unreadableCount: 0, sideUnreadableCount: 0, unreadableFiles: [],
      })),
      searchLocalSessions: vi.fn(async () => ({
        hits: [], unreadableCount: 0, sideUnreadableCount: 0, unreadableFiles: [], truncated: false,
      })),
      setLocalSessionArchived: vi.fn(async () => true),
      deleteLocalSession: vi.fn(async () => true),
      clearLocalSession: vi.fn(async () => true),
      renameLocalSession: vi.fn(async () => true),
      setLocalSessionPinned: vi.fn(async () => true),
      exportLocalSession: vi.fn(async () => ({
        filename: 'session.md', markdown: '# Session',
      })),
      retryHistorySave: vi.fn(async () => true),
        listSideChats: vi.fn(async () => []),
        deleteSideChat: vi.fn(async () => true),
        clearSideChat: vi.fn(async () => true),
        updateSideChatDirectories: vi.fn(async () => true),
      listSkills: vi.fn(async () => []),
        workspaceTrust: vi.fn(async (path: string) => ({ trusted: true, path })),
      getMemorySensitiveTopics: vi.fn(async () => ({ enabled: false })),
      setMemorySensitiveTopics: vi.fn(async (enabled: boolean) => ({ enabled })),
      listRewind: vi.fn(async () => ({ turns: [], limits: {} as never, scopeNote: '' })),
        previewRewind,
        applyRewind: vi.fn(async () => ({
          restore: [], remove: [], conflicts: [], conflictReasons: {},
          skipped: [], failed: [], checkpointIds: [],
          counts: { restored: 0, skipped: 0, failed: 0 },
          warnings: [], scopeNote: '',
          mode: 'both' as const, conversationTruncated: true,
        })),
      }),
      post: message => posted.push(message),
    });
    await handle({
      type: 'local-rewind-preview', requestId: 'w1',
      sessionId: 's1', workspace: '/tmp', turnIndex: 0,
    });
    expect(previewRewind).toHaveBeenCalledWith('s1', '/tmp', { turnIndex: 0 }, undefined);
    expect(posted.at(-1)).toMatchObject({
      type: 'local-rewind-result', requestId: 'w1',
      result: { restore: ['a.txt'] },
    });
    // Both targets at once, and a relative workspace, are refused.
    await handle({
      type: 'local-rewind-apply', requestId: 'w2', sessionId: 's1',
      workspace: '/tmp', turnIndex: 0,
      checkpointId: '123e4567-e89b-12d3-a456-426614174000',
    });
    expect(posted.at(-1)).toMatchObject({
      type: 'local-rewind-result', requestId: 'w2',
      error: 'Invalid rewind request.',
    });
    await handle({
      type: 'local-rewind-list', requestId: 'w3',
      sessionId: 's1', workspace: 'relative/path',
    });
    expect(posted.at(-1)).toMatchObject({ error: 'Invalid rewind request.' });
  });
});

describe('desktop local side chats (docs/specs/workspace-panels.md)', () => {
  test('a side chat turn persists under its main session and restores', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-side-chat-runtime-'));
    try {
      const store = new SessionStore(join(home, 'sessions'));
      const runtime = await createDesktopLocalRuntime({
        env: {},
        home,
        router: fakeRouter(),
        classify: vi.fn(async () => 'allow'),
        runEphemeral: fakeEphemeral('side answer') as never,
        now: () => OFF_PEAK,
        workspace: home,
        sessionStore: store,
      });
      const events: DesktopLocalChatEvent[] = [];
      await runtime.runChat(
        {
          prompt: 'side question',
          sessionId: 'side-1',
          parentSessionId: 'main-1',
          workspace: home,
          permissionMode: 'manual',
        },
        event => events.push(event),
      );
      const started = events.find(event => event.type === 'started');
      expect(started && 'tools' in started ? started.tools : [])
        .not.toContain('project_memory');

      const listed = await runtime.listSideChats('main-1');
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        id: 'side-1',
        title: 'side question',
        messages: [
          { role: 'user', content: 'side question' },
          { role: 'assistant', content: 'side answer' },
        ],
      });
      expect(await runtime.listSideChats('other-main')).toEqual([]);

      // A side chat turn without its own session id is refused, so
      // no orphan session can be created by accident.
      await expect(runtime.runChat(
        { prompt: 'q', parentSessionId: 'main-1', workspace: home },
        () => undefined,
      )).rejects.toThrow('own session id');

      expect(await runtime.clearSideChat('side-1', 'main-1')).toBe(true);
      expect((await runtime.listSideChats('main-1'))[0].messages)
        .toEqual([]);
      expect(await runtime.deleteSideChat('side-1', 'main-1')).toBe(true);
      expect(await runtime.listSideChats('main-1')).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('desktop session reliability (docs/specs/session-reliability.md)', () => {
  const makeRuntime = async (
    home: string, workspace: string, store?: SessionStore,
  ) => createDesktopLocalRuntime({
      env: {}, router: fakeRouter(), classify: vi.fn(async () => 'allow'),
      runEphemeral: fakeEphemeral('answer') as never,
      sessionStore: store
        ?? new SessionStore(join(home, '.ocean', 'sessions')),
      workspace, now: () => OFF_PEAK,
    });

  test('corrupt history is explicit unreadable and refuses the turn', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    try {
      const dir = join(home, '.ocean', 'sessions');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'broken-1.json'), '{not json');
      const runtime = await makeRuntime(home, workspace);
      // Corrupt file: explicit unreadable form with local
      // evidence, never an empty history (docs/specs/session-reliability.md).
      await expect(runtime.loadHistory('broken-1', workspace))
        .resolves.toMatchObject({ turns: [], exists: true, unreadable: true });
      await expect(runtime.runChat(
        { prompt: 'q', sessionId: 'broken-1', workspace },
        () => undefined,
      )).rejects.toThrow('could not be read');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('rich transcript displays whole and continues in the same record', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    try {
      const store = new SessionStore(join(home, '.ocean', 'sessions'));
      const draft = store.createDraft(workspace, 'Rich', 'rich-1');
      const seeded = [
        { role: 'user', content: 'read it' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'reading' },
            {
              type: 'tool-call', toolCallId: 'c1',
              toolName: 'file_read', input: { path: 'a.txt' },
            },
          ],
        },
        {
          role: 'tool',
          content: [{
            type: 'tool-result', toolCallId: 'c1', toolName: 'file_read',
            output: { type: 'json', value: { content: 'hello' } },
          }],
        },
        { role: 'assistant', content: 'it says hello' },
      ];
      await store.save(draft.id, workspace, seeded as never,
        { title: 'Rich' });
      const seen: { history?: unknown[] } = {};
      const runEphemeral = vi.fn(async (options: {
        history?: unknown[];
        prompt: unknown;
        onTranscript?: (messages: never[]) => void;
        onText?: (delta: string) => void;
      }) => {
        seen.history = options.history;
        options.onTranscript?.([
          ...(options.history ?? []),
          { role: 'user', content: options.prompt },
          {
            role: 'assistant',
            content: [{
              type: 'tool-call', toolCallId: 'c2',
              toolName: 'bash', input: { command: 'ls', description: '列目录' },
            }],
          },
          {
            role: 'tool',
            content: [{
              type: 'tool-result', toolCallId: 'c2', toolName: 'bash',
              output: { type: 'json', value: { success: true } },
            }],
          },
          { role: 'assistant', content: 'done' },
        ] as never[]);
        options.onText?.('done');
        return { text: 'done', snapshot: { state: 'completed' } };
      });
      const runtime = await createDesktopLocalRuntime({
        env: {}, router: fakeRouter(),
        classify: vi.fn(async () => 'allow'),
        runEphemeral: runEphemeral as never,
        sessionStore: store, workspace, now: () => OFF_PEAK,
      });
      // Display: text and tool activity grouped in record order,
      // no banner form (docs/specs/session-reliability.md §5).
      const loaded = await runtime.loadHistory('rich-1', workspace);
      expect(loaded).toMatchObject({ workspacePath: workspace, exists: true });
      expect(loaded.turns).toEqual([
        { role: 'user', content: 'read it' },
        {
          role: 'assistant',
          content: 'reading\n\nit says hello',
          parts: [
            { type: 'text', text: 'reading' },
            {
              type: 'tool', toolCallId: 'c1', name: 'file_read',
              ok: true, input: { path: 'a.txt' },
            },
            { type: 'text', text: 'it says hello' },
          ],
        },
      ]);
      // Continue: full record is the model context, and the whole
      // transcript lands back in the same file for the CLI.
      const result = await runtime.runChat(
        { prompt: 'continue', sessionId: 'rich-1', workspace },
        () => undefined,
      );
      expect(result.text).toBe('done');
      expect(seen.history).toEqual(seeded);
      const stored = await store.loadById('rich-1');
      expect(stored.messages).toHaveLength(8);
      expect(stored.messages.slice(0, 4)).toEqual(seeded);
      expect(stored.messages[4]).toEqual(
        { role: 'user', content: 'continue' });
      const reopened = await runtime.loadHistory('rich-1', workspace);
      expect(reopened.turns).toHaveLength(4);
      expect(reopened.turns[3].parts).toContainEqual(
        expect.objectContaining({ type: 'tool', name: 'bash', ok: true }));
      // Export carries tool rows from the same record.
      const exported = await runtime.exportLocalSession('rich-1');
      expect(exported.markdown).toContain('[Tool call: file_read]');
      expect(exported.markdown).toContain('[Tool call: bash]');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('stored tool output projects into the reopened activity row', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    try {
      const store = new SessionStore(join(home, '.ocean', 'sessions'));
      const draft = store.createDraft(workspace, 'Out', 'out-1');
      await store.save(draft.id, workspace, [
        { role: 'user', content: 'run it' },
        {
          role: 'assistant',
          content: [{
            type: 'tool-call', toolCallId: 'c1',
            toolName: 'bash', input: { command: 'echo hi' },
          }],
        },
        {
          role: 'tool',
          content: [{
            type: 'tool-result', toolCallId: 'c1', toolName: 'bash',
            output: {
              type: 'json',
              value: {
                data: { stdout: 'hi\n', stderr: 'w', exitCode: 0, truncated: true },
                ui: { props: { command: 'echo hi', output: 'hi\n', status: 'warning' } },
              },
            },
          }],
        },
        { role: 'assistant', content: 'done' },
      ] as never, { title: 'Out' });
      const runtime = await makeRuntime(home, workspace, store);
      const loaded = await runtime.loadHistory('out-1', workspace);
      // Same bounded output block the live run emits, rebuilt from the record.
      expect(loaded.turns[1].parts).toContainEqual({
        type: 'tool', toolCallId: 'c1', name: 'bash', ok: true,
        input: { command: 'echo hi' }, output: 'hi',
        status: 'warning', truncated: true,
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('rich save failure keeps the full transcript pending', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    try {
      const store = new SessionStore(join(home, '.ocean', 'sessions'));
      const draft = store.createDraft(workspace, 'Rich', 'rich-2');
      await store.save(draft.id, workspace, [
        { role: 'user', content: 'read it' },
        {
          role: 'assistant',
          content: [{
            type: 'tool-call', toolCallId: 'c1',
            toolName: 'file_read', input: { path: 'a.txt' },
          }],
        },
        {
          role: 'tool',
          content: [{
            type: 'tool-result', toolCallId: 'c1', toolName: 'file_read',
            output: { type: 'json', value: { content: 'hello' } },
          }],
        },
        { role: 'assistant', content: 'hello' },
      ] as never, { title: 'Rich' });
      const runtime = await makeRuntime(home, workspace, store);
      const realSave = store.save.bind(store);
      store.save = async () => { throw new Error('disk full (test)'); };
      await runtime.runChat(
        { prompt: 'continue', sessionId: 'rich-2', workspace },
        () => undefined,
      );
      const pending = await runtime.loadHistory('rich-2', workspace);
      expect(pending.saveError).toContain('disk full');
      expect(pending.turns).toHaveLength(4);
      expect(pending.turns[1].parts).toContainEqual(
        expect.objectContaining({ type: 'tool', name: 'file_read' }));
      store.save = realSave;
      await expect(runtime.retryHistorySave('rich-2')).resolves.toBe(true);
      const stored = await store.loadById('rich-2');
      // Retry stored the whole record, not a plain downgrade.
      expect(stored.messages).toHaveLength(6);
      expect(JSON.stringify(stored.messages)).toContain('tool-call');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('save failure keeps pending turns, supersedes, and retries', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    const dir = join(home, '.ocean', 'sessions');
    try {
      const store = new SessionStore(dir);
      const runtime = await makeRuntime(home, workspace, store);
      await runtime.runChat(
        { prompt: 'one', sessionId: 's-save', workspace },
        () => undefined,
      );
      const realSave = store.save.bind(store);
      store.save = async () => {
        throw new Error('disk full (test)');
      };
      const events: DesktopLocalChatEvent[] = [];
      const result = await runtime.runChat(
        { prompt: 'two', sessionId: 's-save', workspace },
        (event) => events.push(event),
      );
      expect(result.text).toBe('answer');
      expect(events).toContainEqual(expect.objectContaining({
        type: 'history-save-error', sessionId: 's-save',
      }));
      // Pending turns win over the stale file.
      expect((await runtime.loadHistory('s-save', workspace)).turns)
        .toHaveLength(4);
      await runtime.runChat(
        { prompt: 'three', sessionId: 's-save', workspace },
        () => undefined,
      );
      expect((await runtime.loadHistory('s-save', workspace)).turns)
        .toHaveLength(6);
      store.save = realSave;
      await expect(runtime.retryHistorySave('s-save')).resolves.toBe(true);
      const fresh = await makeRuntime(home, workspace);
      expect((await fresh.loadHistory('s-save', workspace)).turns)
        .toHaveLength(6);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('local list, search, archive, export and delete share one surface', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    try {
      const runtime = await makeRuntime(home, workspace);
      await runtime.runChat(
        { prompt: 'find the needle', sessionId: 's-list', workspace },
        () => undefined,
      );
      const scan = await runtime.listLocalSessions();
      expect(scan.sessions.map((row) => row.id)).toContain('s-list');
      expect(scan.sessions[0].workspacePath).toBe(workspace);
      const hits = await runtime.searchLocalSessions('needle');
      expect(hits.hits.map((hit) => hit.id)).toEqual(['s-list']);
      const exported = await runtime.exportLocalSession('s-list');
      expect(exported.markdown).toContain('find the needle');
      expect(await runtime.setLocalSessionArchived('s-list', true)).toBe(true);
      expect((await runtime.listLocalSessions()).sessions[0].archivedAt)
        .toBeTruthy();
      // /clear empties the conversation, keeps the session row.
      expect(await runtime.clearLocalSession('s-list')).toBe(true);
      expect((await runtime.loadHistory('s-list', workspace)).turns)
        .toEqual([]);
      expect((await runtime.listLocalSessions()).sessions
        .map((row) => row.id)).toContain('s-list');
      expect(await runtime.deleteLocalSession('s-list')).toBe(true);
      expect((await runtime.listLocalSessions()).sessions).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('pending save survives restart; pending-only archive and export work', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    const dir = join(home, '.ocean', 'sessions');
    try {
      const store = new SessionStore(dir);
      const realSave = store.save.bind(store);
      store.save = async () => {
        throw new Error('disk full (test)');
      };
      const runtime = await makeRuntime(home, workspace, store);
      await runtime.runChat(
        { prompt: 'unsaved needle', sessionId: 's-pend', workspace },
        () => undefined,
      );
      // Pending-only: listed, archivable, exportable (docs/specs/session-reliability.md).
      const scan = await runtime.listLocalSessions();
      expect(scan.sessions.map((row) => row.id)).toContain('s-pend');
      expect(await runtime.setLocalSessionArchived('s-pend', true))
        .toBe(true);
      const exported = await runtime.exportLocalSession('s-pend');
      expect(exported.markdown).toContain('unsaved needle');

      // Restart: pending turns + save error re-surface, archive
      // state rides the pending record.
      const restarted = await makeRuntime(home, workspace);
      const history = await restarted.loadHistory('s-pend', workspace);
      expect(history.turns).toHaveLength(2);
      expect(history.exists).toBe(true);
      expect(history.saveError).toContain('disk full');
      const restartedScan = await restarted.listLocalSessions();
      expect(restartedScan.sessions[0].archivedAt).toBeTruthy();

      // Retry lands the file and the archive metadata with it.
      store.save = realSave;
      const retryRuntime = await makeRuntime(home, workspace, store);
      await expect(retryRuntime.retryHistorySave('s-pend'))
        .resolves.toBe(true);
      const landed = await store.loadById('s-pend');
      expect(landed.messages).toHaveLength(2);
      expect(landed.archivedAt).toBeTruthy();
      expect(await store.readPendingHistory('s-pend')).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('unbound session adopts the later bound folder; delete cascades side chats', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    try {
      const runtime = await makeRuntime(home, workspace);
      await runtime.runChat(
        { prompt: 'no folder yet', sessionId: 's-late' },
        () => undefined,
      );
      let scan = await runtime.listLocalSessions();
      expect(scan.sessions.find((row) => row.id === 's-late')
        ?.workspacePath).toBeNull();
      await runtime.runChat(
        { prompt: 'now bound', sessionId: 's-late', workspace },
        () => undefined,
      );
      scan = await runtime.listLocalSessions();
      expect(scan.sessions.find((row) => row.id === 's-late')
        ?.workspacePath).toBe(workspace);
      const history = await runtime.loadHistory('s-late', workspace);
      expect(history.workspacePath).toBe(workspace);
      expect(history.turns).toHaveLength(4);

      await runtime.runChat(
        {
          prompt: 'side question', sessionId: 'side-late',
          parentSessionId: 's-late', workspace,
        },
        () => undefined,
      );
      expect(await runtime.listSideChats('s-late')).toHaveLength(1);
      expect(await runtime.deleteLocalSession('s-late')).toBe(true);
      expect(await runtime.listSideChats('s-late')).toEqual([]);
      expect((await runtime.listLocalSessions()).sessions).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test('concurrent saves serialize; the newer sequence wins', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ocean-rel-home-'));
    const workspace = mkdtempSync(join(tmpdir(), 'ocean-rel-ws-'));
    const dir = join(home, '.ocean', 'sessions');
    try {
      const store = new SessionStore(dir);
      const runtime = await makeRuntime(home, workspace, store);
      await runtime.runChat(
        { prompt: 'one', sessionId: 's-race', workspace },
        () => undefined,
      );
      const realSave = store.save.bind(store);
      store.save = async () => {
        throw new Error('disk full (test)');
      };
      await runtime.runChat(
        { prompt: 'two', sessionId: 's-race', workspace },
        () => undefined,
      );
      // Retry of the pending sequence races the next turn's save:
      // serialization keeps the older sequence from landing last.
      let saveCalls = 0;
      store.save = async (...args: Parameters<SessionStore['save']>) => {
        saveCalls += 1;
        if (saveCalls === 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return realSave(...args);
      };
      await Promise.all([
        runtime.retryHistorySave('s-race'),
        runtime.runChat(
          { prompt: 'three', sessionId: 's-race', workspace },
          () => undefined,
        ),
      ]);
      const history = await runtime.loadHistory('s-race', workspace);
      expect(history.turns.map((turn) => turn.content))
        .toEqual(['one', 'answer', 'two', 'answer', 'three', 'answer']);
      expect(history.saveError).toBeUndefined();
      expect(await store.readPendingHistory('s-race')).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
