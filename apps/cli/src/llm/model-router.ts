import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { wrapLanguageModel } from 'ai';
import { diagnosticProviderFetch } from '../observability/debugLog.js';
import { chatImageMiddleware, buildModelCatalog, resolveConfiguredModel, resolveModelContextCapabilities, deriveModelContextBudget, parseModelRoutingConfig, applyPeakRouting, type ModelProviderId, type ModelContextCapabilities } from '@ocean/core';
import type { ModelConfig, ModelProvider, CliConfig } from '../types.js';
import type { LanguageModel } from 'ai';
import { knownModelBlockingLimit } from './autoCompact.js';
import { type ModelSelection, type ModelEffort, effortLevels, readModelSelection, writeModelSelection } from './modelSelection.js';
import type { ReasoningEffort } from '@ocean/contracts';

interface ModelRouter {
  /** effort overrides the saved selection for this model instance
   * only (one turn); it never writes the preference file. */
  getModel(modelId?: string, purpose?: 'agent' | 'summary', effort?: ReasoningEffort): LanguageModel;
  getProviderModel(provider: string, modelId: string): LanguageModel;
  getCompactionOptions(modelId?: string): { contextWindow?: number; budget?: number; outputReserve?: number; toolReserve?: number; hardBudget?: number; summaryModel?: LanguageModel };
  refreshModelCapabilities(modelId?: string): Promise<void>;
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

  const routing = parseModelRoutingConfig(config.modelRouting);

