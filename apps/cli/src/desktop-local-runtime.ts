import { randomUUID } from 'node:crypto';
import type { LanguageModel, ModelMessage } from 'ai';
import { parseModelRoutingConfig, priceTierAt, type PriceTier } from '@ocean/core';
import type { ClassifyFn } from '@ocean/core/auto-classifier';
import { cliConfigFromEnv } from './llm/cli-config.js';
import { createModelRouter } from './llm/model-router.js';
import { createCliClassifier } from './llm/auto-classifier.js';
import { runOceanCoreEphemeral } from './llm/core-local-runtime.js';
import { preferencePath } from './llm/modelSelection.js';
import { getAutoUserId } from './utils/auth.js';

/**
 * Desktop local runtime hosted in the workspace-host utility process.
 *
 * Same engine and configuration as the CLI: provider/model/credential
 * config comes from the shared environment mapping, the model selection
 * preference is read from the same ~/.ocean directory, peak/off-peak
 * routing is applied inside the model router, and the Auto classifier is
 * constructed over the same router (same provider configuration).
 *
 * This batch is conversation only: no tools are registered and tool
 * authorization denies everything, so the classifier is wired but never
 * triggered. Local tool execution joins this runtime in the next batch,
 * where the classifier feeds the authorization chain.
 */

export interface DesktopLocalModelInfo {
  id: string;
  provider: string;
}

export interface DesktopLocalClassifierStatus {
  /** Classifier constructed over the shared model router. */
  wired: true;
  /** No tools are authorized in this batch, so it is never invoked. */
  triggered: false;
}

export type DesktopLocalChatEvent =
  | { type: 'started'; model: DesktopLocalModelInfo; priceTier: PriceTier; classifier: DesktopLocalClassifierStatus }
  | { type: 'text'; delta: string }
  | { type: 'completed'; text: string; model: DesktopLocalModelInfo; priceTier: PriceTier }
  | { type: 'error'; message: string };

export interface DesktopLocalChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface DesktopLocalChatInput {
  prompt: string;
  history?: readonly DesktopLocalChatMessage[];
  sessionId?: string;
}

export interface DesktopLocalRuntimeStatus {
  /** Absent when no model is configured; see error. */
  model?: DesktopLocalModelInfo;
  priceTier: PriceTier;
  classifier: DesktopLocalClassifierStatus;
  error?: string;
}

export interface DesktopLocalRuntime {
  status(): DesktopLocalRuntimeStatus;
  runChat(
    input: DesktopLocalChatInput,
    onEvent: (event: DesktopLocalChatEvent) => void,
    signal?: AbortSignal,
  ): Promise<{ text: string; model: DesktopLocalModelInfo; priceTier: PriceTier }>;
  /** Classifier over the shared router, for the authorization chain that
   * arrives with local tool execution. Not invoked by runChat. */
  classify: ClassifyFn;
}

/** Structural subset of the CLI model router this runtime depends on. */
export interface DesktopModelRouter {
  getModel(modelId?: string): LanguageModel;
  getProviderModel(provider: string, modelId: string): LanguageModel;
  resolveModel(modelId?: string): DesktopLocalModelInfo;
  getSelection(): { model: string | null };
}

export interface DesktopLocalRuntimeDeps {
  env?: NodeJS.ProcessEnv;
  /** Home directory holding the shared ~/.ocean configuration. */
  home?: string;
  workspace?: string;
  /** Identity keying the shared model-selection preference file.
   * Defaults to the CLI's auto-detected user id. */
  userId?: string;
  router?: DesktopModelRouter;
  classify?: ClassifyFn;
  runEphemeral?: typeof runOceanCoreEphemeral;
  now?: () => Date;
}

const SYSTEM_PROMPT = [
  'You are Ocean, running locally in Ocean Desktop.',
  'Answer in the user\'s language, concisely and directly.',
  'This local chat has no tools available: you cannot read or modify files, run commands, or browse.',
  'If the user asks for an action that needs tools, say so plainly instead of claiming you did it.',
].join('\n');

const classifierStatus: DesktopLocalClassifierStatus = { wired: true, triggered: false };

