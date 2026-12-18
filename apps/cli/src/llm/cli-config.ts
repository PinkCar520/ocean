import type { CliConfig } from '../types.js';

/**
 * Provider configuration from the process environment, shared by every
 * local host (CLI REPL and Desktop workspace host) so both resolve the
 * same providers, models, credentials and peak/off-peak routing config.
 * Provider keys stay in the host process; they are never forwarded to a
 * renderer or UI surface.
 */
export function cliConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CliConfig {
  return {
    defaultAiProvider: env.DEFAULT_AI_PROVIDER,
    deepseekApiKey: env.DEEPSEEK_API_KEY,
    deepseekBaseUrl: env.DEEPSEEK_BASE_URL,
    deepseekModel: env.DEEPSEEK_MODEL,
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    anthropicModel: env.ANTHROPIC_MODEL,
    geminiApiKey: env.GEMINI_API_KEY,
    geminiModel: env.GEMINI_MODEL,
    dashscopeApiKey: env.DASHSCOPE_API_KEY,
    dashscopeBaseUrl: env.DASHSCOPE_BASE_URL,
    dashscopeModel: env.DASHSCOPE_MODEL,
    openaiApiKey: env.OPENAI_API_KEY,
    openaiBaseUrl: env.OPENAI_BASE_URL,
    openaiModel: env.OPENAI_MODEL,
    modelRouting: env.OCEAN_MODEL_ROUTING,
    localApiKey: env.LOCAL_API_KEY,
    localBaseUrl: env.LOCAL_BASE_URL,
    localModel: env.LOCAL_MODEL,
  };
}
