import { ConfigService } from '@nestjs/config';
import {
  CHAT_PROVIDER_API_KEY_ENV,
  type ChatProviderId,
} from '../config/chat-provider.env';
import { providerConfigOverride } from './provider-config.cache';

export interface ChatModelConfig {
  apiKey?: string;
  baseURL?: string;
  model?: string;
}

/**
 * Effective provider configs: environment values with UI-managed
 * overrides merged over them field by field
 * (docs/specs/settings-configuration.md §1). A field the
 * settings row leaves empty keeps the environment value; deleting
 * the row restores pure environment behaviour.
 */
export function effectiveChatModelConfigs(config: ConfigService): Record<string, ChatModelConfig> & Record<ChatProviderId, ChatModelConfig> {
  const fromEnv = envChatModelConfigs(config);
  for (const provider of Object.keys(fromEnv) as ChatProviderId[]) {
    const override = providerConfigOverride(provider);
    if (!override) continue;
    fromEnv[provider] = {
      apiKey: override.apiKeyUnavailable ? undefined : override.apiKey ?? fromEnv[provider].apiKey,
      baseURL: override.baseURL ?? fromEnv[provider].baseURL,
      model: override.model ?? fromEnv[provider].model,
    };
  }
  return fromEnv;
}

export function chatModelConfigs(config: ConfigService): Record<string, ChatModelConfig> & Record<ChatProviderId, ChatModelConfig> {
  return effectiveChatModelConfigs(config);
}

function envChatModelConfigs(config: ConfigService): Record<string, ChatModelConfig> & Record<ChatProviderId, ChatModelConfig> {
  return {
    deepseek: {
      apiKey: config.get(CHAT_PROVIDER_API_KEY_ENV.deepseek),
      baseURL: config.get('DEEPSEEK_BASE_URL') || 'https://api.deepseek.com/v1',
      model: config.get('DEEPSEEK_MODEL'),
    },
    anthropic: {
      apiKey: config.get(CHAT_PROVIDER_API_KEY_ENV.anthropic),
      model: config.get('ANTHROPIC_MODEL'),
    },
    gemini: {
      apiKey: config.get(CHAT_PROVIDER_API_KEY_ENV.gemini),
      model: config.get('GEMINI_MODEL'),
    },
    dashscope: {
      apiKey: config.get(CHAT_PROVIDER_API_KEY_ENV.dashscope),
      baseURL:
        config.get('DASHSCOPE_BASE_URL') ||
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: config.get('DASHSCOPE_MODEL'),
    },
    openai: {
      apiKey: config.get(CHAT_PROVIDER_API_KEY_ENV.openai),
      baseURL: config.get('OPENAI_BASE_URL') || 'https://api.openai.com/v1',
      model: config.get('OPENAI_MODEL'),
    },
    local: {
      apiKey: config.get(CHAT_PROVIDER_API_KEY_ENV.local),
      baseURL: config.get('LOCAL_BASE_URL') || 'http://localhost:11434/v1',
      model: config.get('LOCAL_MODEL'),
    },
  };
}

