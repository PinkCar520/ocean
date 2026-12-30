import { describe, expect, it, vi, beforeEach } from 'vitest';

const { createOpenAIMock, createDeepSeekMock, createAnthropicMock, createGoogleMock, wrapLanguageModelMock } = vi.hoisted(() => ({
  createOpenAIMock: vi.fn(),
  createDeepSeekMock: vi.fn(),
  createAnthropicMock: vi.fn(),
  createGoogleMock: vi.fn(),
  wrapLanguageModelMock: vi.fn(({ model }: any) => model),
}));

vi.mock('@ai-sdk/openai', () => ({ createOpenAI: createOpenAIMock }));
vi.mock('@ai-sdk/deepseek', () => ({ createDeepSeek: createDeepSeekMock }));
vi.mock('@ai-sdk/anthropic', () => ({ createAnthropic: createAnthropicMock }));
vi.mock('@ai-sdk/google', () => ({ createGoogleGenerativeAI: createGoogleMock }));
vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  wrapLanguageModel: wrapLanguageModelMock,
}));

import { chatImageMiddleware } from '@ocean/core';
import { createModelRouter } from './model-router.js';

describe('DeepSeek reasoning effort configuration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 })) as any;
  });

  function captureFetch(modelId: string, config: Parameters<typeof createModelRouter>[0]) {
    const chatMock = vi.fn();
    createDeepSeekMock.mockReturnValue(chatMock);
    createModelRouter(config).getModel(modelId);
    expect(wrapLanguageModelMock).toHaveBeenCalledWith(expect.objectContaining({ middleware: chatImageMiddleware }));
    expect(createOpenAIMock).not.toHaveBeenCalled();
    expect(chatMock).toHaveBeenCalledWith(modelId);
    return createDeepSeekMock.mock.calls[0][0].fetch;
  }

  it('defaults reasoning_effort to medium and enables thinking', async () => {
    const fetch = captureFetch('deepseek-chat', {
      deepseekApiKey: 'k', deepseekBaseUrl: 'https://api.deepseek.com', deepseekModel: 'deepseek-chat',
    });
    const init: any = { method: 'POST', body: JSON.stringify({ model: 'deepseek-chat' }) };
    await fetch('https://api.deepseek.com/v1/chat/completions', init);
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.reasoning_effort).toBe('medium');
  });

  it('respects deepseekReasoningEffort high', async () => {
    const fetch = captureFetch('deepseek-chat', {
      deepseekApiKey: 'k', deepseekBaseUrl: 'https://api.deepseek.com', deepseekModel: 'deepseek-chat',
      deepseekReasoningEffort: 'high',
    });
    const init: any = { method: 'POST', body: JSON.stringify({ model: 'deepseek-chat' }) };
    await fetch('https://api.deepseek.com/v1/chat/completions', init);
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body.reasoning_effort).toBe('high');
  });

  it('per-turn effort pick overrides the configured default for that model only', async () => {
    const chatMock = vi.fn();
    createDeepSeekMock.mockReturnValue(chatMock);
    const router = createModelRouter({
      deepseekApiKey: 'k', deepseekBaseUrl: 'https://api.deepseek.com', deepseekModel: 'deepseek-chat',
      deepseekReasoningEffort: 'low',
    });
    router.getModel('deepseek-chat', 'agent', 'max');
    const fetch = createDeepSeekMock.mock.calls[0][0].fetch;
    const init: any = { method: 'POST', body: JSON.stringify({ model: 'deepseek-chat' }) };
    await fetch('https://api.deepseek.com/v1/chat/completions', init);
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body.reasoning_effort).toBe('max');
    // The override is per model instance: a plain getModel still
    // follows the configured default, nothing was persisted.
    router.getModel('deepseek-chat');
    const plainFetch = createDeepSeekMock.mock.calls[1][0].fetch;
    await plainFetch('https://api.deepseek.com/v1/chat/completions', init);
    const plainBody = JSON.parse((globalThis.fetch as any).mock.calls[1][1].body);
    expect(plainBody.reasoning_effort).toBe('low');
  });

  it('disables thinking when deepseekThinking is false', async () => {
    const fetch = captureFetch('deepseek-chat', {
      deepseekApiKey: 'k', deepseekBaseUrl: 'https://api.deepseek.com', deepseekModel: 'deepseek-chat',
      deepseekThinking: false,
    });
    const init: any = { method: 'POST', body: JSON.stringify({ model: 'deepseek-chat' }) };
    await fetch('https://api.deepseek.com/v1/chat/completions', init);
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.reasoning_effort).toBeUndefined();
  });

  it('low reasoning effort leaves room for tool-call arguments', async () => {
    const fetch = captureFetch('deepseek-chat', {
      deepseekApiKey: 'k', deepseekBaseUrl: 'https://api.deepseek.com', deepseekModel: 'deepseek-chat',
      deepseekReasoningEffort: 'low',
    });
    const init: any = { method: 'POST', body: JSON.stringify({ model: 'deepseek-chat' }) };
    await fetch('https://api.deepseek.com/v1/chat/completions', init);
    const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
    expect(body.reasoning_effort).toBe('low');
  });
});

 describe('shared configured model selection', () => {
  it('selects the first model of the default provider and exact secondary model', () => {
    const router = createModelRouter({ defaultAiProvider: 'openai', openaiModel: ' primary, secondary, primary ', deepseekModel: 'deepseek-chat' });
    expect(router.resolveModel()).toMatchObject({ id: 'primary', provider: 'openai' });
    expect(router.resolveModel('secondary')).toMatchObject({ id: 'secondary', provider: 'openai' });
    expect(router.listModels().map(model => model.id)).toEqual(['deepseek-chat', 'primary', 'secondary']);
  });
  it('preserves explicit CLI custom IDs and empty-default fallback without leaking credentials', () => {
    const router = createModelRouter({ defaultAiProvider: 'local', localApiKey: 'fixture', openaiModel: 'configured' });
    expect(router.resolveModel()).toMatchObject({ id: 'configured', provider: 'openai' });
    expect(router.resolveModel('custom-local')).toMatchObject({ id: 'custom-local', provider: 'local' });
    expect(router.listModels()).toEqual([{ id: 'configured', provider: 'openai' }]);
  });
});


