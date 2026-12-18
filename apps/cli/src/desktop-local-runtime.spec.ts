import { describe, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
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
    expect(router.getModel).toHaveBeenCalledWith();
    // Wired for the next batch, never invoked without tools to authorize.
    expect(classify).not.toHaveBeenCalled();
    expect(runtime.classify).toBe(classify);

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
    expect(runtime.status()).toEqual({
      model: { id: 'chosen-model', provider: 'deepseek' },
      priceTier: 'offPeak',
      classifier: { wired: true, triggered: false },
    });
    expect(router.resolveModel).toHaveBeenCalledWith('chosen-model');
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
      expect(runtime.status()).toEqual({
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
});