  function resolveModel(modelId?: string): ModelConfig {
    let { id: selectedId, provider: selectedProviderStr } = resolveConfiguredModel(catalog, defaultProvider, modelId, {
      allowUnlistedModel: true, fallbackToFirst: true,
    });

    // Peak/off-peak routing via the shared Core rule; explicit
    // --model/selection wins and is never rerouted.
    if (modelId === undefined) {
      const providerKeys: Record<ModelProviderId, string | undefined> = { openai: config.openaiApiKey,
        deepseek: config.deepseekApiKey, anthropic: config.anthropicApiKey,
        gemini: config.geminiApiKey, dashscope: config.dashscopeApiKey, local: config.localApiKey };
      const configured = new Set((Object.keys(providerKeys) as ModelProviderId[])
        .filter(provider => providerKeys[provider]));
      ({ id: selectedId, provider: selectedProviderStr } = applyPeakRouting(
        { id: selectedId, provider: selectedProviderStr }, routing, new Date(), configured));
    }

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

  function getModel(modelId?: string, purpose: 'agent' | 'summary' = 'agent', effort?: ReasoningEffort) {
    return buildModel(resolveModel(modelId ?? selection.model ?? undefined), purpose, effort);
  }

  /** Model on an explicit provider (classifier defaults are per-provider and
   * may not be in the configured catalog; credentials stay the provider's). */
  function getProviderModel(provider: string, modelId: string) {
    const prov = { deepseek: [config.deepseekBaseUrl || 'https://api.deepseek.com/v1', config.deepseekApiKey || ''],
      anthropic: ['', config.anthropicApiKey || ''], gemini: ['', config.geminiApiKey || ''],
      dashscope: [config.dashscopeBaseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1', config.dashscopeApiKey || ''],
      openai: [config.openaiBaseUrl || 'https://api.openai.com/v1', config.openaiApiKey || ''],
      local: [config.localBaseUrl || 'http://localhost:11434/v1', config.localApiKey || 'ollama'] }[provider];
    if (!prov || (provider !== 'local' && !prov[1])) throw new Error(`Classifier provider "${provider}" is not configured`);
    return buildModel({ id: modelId, provider: provider as ModelConfig['provider'], baseURL: prov[0], apiKey: prov[1] }, 'summary');
  }

  function buildModel(resolved: ModelConfig, purpose: 'agent' | 'summary', effort?: ReasoningEffort) {

    if (resolved.provider === 'anthropic') {
      return createAnthropic({ apiKey: resolved.apiKey, fetch: (input, init) => diagnosticProviderFetch('anthropic', purpose, input, init) })(resolved.id);
    }
    
    if (resolved.provider === 'gemini') {
      return createGoogleGenerativeAI({ apiKey: resolved.apiKey, fetch: (input, init) => diagnosticProviderFetch('gemini', purpose, input, init) })(resolved.id);
    }

    // Use the provider-native adapter already used by Gateway. OpenAI Chat
    // drops DeepSeek's reasoning_content on both input and output.
    if (resolved.provider === 'deepseek') {
      const thinkingEnabled = purpose !== 'summary' && config.deepseekThinking !== false;
      // Per-turn pick (composer, same low/high/max as cloud) wins over
      // the saved CLI selection and the configured default.
      const reasoningEffort = effort ?? selection.effort ?? config.deepseekReasoningEffort ?? 'medium';
      const deepseek = createDeepSeek({
        baseURL: resolved.baseURL, apiKey: resolved.apiKey,
        fetch: async (input, init) => {
          if (!resolved.apiKey.trim()) {
            throw new Error('DeepSeek API key is missing. Configure DEEPSEEK_API_KEY in the host environment and restart Ocean.')
          }
          if (typeof init?.body === 'string') {
            const body = JSON.parse(init.body);
            body.thinking = { type: thinkingEnabled ? 'enabled' : 'disabled' };
            if (thinkingEnabled) body.reasoning_effort = reasoningEffort;
            else delete body.reasoning_effort;
            return diagnosticProviderFetch('deepseek', purpose, input, { ...init, body: JSON.stringify(body) });
          }
          return diagnosticProviderFetch('deepseek', purpose, input, init);
        },
      });
      return wrapLanguageModel({ model: deepseek(resolved.id), middleware: chatImageMiddleware });
    }

    const model = createOpenAI({
      baseURL: resolved.baseURL,
      apiKey: resolved.apiKey || 'empty',
      fetch: async (input, init) => {
        if (resolved.provider === 'dashscope' && resolved.id.includes('deepseek') && typeof init?.body === 'string') {
          const body = JSON.parse(init.body);
          body.enable_thinking = true;
          return diagnosticProviderFetch('dashscope', purpose, input, { ...init, body: JSON.stringify(body) });
        }
        return diagnosticProviderFetch(resolved.provider, purpose, input, init);
      },
    }).chat(resolved.id);
    return wrapLanguageModel({ model, middleware: chatImageMiddleware });
  }

  // Only native documented metadata endpoints are queried automatically.
  // Compatible endpoints need explicit capability configuration: their
  // model-list schema does not standardize context limits. No prompts or
  // tools are transmitted, no redirects, no paid generation calls.
  const capabilityCache = new Map<string, { expiresAt: number; value?: ModelContextCapabilities; pending?: Promise<void> }>();
  const capabilityKey = (model: ModelConfig) => JSON.stringify([model.provider, model.baseURL, model.id]);
  async function refreshModelCapabilities(modelId?: string): Promise<void> {
    const resolved = resolveModel(modelId ?? selection.model ?? undefined);
    if (resolveModelContextCapabilities(resolved, process.env.OCEAN_MODEL_CONTEXT_WINDOWS)) return;
    if (!resolved.apiKey || !['anthropic', 'gemini'].includes(resolved.provider)) return;
    // The SDK's configured native adapters use their own base endpoints.
    // Do not send a key to a metadata endpoint when an environment override
    // could select a custom inference host.
    if (resolved.provider === 'anthropic' && process.env.ANTHROPIC_BASE_URL) return;
    if (resolved.provider === 'gemini' && process.env.GOOGLE_GENERATIVE_AI_BASE_URL) return;
    const key = capabilityKey(resolved);
    const cached = capabilityCache.get(key);
    if (cached?.pending) return cached.pending;
    if (cached && cached.expiresAt > Date.now()) return;
    const entry: { expiresAt: number; value?: ModelContextCapabilities; pending?: Promise<void> } = { expiresAt: 0 };
    capabilityCache.set(key, entry);
    entry.pending = (async () => {
      try {
        // https://platform.claude.com/docs/en/api/http/models/retrieve
        // https://ai.google.dev/api/models
        const anthropic = resolved.provider === 'anthropic';
        const id = encodeURIComponent(anthropic ? resolved.id : resolved.id.replace(/^models\//, ''));
        const response = await fetch(anthropic
          ? 'https://api.anthropic.com/v1/models/' + id
          : 'https://generativelanguage.googleapis.com/v1beta/models/' + id, {
          headers: anthropic
            ? { 'Authorization': 'Bearer ' + resolved.apiKey, 'anthropic-version': '2026-10-21' }
            : { 'x-goog-api-key': resolved.apiKey },
          redirect: 'error', signal: AbortSignal.timeout(2500),
        });
        if (!response.ok) return;
        const data = await response.json() as Record<string, unknown>;
        const window = anthropic ? data.max_input_tokens : data.inputTokenLimit;
        const output = anthropic ? data.max_tokens : data.outputTokenLimit;
        if (typeof window !== 'number' || !Number.isSafeInteger(window) || window < 40000) return;
        if (typeof output !== 'number' || !Number.isSafeInteger(output) || output < 1) return;
        entry.value = { contextWindow: window, maxOutputTokens: Math.min(output, window - 1) };
      } catch { /* Metadata unavailable: keep the existing bounded fallback. */ }
      finally {
        entry.expiresAt = Date.now() + (entry.value ? 60 * 60 * 1000 : 5 * 60 * 1000);
        entry.pending = undefined;
      }
    })();
    return entry.pending;
  }

  function getCompactionOptions(modelId?: string) {
    const resolved = resolveModel(modelId ?? selection.model ?? undefined);
    const cached = capabilityCache.get(capabilityKey(resolved));
    const capabilities = resolveModelContextCapabilities(resolved, process.env.OCEAN_MODEL_CONTEXT_WINDOWS) ??
      (cached && cached.expiresAt > Date.now() ? cached.value : undefined);
    const summary = resolved.provider === 'deepseek' ? { summaryModel: getModel(resolved.id, 'summary') } : {};
    // Match the reference client window when provider metadata is unavailable.
    const budget = deriveModelContextBudget(capabilities ?? { contextWindow: 200_000 }, Number(process.env.OCEAN_AUTO_COMPACT_WINDOW));
    return { ...summary, ...budget, hardBudget: knownModelBlockingLimit(budget) };
  }

  return {
    getModel,
    getProviderModel,
    getCompactionOptions,
    refreshModelCapabilities,
    resolveModel,
    listModels: () => allModels,
    getSelection: () => ({ ...selection }),
    selectModel,
    getEffort,
  };
}
