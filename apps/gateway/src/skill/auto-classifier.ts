import type { ConfigService } from '@nestjs/config';
import { resolveClassifierDefaultModel, type ClassifyFn } from '@ocean/core';

export { AUTO_CLASSIFIER } from './auto-classifier.token';

export interface GatewayClassifier extends ClassifyFn {
  withModel: (settingsModel?: string, runModelId?: string) => ClassifyFn;
  /** Audit label for the model that would serve a classification. */
  resolveModelLabel: (settingsModel?: string, runModelId?: string) => string | undefined;
}

/**
 * Gateway classifier model adapter: bounded, tool-free generateText calls
 * through the existing provider factory (two stages share Core's timeout).
 * Model selection: OCEAN_CLASSIFIER_MODEL / settings classifier.model win
 * (must be administrator-configured, like any Gateway model); otherwise
 * the mid-tier default for the run model's provider (Core
 * CLASSIFIER_DEFAULT_MODELS), served on that same provider's credentials.
 * No mapping or unconfigured provider throws; Core falls back to ask.
 */
export function createGatewayClassifier(config?: ConfigService): GatewayClassifier {
  const make = (settingsModel?: string, runModelId?: string): ClassifyFn => async (_input, prompt, signal) => {
    if (!config) throw new Error('Classifier model is not configured');
    const explicit = process.env.OCEAN_CLASSIFIER_MODEL || settingsModel || undefined;
    // Dynamic imports keep the ESM-only provider SDKs out of the Jest CJS graph.
    const [{ generateText }, factory] = await Promise.all([
      import('ai'),
      import('../ai/model.factory' as string) as Promise<typeof import('../ai/model.factory')>,
    ]);
    let model: unknown;
    if (explicit) {
      model = factory.createChatModel(config, explicit);
    } else {
      const provider = factory.resolveChatProvider(config, runModelId);
      const mapped = resolveClassifierDefaultModel(provider);
      if (!mapped) throw new Error(`No default classifier model for provider "${provider}"`);
      model = factory.createChatModelForProvider(config, provider, mapped);
    }
    const result = await generateText({
      model: model as never,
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
  const resolveModelLabel = (settingsModel?: string, runModelId?: string): string | undefined => {
    const explicit = process.env.OCEAN_CLASSIFIER_MODEL || settingsModel || undefined;
    if (explicit) return explicit;
    if (!config) return undefined;
    // Same catalog rule as model.factory.resolveChatProvider, replicated
    // from env names so the label stays synchronous and SDK-free.
    const envByProvider: Record<string, string> = {
      deepseek: 'DEEPSEEK_MODEL', anthropic: 'ANTHROPIC_MODEL', gemini: 'GEMINI_MODEL',
      dashscope: 'DASHSCOPE_MODEL', openai: 'OPENAI_MODEL', local: 'LOCAL_MODEL',
    };
    const owner = runModelId && Object.entries(envByProvider).find(([, env]) =>
      (config.get<string>(env) ?? '').split(',').map(v => v.trim()).includes(runModelId))?.[0];
    const provider = owner || config.get<string>('DEFAULT_AI_PROVIDER') || 'deepseek';
    return resolveClassifierDefaultModel(provider);
  };
  return Object.assign(make(), { withModel: make, resolveModelLabel });
}
