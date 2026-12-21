import type { ReasoningEffort } from '@ocean/contracts';
import { ConfigService } from '@nestjs/config';
import {
  createDeepSeek,
  type DeepSeekLanguageModelChatOptions,
} from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import { wrapLanguageModel, type LanguageModelMiddleware } from 'ai';
import { chatImageMiddleware, buildModelCatalog, resolveConfiguredModel, parseModelRoutingConfig, applyPeakRouting, priceTierAt, priceCalendarFromConfig, MODEL_PROVIDER_IDS, type ModelProviderId, type PriceTier } from '@ocean/core';
import { CHAT_PROVIDER_API_KEY_ENV, DEFAULT_CHAT_PROVIDER, type ChatProviderId } from '../config/chat-provider.env';

interface ChatModelConfig {
  apiKey?: string;
  baseURL?: string;
  model?: string;
}

interface ResolvedChatModel {
  provider: string;
  modelId?: string;
  priceTier: PriceTier;
  config: ChatModelConfig;
}

/**
 * The model that will actually serve a request, resolved once: auto
 * (modelId undefined) applies peak/off-peak routing, an explicit model
 * is locked. Callers that also build the model pass this selection back
 * into createChatModel/createChatProviderOptions so routing, provider
 * options and cost accounting can never disagree across a peak boundary.
 */
export interface ChatModelSelection {
  provider: string;
  modelId?: string;
  priceTier: PriceTier;
}

function chatModelConfigs(config: ConfigService): Record<string, ChatModelConfig> & Record<ChatProviderId, ChatModelConfig> {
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

function resolveChatModel(
  config: ConfigService,
  modelId?: string,
): ResolvedChatModel {
  const defaultProvider = config.get<string>('DEFAULT_AI_PROVIDER') || DEFAULT_CHAT_PROVIDER;
  const configs = chatModelConfigs(config);

  // Gateway accepts only administrator-configured model IDs or provider
  // aliases. Never silently route an unknown request to another provider.
  const resolved = resolveConfiguredModel(buildModelCatalog(configs), defaultProvider, modelId, { providerAliases: true });
  // Peak/off-peak routing via the shared Core rule (same as CLI):
  // explicit model selection is never rerouted.
  const configured = new Set(MODEL_PROVIDER_IDS.filter((provider): provider is ModelProviderId =>
    provider === 'local' ? Boolean(configs[provider].model) : Boolean(configs[provider].apiKey)));
  const routing = parseModelRoutingConfig(config.get('OCEAN_MODEL_ROUTING'));
  const now = new Date();
  const selected = modelId === undefined
    ? applyPeakRouting(resolved, routing, now, configured)
    : resolved;
  return {
    provider: selected.provider,
    modelId: selected.id,
    // Billing tier at call time; peakPricing off means off-peak prices.
    priceTier: routing.peakPricing
      ? priceTierAt(now, priceCalendarFromConfig(routing))
      : 'offPeak',
    config: configs[selected.provider],
  };
}

export function resolveChatModelSelection(
  config: ConfigService,
  modelId?: string,
): ChatModelSelection {
  const { provider, modelId: resolvedModelId, priceTier } = resolveChatModel(config, modelId);
  return { provider, modelId: resolvedModelId, priceTier };
}

function resolveWithSelection(
  config: ConfigService,
  modelId: string | undefined,
  selection?: ChatModelSelection,
): ResolvedChatModel {
  if (!selection) return resolveChatModel(config, modelId);
  return { ...selection, config: chatModelConfigs(config)[selection.provider] };
}

export function createChatProviderOptions(
  config: ConfigService,
  modelId?: string,
  reasoningEffort: ReasoningEffort = 'high',
  selection?: ChatModelSelection,
): { deepseek: DeepSeekLanguageModelChatOptions } | undefined {
  if (resolveWithSelection(config, modelId, selection).provider !== 'deepseek') return undefined;

  return {
    deepseek: {
      thinking: { type: 'enabled' },
      reasoningEffort,
    },
  };
}

/**
 * 多 Provider 聊天模型构造（唯一来源）。
 *
 * 从 SkillOrchestrator.getModel 提取，供 SkillOrchestrator（Web 直驱链路）与
 * Worker 的 ModelGateway（Run 链路）共同复用，避免两套 provider 配置漂移。
 */
export function createChatModel(config: ConfigService, modelId?: string, observation?: LanguageModelMiddleware, selection?: ChatModelSelection): any {
  return buildChatModel(resolveWithSelection(config, modelId, selection), observation);
}

/** Provider that would serve `modelId` (catalog lookup), else the default. */
export function resolveChatProvider(config: ConfigService, modelId?: string): string {
  const configs = chatModelConfigs(config);
  const catalog = buildModelCatalog(configs);
  const configured = modelId ? catalog.find(model => model.id === modelId) : undefined;
  return configured?.provider ?? config.get<string>('DEFAULT_AI_PROVIDER') ?? DEFAULT_CHAT_PROVIDER;
}

/**
 * Model on an explicit provider, for classifier defaults that may not be in
 * the administrator-configured catalog. The provider itself must be
 * configured (API key, or a local model); otherwise this throws and the
 * classifier falls back to asking. Never routes to a different provider.
 */
export function createChatModelForProvider(config: ConfigService, provider: string, modelId: string): any {
  const conf = chatModelConfigs(config)[provider];
  if (!conf || (provider === 'local' ? !conf.model : !conf.apiKey))
    throw new Error(`Classifier provider "${provider}" is not configured`);
  return buildChatModel({ provider, modelId, priceTier: 'offPeak', config: conf });
}

function buildChatModel(resolved: ResolvedChatModel, observation?: LanguageModelMiddleware): any {
  const { provider: activeProviderKey, modelId: selectedModelId, config: conf } = resolved;
  if (!selectedModelId) {
    throw new Error(`No model configured for provider "${activeProviderKey}"`);
  }

  if (activeProviderKey === 'anthropic') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createAnthropic } = require('@ai-sdk/anthropic');
    const model = createAnthropic({ apiKey: conf.apiKey })(selectedModelId);
    return observation ? wrapLanguageModel({ model, middleware: observation }) : model;
  }

  if (activeProviderKey === 'gemini') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createGoogleGenerativeAI } = require('@ai-sdk/google');
    const model = createGoogleGenerativeAI({ apiKey: conf.apiKey })(selectedModelId);
    return observation ? wrapLanguageModel({ model, middleware: observation }) : model;
  }

  if (activeProviderKey === 'deepseek') {
    const deepseek = createDeepSeek({
      apiKey: conf.apiKey,
      baseURL: conf.baseURL,
    });
    return wrapLanguageModel({
      model: deepseek(selectedModelId),
      middleware: observation ? [observation, chatImageMiddleware] : chatImageMiddleware,
    });
  }

  const provider = createOpenAI({
    baseURL: conf.baseURL,
    apiKey: conf.apiKey || 'empty',
    ...(activeProviderKey === 'dashscope' &&
    selectedModelId?.includes('deepseek')
      ? {
          fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            if (init?.body && typeof init.body === 'string') {
              try {
                const body = JSON.parse(init.body);
                body.enable_thinking = true;
                init.body = JSON.stringify(body);
              } catch {
                /* ignore parse errors */
              }
            }
            return globalThis.fetch(input, init);
          },
        }
      : {}),
  });

  return wrapLanguageModel({ model: provider.chat(selectedModelId), middleware: observation ? [observation, chatImageMiddleware] : chatImageMiddleware });
}
