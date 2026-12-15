import { generateText, type LanguageModel } from 'ai';
import { resolveClassifierDefaultModel } from '@ocean/core';
import type { ClassifyFn } from '@ocean/core/auto-classifier';

export interface CliClassifierRouter {
  getModel(modelId?: string): LanguageModel;
  getProviderModel(provider: string, modelId: string): LanguageModel;
  resolveModel(modelId?: string): { id: string; provider: string };
}

/**
 * CLI classifier model adapter: bounded, tool-free generateText calls
 * through the existing model router (two stages share Core's timeout).
 * Model selection: OCEAN_CLASSIFIER_MODEL / settings classifier.model win;
 * otherwise the mid-tier default for the currently selected model's
 * provider (Core CLASSIFIER_DEFAULT_MODELS). No mapping (e.g. local) or an
 * unconfigured provider throws and Core falls back to ask.
 */
export function createCliClassifier(
  router: CliClassifierRouter,
  configuredModel?: () => string | undefined,
): ClassifyFn {
  return async (_input, prompt, signal) => {
    const explicit = process.env.OCEAN_CLASSIFIER_MODEL || configuredModel?.() || undefined;
    let model: LanguageModel;
    if (explicit) {
      model = router.getModel(explicit);
    } else {
      const provider = router.resolveModel().provider;
      const mapped = resolveClassifierDefaultModel(provider);
      if (!mapped) throw new Error(`No default classifier model for provider "${provider}"`);
      model = router.getProviderModel(provider, mapped);
    }
    const result = await generateText({
      model,
      system: prompt.system,
      prompt: prompt.user,
      abortSignal: signal,
      maxOutputTokens: prompt.maxOutputTokens,
      maxRetries: 0,
      temperature: 0,
    });
    if (result.toolCalls.length) throw new Error('Classifier attempted a tool call');
    return result.text;
  };
}
