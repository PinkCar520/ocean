import { expect, test } from 'vitest';
import { cliConfigFromEnv } from './cli-config.js';

test('maps every provider environment variable the CLI hosts share', () => {
  const config = cliConfigFromEnv({
    DEFAULT_AI_PROVIDER: 'deepseek',
    DEEPSEEK_API_KEY: 'deepseek-key',
    DEEPSEEK_BASE_URL: 'https://deepseek.example/v1',
    DEEPSEEK_MODEL: 'deepseek-model',
    ANTHROPIC_API_KEY: 'anthropic-key',
    ANTHROPIC_MODEL: 'anthropic-model',
    GEMINI_API_KEY: 'gemini-key',
    GEMINI_MODEL: 'gemini-model',
    DASHSCOPE_API_KEY: 'dashscope-key',
    DASHSCOPE_BASE_URL: 'https://dashscope.example/v1',
    DASHSCOPE_MODEL: 'dashscope-model',
    OPENAI_API_KEY: 'openai-key',
    OPENAI_BASE_URL: 'https://openai.example/v1',
    OPENAI_MODEL: 'openai-model',
    OCEAN_MODEL_ROUTING: '{"peakPricing":false}',
    LOCAL_API_KEY: 'local-key',
    LOCAL_BASE_URL: 'http://localhost:11434/v1',
    LOCAL_MODEL: 'local-model',
    UNRELATED: 'ignored',
  });
  expect(config).toEqual({
    defaultAiProvider: 'deepseek',
    deepseekApiKey: 'deepseek-key',
    deepseekBaseUrl: 'https://deepseek.example/v1',
    deepseekModel: 'deepseek-model',
    anthropicApiKey: 'anthropic-key',
    anthropicModel: 'anthropic-model',
    geminiApiKey: 'gemini-key',
    geminiModel: 'gemini-model',
    dashscopeApiKey: 'dashscope-key',
    dashscopeBaseUrl: 'https://dashscope.example/v1',
    dashscopeModel: 'dashscope-model',
    openaiApiKey: 'openai-key',
    openaiBaseUrl: 'https://openai.example/v1',
    openaiModel: 'openai-model',
    modelRouting: '{"peakPricing":false}',
    localApiKey: 'local-key',
    localBaseUrl: 'http://localhost:11434/v1',
    localModel: 'local-model',
  });
});

test('unset variables stay undefined so router defaults apply', () => {
  const config = cliConfigFromEnv({});
  expect(Object.values(config)).toEqual(Array(18).fill(undefined));
});
