'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { answerInquiry, createResponseGate, decideApproval, interactionPath, latestRunEvent, responseKey, startInteractionRecovery,
  type InteractionApi, type RunApproval, type RunInquiry, type RunInteraction } from './run-interaction';

export function useRunInteractions({ sessionId, leafId, token, isLoading, data, client, onStreamFinished }: {
  sessionId: string | null; leafId: string | null; token: string | null; isLoading: boolean;
  data: readonly unknown[]; client: InteractionApi; onStreamFinished: (sessionId: string) => Promise<void>;
}) {
  const path = interactionPath(sessionId, leafId);
  const scope = useMemo(() => ({ gate: createResponseGate() }), [path, token, client]);
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; interaction: RunInteraction | null }>();
  const [, setRevision] = useState(0);
  const changed = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (!path || !token || !sessionId || isLoading) return;
    return startInteractionRecovery(client, path, interaction => setSnapshot({ scope, interaction }), () => onStreamFinished(sessionId));
  }, [path, token, sessionId, isLoading, client, scope, onStreamFinished]);
  const restored = snapshot?.scope === scope ? snapshot.interaction : null;
  const pendingApproval = !token ? null : isLoading
    ? latestRunEvent<RunApproval>(data, 'data-run-approval')
    : restored?.kind === 'approval' ? restored.data : null;
  const pendingInquiry = !token ? null : isLoading
    ? latestRunEvent<RunInquiry>(data, 'data-run-inquiry')
    : restored?.kind === 'inquiry' ? restored.data : null;
  const approvalKey = pendingApproval && responseKey('approval', pendingApproval.runId, pendingApproval.id);
  const inquiryKey = pendingInquiry && responseKey('inquiry', pendingInquiry.runId, pendingInquiry.toolCallId);
  return {
    pendingApproval, pendingInquiry,
    approvalState: approvalKey ? scope.gate.state(approvalKey) : undefined,
    inquiryState: inquiryKey ? scope.gate.state(inquiryKey) : undefined,
    handleApprovalResponse: async (status: 'approved' | 'denied') => {
      if (pendingApproval && approvalKey) await scope.gate.submit(approvalKey, () => decideApproval(client, pendingApproval, status), changed);
    },
    submitInquiry: async (answers?: Record<string, string | string[]>) => {
      if (pendingInquiry && inquiryKey) await scope.gate.submit(inquiryKey, () => answerInquiry(client, pendingInquiry, answers), changed);
    },
  };
}