it('uses non-thinking summaries and a bounded budget for native DeepSeek Flash only', async () => {
  vi.resetAllMocks();
  createDeepSeekMock.mockReturnValue(vi.fn(() => ({})));
  globalThis.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 })) as any;
  const router = createModelRouter({ deepseekModel: 'deepseek-flash', deepseekApiKey: 'fixture' });
  router.getModel();
  expect(router.getCompactionOptions()).toMatchObject({ contextWindow: 1000000, budget: 967000, outputReserve: 20000, toolReserve: 0 });
  const agentFetch = createDeepSeekMock.mock.calls[0][0].fetch;
  const summaryFetch = createDeepSeekMock.mock.calls[1][0].fetch;
  const init = { method: 'POST', body: JSON.stringify({ model: 'deepseek-flash' }) };
  await agentFetch('https://api.deepseek.com/v1/chat/completions', init);
  await summaryFetch('https://api.deepseek.com/v1/chat/completions', init);
  const bodies = (globalThis.fetch as any).mock.calls.map((call: any[]) => JSON.parse(call[1].body));
  expect(bodies[0].thinking.type).toBe('enabled');
  expect(bodies[1].thinking.type).toBe('disabled');
  expect(bodies[1].reasoning_effort).toBeUndefined();
  const custom = createModelRouter({ deepseekModel: 'deepseek-flash', deepseekBaseUrl: 'https://fixture.invalid/v1' });
  expect(custom.getCompactionOptions().budget).toBe(167000);
});

