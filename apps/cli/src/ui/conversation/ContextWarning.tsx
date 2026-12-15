import React from 'react';
import { Text } from 'ink';
import type { CompactionMetrics } from '../../llm/compaction.js';
import { cliColors } from '../design/tokens.js';

/** Reference calculateTokenWarningState / compactWarningState. The budget
 * is Ocean's actual auto-compact threshold, not the raw provider window.
 * Scale the reference 20K warning buffer down for small compatible models. */
export { calculateTokenWarningState } from '../../llm/autoCompact.js';
import { calculateTokenWarningState } from '../../llm/autoCompact.js';

export function ContextWarning({ metrics }: { metrics?: CompactionMetrics }) {
  // The next actual request supplies a fresh estimate. Do not show stale
  // warnings immediately after successful compaction.
  if (!metrics || metrics.strategy === 'summary' || metrics.strategy === 'microcompact') return null;
  const state = calculateTokenWarningState(metrics.afterTokens, metrics.budget, metrics.blockingBudget, metrics.autoCompactEnabled);
  if (!state.isAboveWarningThreshold) return null;
  return <Text color={state.isAtBlockingLimit || state.isAboveAutoCompactThreshold ? cliColors.danger : cliColors.warning}>
    {state.percentLeft}% estimated context left {metrics.autoCompactEnabled === false ? 'until blocking limit' : 'until auto-compact'} · /compact
  </Text>;
}
