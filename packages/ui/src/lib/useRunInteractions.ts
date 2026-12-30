'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { answerInquiry, createResponseGate, decideApproval, selectPlanReviewMode, interactionPath, latestRunEvent, responseKey, startInteractionRecovery,
  type InteractionApi, type RunApproval, type RunInquiry, type RunInteraction } from './run-interaction';

export function useRunInteractions({ sessionId, leafId, token, isLoading, data, client, onStreamFinished, enabled = true }: {
  sessionId: string | null; leafId: string | null; token: string | null; isLoading: boolean; enabled?: boolean;
  data: readonly unknown[]; client: InteractionApi; onStreamFinished: (sessionId: string) => Promise<void>;
}) {
  const path = interactionPath(sessionId, leafId);
  const scope = useMemo(() => ({ gate: createResponseGate(), modes: new Map<string,'manual'|'auto'|'bypass'>(), modePending:new Set<string>() }), [path, token, client]);
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; interaction: RunInteraction | null }>();
  const [, setRevision] = useState(0);
  const changed = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (!enabled || !path || !token || !sessionId || isLoading) return;
    return startInteractionRecovery(client, path, interaction => {
      if (interaction?.kind === 'inquiry' && interaction.data.interactionMode) {
        const key = responseKey('inquiry',interaction.data.runId,interaction.data.toolCallId);
        if (scope.modePending.has(key)) return;
        scope.modes.delete(interaction.data.runId);
      }
      setSnapshot({scope,interaction});
    }, () => onStreamFinished(sessionId));
  }, [enabled, path, token, sessionId, isLoading, client, scope, onStreamFinished]);
  const restored = snapshot?.scope === scope ? snapshot.interaction : null;
  const pendingApproval = !token ? null : isLoading
    ? latestRunEvent<RunApproval>(data, 'data-run-approval')
    : restored?.kind === 'approval' ? restored.data : null;
  const pendingInquiry = !token ? null : isLoading
    ? latestRunEvent<RunInquiry>(data, 'data-run-inquiry')
    : restored?.kind === 'inquiry' ? restored.data : null;
  const approvalKey = pendingApproval && responseKey('approval', pendingApproval.runId, pendingApproval.id);
  const inquiryKey = pendingInquiry && responseKey('inquiry', pendingInquiry.runId, pendingInquiry.toolCallId);
  const reviewMode = pendingInquiry?.planReview && pendingInquiry.interactionMode &&
    ((isLoading ? scope.modes.get(pendingInquiry.runId) : undefined) ?? pendingInquiry.interactionMode);
  const modeSaving = !!inquiryKey && scope.modePending.has(inquiryKey);
  return {
    pendingApproval, pendingInquiry, reviewMode, modeSaving,
    changeReviewMode: async (mode:'manual'|'auto'|'bypass') => {
      if (!pendingInquiry?.planReview || !pendingInquiry.interactionMode || !inquiryKey || scope.modePending.has(inquiryKey) ||
          ['sending','sent'].includes(scope.gate.state(inquiryKey) ?? '')) return;
      scope.modePending.add(inquiryKey); changed();
      try {
        const result = await selectPlanReviewMode(client,pendingInquiry,mode);
        scope.modes.set(pendingInquiry.runId,result.interactionMode);
        setSnapshot(previous => previous?.scope===scope && previous.interaction?.kind==='inquiry' &&
          previous.interaction.data.runId===pendingInquiry.runId && previous.interaction.data.toolCallId===pendingInquiry.toolCallId
          ? {scope,interaction:{kind:'inquiry',data:{...previous.interaction.data,interactionMode:result.interactionMode}}} : previous);
      } finally {scope.modePending.delete(inquiryKey); changed();}
    },
    approvalState: approvalKey ? scope.gate.state(approvalKey) : undefined,
    inquiryState: inquiryKey ? scope.gate.state(inquiryKey) : undefined,
    handleApprovalResponse: async (status: 'approved' | 'denied', approvalScope: 'once' | 'auto' | 'session' | 'persistent' = 'once', feedback?: string) => {
      if (pendingApproval && approvalKey) await scope.gate.submit(approvalKey, () => decideApproval(client, pendingApproval, status, approvalScope, feedback), changed);
    },
    submitInquiry: async (answers?: Record<string, string | string[]>) => {
      if (!pendingInquiry || !inquiryKey || scope.modePending.has(inquiryKey)) return;
      // Plan approval three-way choice carries the execution mode; the
      // mode endpoint must settle before the approval answer.
      const mode = answers?.mode;
      const rest = answers ? { ...answers } : undefined;
      if (rest) delete rest.mode;
      if (pendingInquiry.planReview && (mode === 'auto' || mode === 'manual' || mode === 'bypass')
          && pendingInquiry.interactionMode && mode !== reviewMode) {
        scope.modePending.add(inquiryKey); changed();
        try {
          const result = await selectPlanReviewMode(client, pendingInquiry, mode);
          scope.modes.set(pendingInquiry.runId, result.interactionMode);
        } finally { scope.modePending.delete(inquiryKey); changed(); }
      }
      await scope.gate.submit(inquiryKey, () => answerInquiry(client, pendingInquiry, rest), changed);
    },
  };
}