export async function createDesktopLocalRuntime(
  deps: DesktopLocalRuntimeDeps = {},
): Promise<DesktopLocalRuntime> {
  const config = cliConfigFromEnv(deps.env);
  const routing = parseModelRoutingConfig(config.modelRouting);
  const now = deps.now ?? (() => new Date());
  const router = deps.router ?? createModelRouter(config, {
    preferenceFile: preferencePath(deps.userId ?? await getAutoUserId(), deps.home),
  });
  // Same provider configuration as the agent model: the classifier
  // resolves its model through this router. The settings-file classifier
  // model override joins when the permission policy is hosted here;
  // OCEAN_CLASSIFIER_MODEL is already honored inside createCliClassifier.
  const classify = deps.classify ?? createCliClassifier(router);
  const runEphemeral = deps.runEphemeral ?? runOceanCoreEphemeral;
  const workspace = deps.workspace ?? process.cwd();

  const priceTier = (): PriceTier =>
    routing.peakPricing ? priceTierAt(now()) : 'offPeak';
  // Mirror getModel(): an explicit CLI model selection wins and is never
  // peak-rerouted; otherwise resolveModel applies applyPeakRouting. The
  // router's resolved config carries the provider credential, so project
  // it down to identity fields before anything leaves this process.
  const resolveModel = (): DesktopLocalModelInfo => {
    const resolved = router.resolveModel(router.getSelection().model ?? undefined);
    return { id: resolved.id, provider: resolved.provider };
  };

  return {
    classify,
    status() {
      const tier = priceTier();
      try {
        return { model: resolveModel(), priceTier: tier, classifier: classifierStatus };
      } catch (error) {
        return {
          priceTier: tier,
          classifier: classifierStatus,
          error: error instanceof Error ? error.message : 'No local model is configured.',
        };
      }
    },
    async runChat(input, onEvent, signal) {
      const emit = (event: DesktopLocalChatEvent) => {
        try { onEvent(event); } catch { /* a broken event sink must not fail the run */ }
      };
      try {
        if (!input.prompt?.trim()) throw new Error('A local chat prompt is required.');
        const model = resolveModel();
        const tier = priceTier();
        emit({ type: 'started', model, priceTier: tier, classifier: classifierStatus });
        const history: ModelMessage[] = (input.history ?? []).map(message => ({
          role: message.role,
          content: message.content,
        }));
        const result = await runEphemeral({
          sessionId: input.sessionId || randomUUID(),
          prompt: input.prompt,
          history,
          workspace,
          model: router.getModel(),
          systemPrompt: SYSTEM_PROMPT,
          // Conversation only in this batch: no local tools execute here.
          tools: {},
          authorization: { evaluate: async () => 'deny' as const },
          completion: {
            verify: async (_messages, text) => text.trim() ? ['Local chat reply verified'] : [],
            onIncomplete: async () => ({
              role: 'user' as const,
              content: 'Please answer the previous message directly.',
            }),
          },
          streaming: true,
          maxSteps: 8,
          onText: delta => { if (delta) emit({ type: 'text', delta }); },
          signal,
        });
        emit({ type: 'completed', text: result.text, model, priceTier: tier });
        return { text: result.text, model, priceTier: tier };
      } catch (error) {
        emit({
          type: 'error',
          message: error instanceof Error ? error.message : 'Local chat failed.',
        });
        throw error;
      }
    },
  };
}

/**
 * Structured messages between Desktop main and the workspace host.
 * Health remains a plain string on the same channel; anything with a
 * local type field is handled here and never reaches the Gateway
 * connection logic.
 */
export type DesktopLocalHostMessage =
  | { type: 'local-chat'; requestId: string; prompt: string; history?: DesktopLocalChatMessage[]; sessionId?: string }
  | { type: 'local-chat-cancel'; requestId: string }
  | { type: 'local-status'; requestId: string };

const MAX_PROMPT_CHARS = 200_000;
const MAX_HISTORY_MESSAGES = 200;

const validRequestId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;

function parseHistory(value: unknown): DesktopLocalChatMessage[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_HISTORY_MESSAGES) return undefined;
  const history: DesktopLocalChatMessage[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return undefined;
    const { role, content } = entry as { role?: unknown; content?: unknown };
    if ((role !== 'user' && role !== 'assistant') ||
        typeof content !== 'string' || content.length > MAX_PROMPT_CHARS) return undefined;
    history.push({ role, content });
  }
  return history;
}

export function isDesktopLocalHostMessage(data: unknown): data is DesktopLocalHostMessage {
  if (!data || typeof data !== 'object') return false;
  const type = (data as { type?: unknown }).type;
  return type === 'local-chat' || type === 'local-chat-cancel' || type === 'local-status';
}

export function createDesktopLocalHostHandler(deps: {
  createRuntime: () => Promise<DesktopLocalRuntime>;
  post: (message: unknown) => void;
}): (data: unknown) => Promise<boolean> {
  let runtimePromise: Promise<DesktopLocalRuntime> | undefined;
  const active = new Map<string, AbortController>();
  const runtime = () => runtimePromise ??= deps.createRuntime().catch(error => {
    // A failed construction (e.g. identity lookup) must not poison the
    // host for the rest of its lifetime; the next request retries.
    runtimePromise = undefined;
    throw error;
  });
  const postEvent = (requestId: string, event: DesktopLocalChatEvent) =>
    deps.post({ type: 'local-chat-event', requestId, event });
  const postError = (requestId: string, message: string) =>
    postEvent(requestId, { type: 'error', message });

  return async (data: unknown): Promise<boolean> => {
    if (!isDesktopLocalHostMessage(data)) return false;
    const message = data as { type?: unknown; requestId?: unknown };
    if (!validRequestId(message.requestId)) return true;
    const requestId = message.requestId;

    if (message.type === 'local-chat-cancel') {
      active.get(requestId)?.abort();
      return true;
    }
    if (message.type === 'local-status') {
      try {
        const status = (await runtime()).status();
        deps.post({ type: 'local-status-result', requestId, status });
      } catch (error) {
        deps.post({
          type: 'local-status-result',
          requestId,
          error: error instanceof Error ? error.message : 'Local runtime unavailable.',
        });
      }
      return true;
    }

    const { prompt, history: rawHistory, sessionId } = data as {
      prompt?: unknown; history?: unknown; sessionId?: unknown;
    };
    const history = parseHistory(rawHistory);
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_CHARS ||
        (rawHistory !== undefined && history === undefined) ||
        (sessionId !== undefined && !validRequestId(sessionId))) {
      postError(requestId, 'Invalid local chat request.');
      return true;
    }
    if (active.has(requestId)) {
      postError(requestId, 'A local chat request with this id is already in progress.');
      return true;
    }
    const controller = new AbortController();
    active.set(requestId, controller);
    let terminal = false;
    try {
      const local = await runtime();
      await local.runChat(
        { prompt, history, sessionId: sessionId as string | undefined },
        event => {
          if (event.type === 'completed' || event.type === 'error') terminal = true;
          postEvent(requestId, event);
        },
        controller.signal,
      );
    } catch (error) {
      // runChat already emitted its terminal error event; only failures
      // before it started (runtime construction) need one here.
      if (!terminal) {
        postError(requestId, error instanceof Error ? error.message : 'Local chat failed.');
      }
    } finally {
      active.delete(requestId);
    }
    return true;
  };
}
