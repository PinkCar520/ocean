import React from 'react';
import { Text } from 'ink';
import type { CompactionMetrics } from '../../llm/compaction.js';
import { cliColors } from '../design/tokens.js';

/** Reference calculateTokenWarningState / compactWarningState. The budget
 * is Ocean's actual auto-compact threshold, not the raw provider window.
 * Scale the reference 20K warning buffer down for small compatible models. */
export function calculateTokenWarningState(usage: number, budget: number) {
  const valid = Number.isFinite(usage) && usage >= 0 && Number.isFinite(budget) && budget > 0;
  const percentLeft = valid ? Math.max(0, Math.round((budget - usage) / budget * 100)) : 100;
  const warningBuffer = Math.min(20000, Math.floor(budget * 0.2));
  return { percentLeft, isAboveWarningThreshold: valid && usage >= budget - warningBuffer,
    isAboveAutoCompactThreshold: valid && usage >= budget };
}

export function ContextWarning({ metrics }: { metrics?: CompactionMetrics }) {
  // The next actual request supplies a fresh estimate. Do not show stale
  // warnings immediately after successful compaction.
  if (!metrics || metrics.strategy === 'summary' || metrics.strategy === 'microcompact') return null;
  const state = calculateTokenWarningState(metrics.afterTokens, metrics.budget);
  if (!state.isAboveWarningThreshold) return null;
  return <Text color={state.isAboveAutoCompactThreshold ? cliColors.danger : cliColors.warning}>
    {state.percentLeft}% estimated context left until auto-compact · /compact
  </Text>;
}
