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
