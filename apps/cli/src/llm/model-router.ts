import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { wrapLanguageModel } from 'ai';
import { chatImageMiddleware, buildModelCatalog, resolveConfiguredModel } from '@ocean/core';
import type { ModelConfig, ModelProvider, CliConfig } from '../types.js';
import type { LanguageModel } from 'ai';
import { type ModelSelection, type ModelEffort, effortLevels, readModelSelection, writeModelSelection } from './modelSelection.js';

interface ModelRouter {
  getModel(modelId?: string, purpose?: 'agent' | 'summary'): LanguageModel;
  getCompactionOptions(modelId?: string): { contextWindow?: number; budget?: number; outputReserve?: number; toolReserve?: number; summaryModel?: LanguageModel };
  resolveModel(modelId?: string): ModelConfig;
  listModels(): Array<{ id: string; provider: ModelProvider }>;
  getSelection(): ModelSelection;
  selectModel(model: string | null, effort?: ModelEffort): void;
  getEffort(model: string | null): ModelEffort | undefined;
}

/**
 * Model router - mirrors Gateway's getModel() logic
 * Supports VLLM (local), DashScope (cloud), and oMLX (local)
 */
export function createModelRouter(config: CliConfig, options: { preferenceFile?: string; initialModel?: string } = {}): ModelRouter {
  const defaultProvider = config.defaultAiProvider || 'deepseek';
  
  const catalog = buildModelCatalog({
    deepseek: { model: config.deepseekModel }, anthropic: { model: config.anthropicModel },
    gemini: { model: config.geminiModel }, dashscope: { model: config.dashscopeModel },
    openai: { model: config.openaiModel }, local: { model: config.localModel },
  });
  // The CLI picker keeps its historical single entry per model ID. Local
  // explicit --model overrides remain supported against the configured provider.
  const allModels = catalog.filter((model, index) => catalog.findIndex(entry => entry.id === model.id) === index);

  function resolveModel(modelId?: string): ModelConfig {
    const { id: selectedId, provider: selectedProviderStr } = resolveConfiguredModel(catalog, defaultProvider, modelId, {
      allowUnlistedModel: true, fallbackToFirst: true,
    });

    const providerMap: Record<string, { baseURL: string; apiKey: string }> = {
      deepseek: {
        baseURL: config.deepseekBaseUrl || 'https://api.deepseek.com/v1',
        apiKey: config.deepseekApiKey || '',
      },
      anthropic: {
        baseURL: '',
        apiKey: config.anthropicApiKey || '',
      },
      gemini: {
        baseURL: '',
        apiKey: config.geminiApiKey || '',
      },
      dashscope: {
        baseURL: config.dashscopeBaseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: config.dashscopeApiKey || '',
      },
      openai: {
        baseURL: config.openaiBaseUrl || 'https://api.openai.com/v1',
        apiKey: config.openaiApiKey || '',
      },
      local: {
        baseURL: config.localBaseUrl || 'http://localhost:11434/v1',
        apiKey: config.localApiKey || 'ollama',
      }
    };

    const prov = providerMap[selectedProviderStr];
    if (!selectedId || !prov) throw new Error('No supported Ocean model is configured. Set a model or pass --model.');

    return {
      id: selectedId,
      provider: selectedProviderStr,
      baseURL: prov.baseURL,
      apiKey: prov.apiKey,
    };
  }

  const saved = options.preferenceFile ? readModelSelection(options.preferenceFile) : undefined;
  let selection: ModelSelection = saved && (saved.model === null || allModels.some(m => m.id === saved.model))
    ? saved : { model: null };
  if (options.initialModel) selection = { ...selection, model: options.initialModel };

  function getEffort(model: string | null): ModelEffort | undefined {
    if (resolveModel(model ?? undefined).provider !== 'deepseek' || config.deepseekThinking === false) return;
    return selection.effort ?? config.deepseekReasoningEffort ?? 'medium';
  }

  function selectModel(model: string | null, effort?: ModelEffort) {
    if (model !== null && !allModels.some(m => m.id === model)) throw new Error('Model not found: ' + model);
    resolveModel(model ?? undefined);
    if (effort !== undefined && (!getEffort(model) || !effortLevels.includes(effort))) throw new Error('Effort not supported for this model');
    const next: ModelSelection = { model, effort: effort ?? selection.effort };
    if (options.preferenceFile) writeModelSelection(options.preferenceFile, next);
    selection = next;
  }

  function getModel(modelId?: string, purpose: 'agent' | 'summary' = 'agent') {
    const resolved = resolveModel(modelId ?? selection.model ?? undefined);
    
    if (resolved.provider === 'anthropic') {
      return createAnthropic({ apiKey: resolved.apiKey })(resolved.id);
    }
    
    if (resolved.provider === 'gemini') {
      return createGoogleGenerativeAI({ apiKey: resolved.apiKey })(resolved.id);
    }

    // Use the provider-native adapter already used by Gateway. OpenAI Chat
    // drops DeepSeek's reasoning_content on both input and output.
    if (resolved.provider === 'deepseek') {
      const thinkingEnabled = purpose !== 'summary' && config.deepseekThinking !== false;
      const reasoningEffort = selection.effort ?? config.deepseekReasoningEffort ?? 'medium';
      const deepseek = createDeepSeek({
        baseURL: resolved.baseURL, apiKey: resolved.apiKey,
        fetch: async (input, init) => {
          if (typeof init?.body === 'string') {
            const body = JSON.parse(init.body);
            body.thinking = { type: thinkingEnabled ? 'enabled' : 'disabled' };
            if (thinkingEnabled) body.reasoning_effort = reasoningEffort;
            else delete body.reasoning_effort;
            return globalThis.fetch(input, { ...init, body: JSON.stringify(body) });
          }
          return globalThis.fetch(input, init);
        },
      });
      return wrapLanguageModel({ model: deepseek(resolved.id), middleware: chatImageMiddleware });
    }

    const model = createOpenAI({
      baseURL: resolved.baseURL,
      apiKey: resolved.apiKey || 'empty',
      ...(resolved.provider === 'dashscope' && resolved.id.includes('deepseek') ? {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          if (typeof init?.body === 'string') {
            const body = JSON.parse(init.body);
            body.enable_thinking = true;
            return globalThis.fetch(input, { ...init, body: JSON.stringify(body) });
          }
          return globalThis.fetch(input, init);
        },
      } : {}),
    }).chat(resolved.id);
    return wrapLanguageModel({ model, middleware: chatImageMiddleware });
  }

  function getCompactionOptions(modelId?: string) {
    const resolved = resolveModel(modelId ?? selection.model ?? undefined);
    const nativeDeepSeek = resolved.provider === 'deepseek' &&
      /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/.test(resolved.baseURL) &&
      /^(?:deepseek-flash|deepseek-v4-flash|deepseek-v4-pro)$/.test(resolved.id);
    // Only verified model/endpoint combinations get a built-in window.
    // ZCode recommends 500K for GLM-5.4, below the advertised 1M limit:
    // https://zcode.z.ai/en/docs/configuration
    // Alibaba's exact model: https://help.aliyun.com/en/model-studio/glm-5-4-by-zhipu
    const compatible = ['openai', 'dashscope', 'local'].includes(resolved.provider);
    const nativeGlm = compatible && resolved.id === 'glm-5.4' &&
      /^https:\/\/(?:open\.bigmodel\.cn|api\.z\.ai)\/api\/(?:coding\/)?paas\/v4\/?$/.test(resolved.baseURL);
    const alibabaGlm = resolved.provider === 'dashscope' && resolved.id === 'ZHIPU/GLM-5.4' &&
      /^https:\/\/dashscope\.aliyuncs\.com\/compatible-mode\/v1\/?$/.test(resolved.baseURL);
    const summary = resolved.provider === 'deepseek' ? { summaryModel: getModel(resolved.id, 'summary') } : {};
    // Exact provider/model overrides are host configuration, not model input.
    // A custom proxy never inherits a native model's advertised capacity.
    let explicit: unknown;
    const overrides = process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
    if (overrides) {
      let parsed: unknown;
      try { parsed = JSON.parse(overrides); } catch { throw new Error('Invalid OCEAN_MODEL_CONTEXT_WINDOWS JSON'); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid OCEAN_MODEL_CONTEXT_WINDOWS map');
      const key = resolved.provider + '/' + resolved.id;
      if (Object.hasOwn(parsed, key)) explicit = (parsed as Record<string, unknown>)[key];
      if (explicit !== undefined && (typeof explicit !== 'number' || !Number.isSafeInteger(explicit) || explicit < 40000))
        throw new Error('Invalid configured model context window; expected at least 40000 tokens');
    }
    const configured = Number(process.env.OCEAN_AUTO_COMPACT_WINDOW);
    const knownWindow = nativeDeepSeek ? 1000000 : nativeGlm || alibabaGlm ? 500000 : undefined;
    const window = typeof explicit === 'number' ? explicit : knownWindow !== undefined
      ? (Number.isSafeInteger(configured) && configured >= 40000 ? Math.min(knownWindow, configured) : knownWindow)
      : undefined;
    if (window === undefined) return summary;
    return { ...summary, contextWindow: window, budget: window - 20000 - 13000 - 4096, outputReserve: 20000, toolReserve: 4096 };
  }

  return {
    getModel,
    getCompactionOptions,
    resolveModel,
    listModels: () => allModels,
    getSelection: () => ({ ...selection }),
    selectModel,
    getEffort,
  };
}
