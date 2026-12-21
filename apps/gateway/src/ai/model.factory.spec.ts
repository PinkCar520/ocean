jest.mock('ai', () => ({ wrapLanguageModel: jest.fn((options: any) => options) }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn(() => ({ chat: jest.fn(() => 'chat-model') })) }));
jest.mock('@ai-sdk/deepseek', () => ({
  createDeepSeek: jest.fn(() => jest.fn(() => 'deepseek-model')),
}));

import { chatImageMiddleware } from '@ocean/core';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createChatModel, createChatProviderOptions, resolveChatModelSelection } from './model.factory';

it('uses the official DeepSeek provider with configured endpoint and model options', () => {
  const values: Record<string, string> = {
    DEFAULT_AI_PROVIDER: 'deepseek',
    DEEPSEEK_API_KEY: 'test-key',
    DEEPSEEK_BASE_URL: 'https://deepseek.example/v1',
    DEEPSEEK_MODEL: 'deepseek-flash',
  };
  const config = { get: (key: string) => values[key] };

  const model = createChatModel(config as never);

  expect(createDeepSeek).toHaveBeenCalledWith({
    apiKey: 'test-key',
    baseURL: 'https://deepseek.example/v1',
  });
  expect(
    (createDeepSeek as jest.Mock).mock.results[0].value,
  ).toHaveBeenCalledWith('deepseek-flash');
  expect(model.model).toBe('deepseek-model');
  expect(createChatProviderOptions(config as never)).toEqual({
    deepseek: {
      thinking: { type: 'enabled' },
      reasoningEffort: 'high',
    },
  });
  expect(createChatProviderOptions(config as never, 'deepseek-flash', 'max'))
    .toMatchObject({ deepseek: { reasoningEffort: 'max' } });
});

it('does not set DeepSeek provider options for other providers', () => {
  const config = {
    get: (key: string) =>
      ({ DEFAULT_AI_PROVIDER: 'openai', OPENAI_MODEL: 'gpt-4.1' })[key],
  };

  expect(createChatProviderOptions(config as never)).toBeUndefined();
});

it('routes chat-completions notebook images into a model-visible user message', async () => {
  const values: Record<string, string> = { DEFAULT_AI_PROVIDER: 'openai', OPENAI_MODEL: 'vision' };
  const config = { get: (key: string) => values[key] };
  const model = createChatModel(config as never);
  expect(model.model).toBe('chat-model');
  expect(model.middleware).toBe(chatImageMiddleware);
  const result = await model.middleware.transformParams({ params: { prompt: [
    { role: 'assistant', content: [] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: '1', toolName: 'NotebookRead', output: { type: 'content', value: [
      { type: 'text', text: 'cell output' },
      { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'aGVsbG8=' } },
    ] } }] },
  ] } });
  expect(result.prompt.map((message: any) => message.role)).toEqual(['assistant', 'tool', 'user']);
  expect(result.prompt[2].content[1].data.url.toString()).toBe('data:image/png;base64,aGVsbG8=');
  expect(JSON.stringify(result.prompt[1])).not.toContain('aGVsbG8=');
});

it('resolves comma-separated defaults, provider aliases and exact secondary IDs without silent fallback', () => {
  const values: Record<string, string> = {
    DEFAULT_AI_PROVIDER: 'deepseek', DEEPSEEK_MODEL: ' primary, secondary, primary ', OPENAI_MODEL: 'other',
  };
  const config = { get: (key: string) => values[key] };
  createChatModel(config as never);
  expect((createDeepSeek as jest.Mock).mock.results.at(-1)?.value).toHaveBeenCalledWith('primary');
  createChatModel(config as never, 'deepseek');
  expect((createDeepSeek as jest.Mock).mock.results.at(-1)?.value).toHaveBeenCalledWith('primary');
  createChatModel(config as never, 'secondary');
  expect((createDeepSeek as jest.Mock).mock.results.at(-1)?.value).toHaveBeenCalledWith('secondary');
  expect(createChatProviderOptions(config as never, 'other')).toBeUndefined();
  expect(() => createChatModel(config as never, 'unconfigured')).toThrow('Requested model is not configured');
  expect(() => createChatProviderOptions(config as never, 'gemini')).toThrow('No model configured');
});

describe('resolveChatModelSelection peak routing (A2 auto)', () => {
  const base: Record<string, string> = {
    DEFAULT_AI_PROVIDER: 'deepseek',
    DEEPSEEK_API_KEY: 'ds-key',
    DEEPSEEK_MODEL: 'deepseek-flash',
    OPENAI_API_KEY: 'oa-key',
    OPENAI_MODEL: 'gpt-6-luna',
  };
  const configOf = (values: Record<string, string>) =>
    ({ get: (key: string) => values[key] }) as never;

  beforeEach(() => {
    jest.useFakeTimers();
    // Thursday 2026-12-17 10:00 Beijing = peak window.
    jest.setSystemTime(new Date('2026-12-17T02:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('routes auto (undefined) to the peak model and reports the actual selection', () => {
    expect(resolveChatModelSelection(configOf(base))).toEqual({
      provider: 'openai', modelId: 'gpt-6-luna', priceTier: 'peak',
    });
    // Provider options follow the same selection: no DeepSeek options.
    const selection = resolveChatModelSelection(configOf(base));
    expect(createChatProviderOptions(configOf(base), undefined, 'high', selection))
      .toBeUndefined();
  });

  it('never reroutes an explicit model selection', () => {
    expect(resolveChatModelSelection(configOf(base), 'deepseek-flash')).toEqual({
      provider: 'deepseek', modelId: 'deepseek-flash', priceTier: 'peak',
    });
  });

  it('stays on the default model off-peak', () => {
    jest.setSystemTime(new Date('2026-12-17T04:30:00Z')); // 12:30 Beijing
    expect(resolveChatModelSelection(configOf(base))).toEqual({
      provider: 'deepseek', modelId: 'deepseek-flash', priceTier: 'offPeak',
    });
  });

  it('does not reroute when peakPricing is disabled', () => {
    const values = { ...base, OCEAN_MODEL_ROUTING: '{"peakPricing":false}' };
    expect(resolveChatModelSelection(configOf(values))).toEqual({
      provider: 'deepseek', modelId: 'deepseek-flash', priceTier: 'offPeak',
    });
  });

  it('does not reroute when the peak provider is not configured', () => {
    const { OPENAI_API_KEY: _dropped, ...values } = base;
    expect(resolveChatModelSelection(configOf(values))).toEqual({
      provider: 'deepseek', modelId: 'deepseek-flash', priceTier: 'peak',
    });
  });
});
