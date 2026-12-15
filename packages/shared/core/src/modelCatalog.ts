/** C01/D01: provider-neutral selection metadata, no credentials or SDK instances.
 * Hosts retain their own credential loading and explicitly opt into local overrides. */
export const MODEL_PROVIDER_IDS = ['deepseek', 'anthropic', 'gemini', 'dashscope', 'openai', 'local'] as const;
export type ModelProviderId = typeof MODEL_PROVIDER_IDS[number];
export interface ConfiguredModel { id: string; provider: ModelProviderId }

export class ModelSelectionError extends Error {
  constructor(message: string) { super(message); this.name = 'ModelSelectionError'; }
}

function isModelProvider(value: string): value is ModelProviderId {
  return (MODEL_PROVIDER_IDS as readonly string[]).includes(value);
}

export function buildModelCatalog(config: Partial<Record<ModelProviderId, { model?: string }>>): ConfiguredModel[] {
  return MODEL_PROVIDER_IDS.flatMap(provider =>
    [...new Set((config[provider]?.model ?? '').split(',').map(value => value.trim()).filter(Boolean))]
      .map(id => ({ id, provider })));
}

export function resolveConfiguredModel(
  catalog: readonly ConfiguredModel[],
  defaultProvider: string,
  requested?: string,
  options: { providerAliases?: boolean; allowUnlistedModel?: boolean; fallbackToFirst?: boolean } = {},
): ConfiguredModel {
  if (requested !== undefined) {
    const id = requested.trim();
    if (!id) throw new ModelSelectionError('Empty model selection.');
    if (options.providerAliases && isModelProvider(id)) {
      const first = catalog.find(model => model.provider === id);
      if (!first) throw new ModelSelectionError('No model configured for the selected provider.');
      return first;
    }
    const configured = catalog.find(model => model.id === id);
    if (configured) return configured;
    if (options.allowUnlistedModel && isModelProvider(defaultProvider)) {
      return { id, provider: defaultProvider };
    }
    throw new ModelSelectionError('Requested model is not configured.');
  }
  const selected = catalog.find(model => model.provider === defaultProvider)
    ?? (options.fallbackToFirst ? catalog[0] : undefined);
  if (!selected) throw new ModelSelectionError('No supported Ocean model is configured. Set a model or pass --model.');
  return selected;
}

/** Context metadata is separate from model selection and provider transport.
 * Missing maxOutputTokens means no verified output limit was supplied. */
export interface ModelContextCapabilities {
  contextWindow: number;
  maxOutputTokens?: number;
}

/** Verified model windows belong to exact model and provider endpoint pairs.
 * Never assume a compatible proxy or a routing alias has the same limits. */
const BUILTIN_CONTEXT_CAPABILITIES: readonly {
  provider: ModelProviderId; endpoint: RegExp; models: readonly string[];
  capabilities: ModelContextCapabilities;
}[] = [{
  provider: 'deepseek',
  endpoint: /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/,
  models: ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro'],
  capabilities: { contextWindow: 1000000 },
}, {
  provider: 'dashscope',
  // Official Model Studio Chat Completions endpoints. Do not infer limits for
  // Token Plan gateways, private proxies, or auto-model routing aliases.
  // https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions/
  endpoint: /^https:\/\/(?:dashscope(?:-intl)?\.aliyuncs\.com|[a-zA-Z0-9-]+\.(?:cn-beijing|ap-southeast-1|cn-hongkong|eu-central-1|us-east-1|ap-northeast-1)\.maas\.aliyuncs\.com)\/compatible-mode\/v1\/?$/,
  models: ['kimi-k3.1-pro'],
  // https://help.aliyun.com/zh/model-studio/kimi-k3-1-pro
  capabilities: { contextWindow: 1048576 },
}];

export function resolveModelContextCapabilities(
  model: ConfiguredModel & { baseURL: string },
  configured?: string,
): ModelContextCapabilities | undefined {
  // Explicit host configuration takes priority, as in reference context.ts.
  // Numeric values retain compatibility with OCEAN_MODEL_CONTEXT_WINDOWS;
  // structured values can additionally bound summary output.
  if (configured) {
    let parsed: unknown;
    try { parsed = JSON.parse(configured); }
    catch { throw new ModelSelectionError('Invalid OCEAN_MODEL_CONTEXT_WINDOWS JSON'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new ModelSelectionError('Invalid OCEAN_MODEL_CONTEXT_WINDOWS map');
    const key = model.provider + '/' + model.id;
    if (Object.hasOwn(parsed, key)) {
      const entry = (parsed as Record<string, unknown>)[key];
      const value: Record<string, unknown> = typeof entry === 'number' ? { contextWindow: entry }
        : entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {};
      const window = value.contextWindow;
      const output = value.maxOutputTokens;
      if (typeof window !== 'number' || !Number.isSafeInteger(window) || window < 40000)
        throw new ModelSelectionError('Invalid configured model context window; expected at least 40000 tokens');
      if (output !== undefined && (typeof output !== 'number' || !Number.isSafeInteger(output) || output < 1 || output >= window))
        throw new ModelSelectionError('Invalid configured model output limit');
      return { contextWindow: window, ...(typeof output === 'number' && { maxOutputTokens: output }) };
    }
  }
  const match = BUILTIN_CONTEXT_CAPABILITIES.find(entry => entry.provider === model.provider &&
    entry.endpoint.test(model.baseURL) && entry.models.includes(model.id));
  return match ? { ...match.capabilities } : undefined;
}

/**
 * Auto-classifier default model per provider: a mid-tier fast model of the
 * SAME provider as the main model (judgment quality over lowest cost, per
 * the public classifier design). This table is the single place to update
 * when a provider ships a new mid-tier generation; hosts must not hard-code
 * classifier model names elsewhere. `local` intentionally has no default
 * (small local models are not trusted for safety review): without an
 * explicit classifier.model / OCEAN_CLASSIFIER_MODEL the classifier is
 * unavailable and Auto falls back to asking.
 */
export const CLASSIFIER_DEFAULT_MODELS: Readonly<Partial<Record<ModelProviderId, string>>> = {
  anthropic: 'claude-sonnet-5',
  dashscope: 'qwen-plus',
  openai: 'gpt-4o',
  deepseek: 'deepseek-flash',
  gemini: 'gemini-2.5-flash',
};

export function resolveClassifierDefaultModel(provider: string): string | undefined {
  return isModelProvider(provider) ? CLASSIFIER_DEFAULT_MODELS[provider] : undefined;
}