it('resolves exact configured model capabilities without GLM or provider-specific budget branches', () => {
  const previous = process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
  const previousWindow = process.env.OCEAN_AUTO_COMPACT_WINDOW;
  try {
    delete process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
    delete process.env.OCEAN_AUTO_COMPACT_WINDOW;
    const router = createModelRouter({ defaultAiProvider: 'openai', openaiModel: 'glm-5.4,other',
      openaiBaseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', localModel: 'custom-local' });
    expect(router.getCompactionOptions('glm-5.4').contextWindow).toBe(200000);
    process.env.OCEAN_MODEL_CONTEXT_WINDOWS = '{"openai/glm-5.4":{"contextWindow":200000,"maxOutputTokens":8192},"local/custom-local":80000}';
    expect(router.getCompactionOptions('glm-5.4')).toMatchObject({ contextWindow: 200000, budget: 178808, outputReserve: 8192, toolReserve: 0 });
    expect(router.getCompactionOptions('other').contextWindow).toBe(200000);
    router.selectModel('custom-local');
    expect(router.getCompactionOptions()).toMatchObject({ contextWindow: 80000, budget: 47000 });
    process.env.OCEAN_AUTO_COMPACT_WINDOW = '65000';
    expect(router.getCompactionOptions('glm-5.4')).toMatchObject({ contextWindow: 65000, budget: 43808 });
    process.env.OCEAN_MODEL_CONTEXT_WINDOWS = '{"openai/glm-5.4": 1000}';
    expect(() => router.getCompactionOptions('glm-5.4')).toThrow('Invalid configured model context window');
  } finally {
    if (previous === undefined) delete process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
    else process.env.OCEAN_MODEL_CONTEXT_WINDOWS = previous;
    if (previousWindow === undefined) delete process.env.OCEAN_AUTO_COMPACT_WINDOW;
    else process.env.OCEAN_AUTO_COMPACT_WINDOW = previousWindow;
  }
});

it('discovers and caches native model capabilities without model-name assumptions', async () => {
  const originalFetch = globalThis.fetch;
  const previous = process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
  const previousWindow = process.env.OCEAN_AUTO_COMPACT_WINDOW;
  const previousAnthropicBase = process.env.ANTHROPIC_BASE_URL;
  const previousGeminiBase = process.env.GOOGLE_GENERATIVE_AI_BASE_URL;
  try {
    delete process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
    delete process.env.OCEAN_AUTO_COMPACT_WINDOW;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.GOOGLE_GENERATIVE_AI_BASE_URL;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ max_input_tokens: 200000, max_tokens: 8192 })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ inputTokenLimit: 128000, outputTokenLimit: 8192 })));
    globalThis.fetch = fetchMock;
    const router = createModelRouter({ defaultAiProvider: 'anthropic', anthropicModel: 'claude-fixture', anthropicApiKey: 'fixture',
      geminiModel: 'gemini-fixture', geminiApiKey: 'fixture', localModel: 'proxy', localBaseUrl: 'https://proxy.invalid/v1' });
    await Promise.all([router.refreshModelCapabilities(), router.refreshModelCapabilities()]);
    expect(router.getCompactionOptions()).toMatchObject({ contextWindow: 200000, budget: 178808, outputReserve: 8192 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/models/claude-fixture');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
    router.selectModel('gemini-fixture');
    await router.refreshModelCapabilities();
    expect(router.getCompactionOptions()).toMatchObject({ contextWindow: 128000, budget: 106808 });
    router.selectModel('proxy');
    await router.refreshModelCapabilities();
    expect(router.getCompactionOptions().contextWindow).toBe(200000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    process.env.OCEAN_MODEL_CONTEXT_WINDOWS = '{"anthropic/claude-fixture":64000}';
    expect(router.getCompactionOptions('claude-fixture').contextWindow).toBe(64000);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({ OCEAN_MODEL_CONTEXT_WINDOWS: previous, OCEAN_AUTO_COMPACT_WINDOW: previousWindow,
      ANTHROPIC_BASE_URL: previousAnthropicBase, GOOGLE_GENERATIVE_AI_BASE_URL: previousGeminiBase })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

it('uses the documented Kimi K3.1 Pro window only for verified Model Studio endpoints', () => {
  const old = process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
  const oldWindow = process.env.OCEAN_AUTO_COMPACT_WINDOW;
  try {
    delete process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
    delete process.env.OCEAN_AUTO_COMPACT_WINDOW;
    const create = (baseURL?: string) => createModelRouter({
      defaultAiProvider: 'dashscope', dashscopeModel: 'kimi-k3.1-pro,other', dashscopeBaseUrl: baseURL,
    });
    expect(create().getCompactionOptions()).toMatchObject({
      contextWindow: 1048576, budget: 1015576, outputReserve: 20000, toolReserve: 0,
    });
    expect(create('https://workspace-id.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')
      .getCompactionOptions().contextWindow).toBe(1048576);
    expect(create('https://fixture.invalid/compatible-mode/v1').getCompactionOptions().contextWindow).toBe(200000);
    expect(create().getCompactionOptions('other').contextWindow).toBe(200000);
    process.env.OCEAN_MODEL_CONTEXT_WINDOWS = '{"dashscope/kimi-k3.1-pro":128000}';
    expect(create().getCompactionOptions().contextWindow).toBe(128000);
  } finally {
    if (old === undefined) delete process.env.OCEAN_MODEL_CONTEXT_WINDOWS; else process.env.OCEAN_MODEL_CONTEXT_WINDOWS = old;
    if (oldWindow === undefined) delete process.env.OCEAN_AUTO_COMPACT_WINDOW; else process.env.OCEAN_AUTO_COMPACT_WINDOW = oldWindow;
  }
});

it('rejects a missing DeepSeek key before sending an invalid authorization header', async () => {
  createDeepSeekMock.mockReturnValue(vi.fn(() => ({})));
  const router = createModelRouter({ deepseekModel: 'deepseek-flash' });
  router.getModel();
  const fetch = createDeepSeekMock.mock.calls.at(-1)![0].fetch;
  await expect(fetch('https://fixture.invalid', { method: 'POST' }))
    .rejects.toThrow('DeepSeek API key is missing');
});
