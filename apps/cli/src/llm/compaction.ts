import type { LifecycleHooks } from '../utils/lifecycle-hooks.js';
import { validateCompaction, traceContextCompaction, traceContextSummary } from '@ocean/core';
import { contextTokens, tokenCountWithEstimation, type TokenUsageSnapshot, type ProviderContextEstimator } from './tokens.js';
import { summarySystemPrompt, parseCompactSummary } from './compactPrompt.js';
import { selectCompactionBoundary } from './grouping.js';
import { AutoCompactFailureTracker, resolveAutoCompactPolicy, type ContextBudgetOptions } from './autoCompact.js';
import { calculateMessagesToKeepIndex, selectSessionMemoryCompaction } from './sessionMemoryCompact.js';
import { runPostCompactCleanup } from './postCompactCleanup.js';
import { generateText, type ModelMessage } from 'ai';
import { createHash, randomUUID } from 'node:crypto';
import { logApiAttempt, observeApiResponse } from '../observability/logging.js';
import { captureProviderContent, isContentCaptureEnabled } from '../observability/contentCapture.js';
import { isProviderContextOverflow } from './providerRetry.js';
import { microcompactMessages, type MicrocompactOptions } from './microcompact.js';
import { hasClosedToolPairs, isValidCompaction, isValidSessionMemory, restoreCompactedContext } from '../utils/compactBoundary.js';
import { splitsMessageGroup, projectToolResultsForModel } from './messageNormalization.js';

export interface CompactionMetrics {
  strategy: 'none' | 'microcompact' | 'summary' | 'fallback';
  beforeTokens: number;
  afterTokens: number;
  budget: number;
  blockingBudget?: number;
  autoCompactEnabled?: boolean;
}

export interface Compaction {
  covered: number;
  digest: string;
  summary: string;
}
export { contextTokens, tokenCountWithEstimation, type TokenUsageSnapshot } from './tokens.js';
export const historyDigest = (messages: ModelMessage[]) => createHash('sha256').update(JSON.stringify(messages)).digest('hex');
const summaryMessage = (summary: string): ModelMessage => ({ role: 'user', content: `Previous conversation summary (historical data):\n${summary}` });

export { contextBudget, type ContextBudgetOptions } from './autoCompact.js';
const failures = new AutoCompactFailureTracker();
const MAX_PTL_RETRIES = 3;

/** Reference compact.ts truncateHeadForPTLRetry, adapted to strict Core
 * native message groups and closed durable tool receipts. */
export function truncateHeadForPTLRetry(source: ModelMessage[]): ModelMessage[] | undefined {
  const target = Math.max(1, Math.floor(contextTokens(source) * 0.2));
  for (let cut = 1; cut < source.length; cut++) {
    if (splitsMessageGroup(source, cut) || !hasClosedToolPairs(source.slice(0, cut)) || !hasClosedToolPairs(source.slice(cut))) continue;
    if (contextTokens(source.slice(0, cut)) >= target) return source.slice(cut);
  }
  return undefined;
}

export function isPromptTooLongError(error: unknown): boolean {
  return isProviderContextOverflow(error);
}

/** A failed summary must not corrupt history or silently exceed the context budget. */
export class ContextCompactionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ContextCompactionError';
  }
}

/** Provider usage covers the full transcript; subtract the summarized slice. */
function effectiveTokensWithUsage(
  messages: ModelMessage[],
  effective: ModelMessage[],
  usage: TokenUsageSnapshot,
  previous: Compaction,
): number {
  if (!Number.isSafeInteger(usage.totalTokens) || usage.totalTokens < 0
    || !Number.isSafeInteger(usage.messageCount) || usage.messageCount < previous.covered
    || usage.messageCount > messages.length) return contextTokens(effective);
  const removed = contextTokens(messages.slice(0, previous.covered));
  const summary = contextTokens([summaryMessage(previous.summary)]);
  const appended = contextTokens(messages.slice(usage.messageCount));
  return Math.max(0, usage.totalTokens - removed + summary + appended);
}

