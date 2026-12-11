export interface ContextBudgetOptions {
  contextWindow?: number;
  outputReserve?: number;
  toolReserve?: number;
  budget?: number;
  /** Only set from a verified model window or an explicit host configuration. */
  hardBudget?: number;
  autoCompactEnabled?: boolean;
}
export function contextBudget(options: ContextBudgetOptions): number {
  const window = options.contextWindow ?? 32768;
  const output = options.outputReserve ?? 4096;
  const tools = options.toolReserve ?? 4096;
  for (const value of [window, output, tools, options.budget ?? window]) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid context budget');
  }
  const budget = Math.min(options.budget ?? 24000, window - output - tools);
  if (budget < 512) throw new Error('Insufficient context budget after reservations');
  return budget;
}

/** Separate proactive maintenance from the last safe request threshold.
 * Unknown models retain their conservative application budget as a hard cap. */
export const MANUAL_COMPACT_HEADROOM = 3000;
export const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3;

export function knownModelBlockingLimit(options: Required<Pick<ContextBudgetOptions,
  'contextWindow' | 'outputReserve' | 'toolReserve' | 'budget'>>): number {
  return Math.max(options.budget, options.contextWindow - options.outputReserve -
    options.toolReserve - MANUAL_COMPACT_HEADROOM);
}

export interface AutoCompactPolicy {
  enabled: boolean;
  proactiveBudget: number;
  blockingBudget: number;
}

export function resolveAutoCompactPolicy(
  options: ContextBudgetOptions, env: NodeJS.ProcessEnv = process.env,
): AutoCompactPolicy {
  const proactiveBudget = contextBudget(options);
  const capacity = (options.contextWindow ?? 32768) -
    (options.outputReserve ?? 4096) - (options.toolReserve ?? 4096);
  const blockingBudget = options.hardBudget ?? proactiveBudget;
  if (!Number.isSafeInteger(blockingBudget) || blockingBudget < proactiveBudget || blockingBudget > capacity)
    throw new Error('Invalid context blocking budget');
  return {
    enabled: options.autoCompactEnabled ?? !/^(?:1|true)$/i.test(env.OCEAN_DISABLE_AUTO_COMPACT ?? ''),
    proactiveBudget, blockingBudget,
  };
}

export function calculateTokenWarningState(usage: number, budget: number, blockingBudget = budget, enabled = true) {
  const valid = Number.isFinite(usage) && usage >= 0 && Number.isFinite(budget) && budget > 0;
  const threshold = enabled ? budget : blockingBudget;
  const percentLeft = valid ? Math.max(0, Math.round((threshold - usage) / threshold * 100)) : 100;
  // Preserve the UI's small-model scaling; use the reference 20K buffer at scale.
  const warningBuffer = Math.min(20000, Math.floor(threshold * 0.2));
  return {
    percentLeft,
    isAboveWarningThreshold: valid && usage >= threshold - warningBuffer,
    isAboveErrorThreshold: valid && usage >= threshold - warningBuffer,
    isAboveAutoCompactThreshold: valid && enabled && usage >= budget,
    isAtBlockingLimit: valid && usage >= blockingBudget,
  };
}

/** Scope-specific circuit breaker. Manual recovery bypasses it; successful
 * committed compaction resets only the compacting scope. Bound process memory. */
export class AutoCompactFailureTracker {
  private readonly counts = new Map<string, number>();
  isBlocked(scope: string): boolean {
    return (this.counts.get(scope) ?? 0) >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES;
  }
  recordFailure(scope: string): void {
    if (this.counts.size >= 128 && !this.counts.has(scope)) {
      const oldest = this.counts.keys().next().value;
      if (oldest !== undefined) this.counts.delete(oldest);
    }
    this.counts.set(scope, (this.counts.get(scope) ?? 0) + 1);
  }
  reset(scope: string): void { this.counts.delete(scope); }
}
