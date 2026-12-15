/** Provider configuration shared by Gateway startup validation and model construction. */
export const DEFAULT_CHAT_PROVIDER = 'deepseek';

export const CHAT_PROVIDER_API_KEY_ENV = {
  deepseek: 'DEEPSEEK_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  dashscope: 'DASHSCOPE_API_KEY',
  openai: 'OPENAI_API_KEY',
  local: 'LOCAL_API_KEY',
} as const;

export type ChatProviderId = keyof typeof CHAT_PROVIDER_API_KEY_ENV;

export function isChatProviderId(provider: string): provider is ChatProviderId {
  return Object.hasOwn(CHAT_PROVIDER_API_KEY_ENV, provider);
}