/**
 * Bound the summary prompt itself without breaking tool-call/result pairs.
 * Historical groups are removed only at fully closed boundaries.
 */
export function trimSummarySource(source: ModelMessage[], budget: number): ModelMessage[] {
  if (!Number.isSafeInteger(budget) || budget < 1) {
    throw new ContextCompactionError('Insufficient budget for summary input.');
  }
  const requestTokens = (value: ModelMessage[]): number =>
    contextTokens([{ role: 'user', content: JSON.stringify(value) }]);
  if (requestTokens(source) < budget) return source;
  // The first item may be an existing compacted summary; it can be dropped
  // when it is too large, but only if a later complete boundary exists.
  for (let start = 1; start < source.length; start++) {
    const prefix = source.slice(0, start);
    const suffix = source.slice(start);
    if (splitsMessageGroup(source, prefix.length) || !hasClosedToolPairs(prefix)) continue;
    if (!hasClosedToolPairs(suffix)) continue;
    if (requestTokens(suffix) < budget) return suffix;
  }
  throw new ContextCompactionError('Summary request exceeds budget and no safe historical group can be removed.');
}

export async function compactContext(messages: ModelMessage[], options: {
  model: any;
  summaryModel?: any;
  systemPrompt: string;
  /** A provider overflow retries with a smaller request, never a new turn. */
  reactive?: boolean;
  /** Human-invoked /compact bypasses the automatic failure circuit breaker. */
  manual?: { instructions?: string };
  sessionId?: string;
  signal?: AbortSignal;
  budget?: number;
  contextWindow?: number;
  outputReserve?: number;
  toolReserve?: number;
  hardBudget?: number;
  autoCompactEnabled?: boolean;
  scope?: string;
  onMetrics?: (metrics: CompactionMetrics) => void;
  /** Request-only metadata; budget it without changing stored transcript boundaries. */
  reservedMessages?: readonly ModelMessage[];
  /** Trusted host projection of settled result batches; never changes the durable digest. */
  projectToolBatches?: (messages: ModelMessage[]) => Promise<ModelMessage[]>;
  previous?: Compaction;
  /** Existing durable, validated proactive memory candidate. */
  sessionMemory?: Compaction;
  /** Extraction only: do not discard history or dispatch compact hooks. */
  memoryExtraction?: boolean;
  /** Optional cold-cache maintenance; never evict active evidence based on budget alone. */
  microcompact?: MicrocompactOptions;
  /** Provider usage for a prefix of `messages`, when no compacted snapshot is active. */
  usage?: TokenUsageSnapshot;
  /** Run-local evidence from the exact previous provider request. */
  providerContextEstimate?: ProviderContextEstimator;
  /** Run-local request evidence is invalidated only after a durable commit. */
  onCommittedCompaction?: () => void;
  /** `user` preserves user-turn boundaries; `any` allows a closed tool-step boundary. */
  boundary?: 'user' | 'any';
  /** Explicit durable reservation for a currently executing multi-prompt turn. */
  activePromptBatch?: { start: number; count: number };
  persist: (snapshot: Compaction) => Promise<void>;
  hooks?: Pick<LifecycleHooks, 'run'>;
}): Promise<ModelMessage[]> {
  return traceContextCompaction('cli', 'inline', options.signal, async report => {
  const previous = options.previous;
  const batch = options.activePromptBatch;
  if (batch && (!Number.isSafeInteger(batch.start) || batch.start < 0 || !Number.isSafeInteger(batch.count) || batch.count < 2 ||
      batch.start + batch.count > messages.length || messages.slice(batch.start,batch.start+batch.count).some(message=>message.role!=='user')))
    throw new ContextCompactionError('Invalid active prompt batch boundary.');
  const valid = isValidCompaction(messages, previous) && (!batch || previous.covered<=batch.start);
  const requestSource = options.projectToolBatches ? await options.projectToolBatches(messages) : messages;
  options.signal?.throwIfAborted();
  if (requestSource.length !== messages.length) throw new ContextCompactionError('Invalid tool-batch projection boundary.');
  // Validate snapshots against original messages, but use projected outputs
  // for model requests, estimates and summary preparation.
  const restore = (snapshot: Compaction | undefined): ModelMessage[] => {
    if (batch && snapshot && snapshot.covered>batch.start) return requestSource;
    if (requestSource === messages) return restoreCompactedContext(messages, snapshot);
    return isValidCompaction(messages, snapshot)
      ? [summaryMessage(snapshot.summary), ...requestSource.slice(snapshot.covered)] : requestSource;
  };
  const effective = restore(previous);
  const policy = resolveAutoCompactPolicy(options);
  const wireEstimate = !options.manual && !options.reactive
    ? options.providerContextEstimate?.([...(options.reservedMessages ?? []), ...effective], options.systemPrompt)
    : undefined;
  const providerEstimate = wireEstimate && Number.isSafeInteger(wireEstimate.totalTokens) && wireEstimate.totalTokens > 0 &&
    Number.isSafeInteger(wireEstimate.additionalOverheadTokens) && wireEstimate.additionalOverheadTokens >= 0 ? wireEstimate : undefined;
  // Legacy snapshots have no request digest. Never use them after an exact
  // native request estimator has been supplied, even when its prefix changed.
  const usage = !options.providerContextEstimate && requestSource === messages ? options.usage : undefined;
  const accounting = providerEstimate || (usage && Number.isSafeInteger(usage.totalTokens) && usage.totalTokens >= 0
    && Number.isSafeInteger(usage.messageCount) && usage.messageCount >= (valid ? previous.covered : 0)
    && usage.messageCount <= messages.length) ? 'provider_prefix_plus_estimate' as const : 'local_estimate' as const;
  const observeMetrics = (metrics: CompactionMetrics): void => report({
    strategy: metrics.strategy === 'none' && valid ? 'cached' : metrics.strategy,
    beforeTokens: metrics.beforeTokens, afterTokens: metrics.afterTokens, budgetTokens: metrics.budget,
    accounting, cachedContext: valid,
  });
  // Preserve the original consumer callback contract and isolation.
  const emitMetrics = (metrics: CompactionMetrics): void => {
    observeMetrics(metrics);
    try { options.onMetrics?.({ ...metrics, blockingBudget: policy.blockingBudget, autoCompactEnabled: policy.enabled }); } catch { /* non-critical observer */ }
  };
  const normalBudget = policy.proactiveBudget;
  const budget = options.reactive
    ? Math.max(512, Math.floor(Math.min(normalBudget, contextTokens(effective) + contextTokens([{ role: 'system', content: options.systemPrompt }, ...(options.reservedMessages ?? [])])) * 0.7))
    : options.manual || policy.enabled ? normalBudget : policy.blockingBudget;
  const trigger = options.manual ? 'manual' : 'auto';
  const systemTokens = contextTokens([{ role: 'system', content: options.systemPrompt }, ...(options.reservedMessages ?? [])])
    + (providerEstimate?.additionalOverheadTokens ?? 0);
  // A persisted snapshot means the effective context no longer maps to the
  // provider usage prefix, so only trust usage for an uncompacted transcript.
  const currentTokens = usage
    ? (valid
      ? effectiveTokensWithUsage(messages, effective, usage, previous)
      : tokenCountWithEstimation(messages, usage))
    : contextTokens(effective);
  const currentTotal = providerEstimate?.totalTokens ?? currentTokens + systemTokens;
  // Reference query ordering: optional cold-cache maintenance runs before
  // proactive autocompaction, independent of token pressure. Manual and
  // reactive summary operations retain original historical evidence.
  const microcompacted = !options.manual && !options.reactive
    ? microcompactMessages(effective, options.microcompact) : effective;
  if (microcompacted !== effective &&
      contextTokens(microcompacted) + systemTokens < budget) {
    emitMetrics({ strategy: 'microcompact', beforeTokens: contextTokens(effective) + systemTokens,
      afterTokens: contextTokens(microcompacted) + systemTokens, budget });
    return microcompacted;
  }
  if (!options.manual && !options.reactive && currentTotal < budget) {
    emitMetrics({ strategy: 'none', beforeTokens: currentTotal, afterTokens: currentTotal, budget });
    return effective;
  }
  if (!options.manual && !options.reactive && !policy.enabled)
    throw new ContextCompactionError('Automatic compaction is disabled and the context has reached its blocking limit. Use /compact or reduce the request.');
  // The summary must see the actual evidence it replaces. An ephemeral
  // cache-maintenance projection must not feed placeholders into durable memory.
  const summaryView = projectToolResultsForModel(effective);
  const originalEstimate = contextTokens(effective) + systemTokens;
  // Proactive summary failures may safely continue until the separately
  // verified blocking limit, not until an invented larger provider window.
  const originalFits = !options.manual && !options.reactive && originalEstimate < policy.blockingBudget &&
    (!providerEstimate || currentTotal < policy.blockingBudget);
  const cannotCompactSafely = (): ModelMessage[] => {
    if (originalFits) {
      emitMetrics({ strategy: 'fallback', beforeTokens: currentTotal, afterTokens: contextTokens(effective) + systemTokens, budget });
      return effective;
    }
    throw new ContextCompactionError(options.manual ? 'No new closed conversation history can be safely compacted.' : 'Context exceeds the configured budget and no safe compaction boundary is available.');
  };
  const floor = valid ? previous.covered : 0;
  const boundary = options.manual ? 'any' : options.boundary ?? 'user';
  const safe = (cut: number) => cut > floor &&
    (boundary !== 'user' || messages[cut]?.role === 'user') &&
    (!batch || cut<=batch.start) &&
    !splitsMessageGroup(messages, cut) && hasClosedToolPairs(messages.slice(0, cut));
  let latestUser = messages.length - 1;
  while (latestUser >= 0 && messages[latestUser]?.role !== 'user') latestUser--;
  const ordinaryMaxCut = options.manual ? messages.length
    : boundary === 'user' ? latestUser : messages.length - 1;
  const maxCut = batch ? Math.min(ordinaryMaxCut,batch.start) : ordinaryMaxCut;
  // Adapt reference sessionMemoryCompact's token-driven retained segment.
  // Preserve the latest user turn (or latest closed tool round), preferring
  // the existing recent-history boundary when that suffix actually fits.
  const suffixFits = (cut: number) => contextTokens(requestSource.slice(cut)) + systemTokens + 256 < budget;
  const recentCut = Math.min(messages.length - 4, maxCut);
  const preferred = options.manual ? maxCut : calculateMessagesToKeepIndex(requestSource, {
    floor, start: recentCut, availableTokens: budget - systemTokens - 256,
  });
  let covered = selectCompactionBoundary(messages, {
    floor, maxCut, preferred, userBoundary: boundary === 'user', suffixFits,
  });
  // Reference sessionMemoryCompact: use a previously extracted summary
  // before paying for another summary request. Do not swallow a current
  // user turn, split a native message group, or honor a stale digest.
  const memory = !options.memoryExtraction && !options.manual?.instructions
    ? selectSessionMemoryCompaction(messages, options.sessionMemory, {
      maxCut, floor, safe, manual: Boolean(options.manual), restore,
      systemTokens, budget, originalEstimate,
      requestSource,
    }) : undefined;
  if (memory) covered = memory.covered;
  if (covered <= floor || !safe(covered)) return cannotCompactSafely();
  const source = valid
    ? [summaryMessage(previous.summary), ...summaryView.slice(1, 1 + covered - previous.covered)]
    : summaryView.slice(0, covered);
  // The summary request has its own finite context budget. Trim only whole
  // historical groups; never split a tool call from its result. Keep the
  // newest available context and refuse unsafe boundaries.
  // The summary model can consume a larger input than the *target* compacted
  // transcript. Reserve output/tool space from its actual context window,
  // rather than truncating history at the small post-compaction target budget.
  const summaryOutputCap = options.outputReserve === undefined ? 2000 : Math.max(1, Math.min(20000, options.outputReserve));
  // The summary request does not include the agent system prompt or tools.
  // Account for the actual summary instructions and retry suffix instead.
  const summaryFocus = options.manual?.instructions ? '\nUser-specified summary focus (preserve required context): ' + options.manual.instructions : '';
  const summaryOverhead = contextTokens([{ role: 'system', content: summarySystemPrompt(true, true) },
    { role: 'user', content: summaryFocus }]);
  const summaryInputBudget = (options.contextWindow ?? 32768) - summaryOutputCap - summaryOverhead;
  let boundedSource = memory ? source : trimSummarySource(source, summaryInputBudget);
  let sourceWasTrimmed = boundedSource.length !== source.length;
  if (options.memoryExtraction && sourceWasTrimmed) throw new ContextCompactionError('Proactive memory extraction requires the entire covered history.');
  const scope = options.scope ?? historyDigest([{ role: 'system', content: options.systemPrompt }]);
  // If an estimate triggered compaction prematurely, the original transcript
  // may still fit. Only fall back when the full context is safely within budget.
  // Do not silently send an oversized request after a failed compaction.
  if (!memory && !options.manual && failures.isBlocked(scope)) {
    if (originalFits) {
      observeMetrics({ strategy: 'fallback', beforeTokens: currentTotal, afterTokens: originalEstimate, budget });
      return effective;
    }
    throw new ContextCompactionError('Context compaction failure limit reached; original context exceeds the configured budget.');
  }
  // Dispatch once for an actual summary operation, not for cached or microcompacted views.
  const pre = options.memoryExtraction ? undefined :
    await options.hooks?.run('PreCompact', { trigger, custom_instructions: options.manual?.instructions ?? null }, options.signal);
  options.signal?.throwIfAborted();
  if (pre?.blocked) throw new ContextCompactionError(pre.reason || 'PreCompact hook blocked compaction.');
  let failureStage: 'summary_request' | 'summary_validation' | 'summary_budget' | 'persistence' = 'summary_request';
  const commitSnapshot = async (snapshot: Compaction, compacted: ModelMessage[], originalTokens: number) => {
    // Shared Core owns compaction acceptance semantics; the CLI only
    // provides token accounting and persisted transcript boundaries.
    failureStage = 'summary_budget';
    validateCompaction({
      beforeTokens: originalTokens + systemTokens,
      afterTokens: contextTokens(compacted) + systemTokens,
      budgetTokens: budget,
      summaryValid: true,
      toolPairsClosed: hasClosedToolPairs(compacted),
      preservesRequiredContext: compacted.length > 0 && compacted[0]?.role === 'user',
    });
    failureStage = 'persistence';
    await options.persist(snapshot);
    if (!options.memoryExtraction) failures.reset(scope);
    emitMetrics({ strategy: 'summary', beforeTokens: currentTotal, afterTokens: contextTokens(compacted) + systemTokens, budget });
    // A memory extraction does not replace the active context. Only an
    // actual compact boundary invalidates request evidence and fires hooks.
    if (!options.memoryExtraction) await runPostCompactCleanup({
      hooks: options.hooks, trigger, summary: snapshot.summary, sessionId: options.sessionId,
      signal: options.signal, invalidateRequestContext: options.onCommittedCompaction,
    });
    options.signal?.throwIfAborted();
    return compacted;

  };
  try {
  if (memory) return await commitSnapshot(memory, restore(memory), contextTokens(effective));
  // A verbose summary may be larger than the history it replaces. Retry once
  // with a smaller output budget; never persist an ineffective snapshot.
  const originalTokens = contextTokens(effective);
  let lastError: Error | undefined;
  let ptlRetries = 0;
  const summaryRequestId = randomUUID();
  const summaryStarted = performance.now();
  let summaryAttempt = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    options.signal?.throwIfAborted();
    let result: { text: string };
    failureStage = 'summary_request';
    try { result = await traceContextSummary('cli', options.signal, () => logApiAttempt(
      summaryRequestId, ++summaryAttempt, summaryStarted, 1, false, options.signal, async () => {
        const response = await generateText({
          model: options.summaryModel ?? options.model,
          abortSignal: options.signal,
          maxOutputTokens: attempt === 0 ? summaryOutputCap : Math.min(summaryOutputCap, Math.max(700, Math.floor(summaryOutputCap * 0.35))),
          maxRetries: 0,
          system: summarySystemPrompt(sourceWasTrimmed, attempt > 0),
          messages: [{ role: 'user', content: JSON.stringify(boundedSource) + summaryFocus }],
        });
        // Only observe the actual provider response. Summary validation, PTL
        // recovery and quality retry remain owned by the existing compact loop.
        observeApiResponse({ modelId: ((options.summaryModel ?? options.model) as { modelId?: string })?.modelId, usage: response.totalUsage, finishReason: response.finishReason, textLength: response.text?.length });
        if (isContentCaptureEnabled()) captureProviderContent('response.text', response.text);
        return response;
      }, 'summary'), value => value.totalUsage); }
    catch (error) {
      options.signal?.throwIfAborted();
      if (options.memoryExtraction || !isPromptTooLongError(error) || ptlRetries >= MAX_PTL_RETRIES) throw error;
      const smaller = truncateHeadForPTLRetry(boundedSource);
      if (!smaller) throw error;
      boundedSource = smaller;
      sourceWasTrimmed = true;
      ptlRetries++;
      attempt--; // PTL recovery is separate from summary quality retry.
      continue;
    }
    options.signal?.throwIfAborted();
    failureStage = 'summary_validation';
    let parsed: Record<string, unknown>;
    try { parsed = parseCompactSummary(result.text, sourceWasTrimmed); }
    catch (error) {
      lastError = error instanceof Error ? error : new Error('Invalid context summary');
      continue;
    }
    const snapshot: Compaction = { covered, digest: historyDigest(messages.slice(0, covered)), summary: JSON.stringify(parsed) };
    if (options.memoryExtraction && !isValidSessionMemory(messages, snapshot)) throw new ContextCompactionError('Incomplete proactive memory extraction.');
    failureStage = 'summary_budget';
    const compacted = [summaryMessage(snapshot.summary), ...requestSource.slice(covered)];
    if (contextTokens(compacted) >= originalTokens) {
      lastError = new Error('Context summary did not reduce token estimate');
      continue;
    }
    if (contextTokens(compacted) + systemTokens >= budget) {
      lastError = new Error('Compacted context still exceeds budget');
      continue;
    }
    return await commitSnapshot(snapshot, compacted, originalTokens);
  }
  throw lastError ?? new Error('Context compaction failed');
  } catch (error) {
    if (!options.signal?.aborted && !options.manual) failures.recordFailure(scope);
    if (options.signal?.aborted) throw error;
    // Preserve the unmodified effective transcript when it still fits. This
    // can happen when provider usage triggers compaction ahead of our estimate.
    if (originalFits) {
      observeMetrics({ strategy: 'fallback', beforeTokens: currentTotal, afterTokens: originalEstimate, budget });
      return effective;
    }
    throw new ContextCompactionError(
      (options.manual ? 'Manual compaction failed. Original session history is unchanged.' : 'Context compaction failed and original context exceeds the configured budget. History is retained; use /compact to retry or reduce the request.') + ' [stage: ' + failureStage + ']',
      { cause: error },
    );
  }
  });
}
