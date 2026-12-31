'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UI_LAYER } from '@ocean/ui/components/ui/layers';
import { ApprovalCard } from '@ocean/ui/components/ApprovalCard';
import { formatApprovalCountdown } from '@ocean/ui/lib/run-interaction';

interface PendingApproval {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  source: string;
  sessionId?: string | null;
  scope?: string;
  createdAt: string;
  expiresAt?: string | null;
}

/**
 * External approval panel: approvals raised by a local CLI execution are
 * decided here with the same approval card as chat sessions. This entry
 * can only honor allow-once and the exact session grant; the other scopes
 * are shown unavailable with the reason instead of pretending to apply.
 */
export function ApprovalPanel() {
  const { t } = useTranslation();
  const [pending, setPending] = useState<PendingApproval[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/approvals/pending', {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as PendingApproval[];
      setPending(Array.isArray(data) ? data : []);
    } catch {
      /* transient gateway unavailability; retry next round */
    }
  }, []);

  useEffect(() => {
    void refresh();
    timer.current = setInterval(() => { void refresh(); }, 3000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [refresh]);

  const decide = useCallback(
    async (
      id: string,
      decision: 'approved' | 'rejected',
      scope: 'once' | 'session' = 'once',
      feedback?: string,
    ) => {
      setBusy(id);
      setError(null);
      try {
        const res = await fetch(`/api/approvals/${id}/decide`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            decision,
            ...(scope === 'session' ? { scope } : {}),
            ...(feedback?.trim()
              ? { feedback: feedback.trim().slice(0, 2000) } : {}),
          }),
        });
        if (!res.ok) setError(t('chat.run_approval.error'));
        await refresh();
      } catch {
        setError(t('chat.run_approval.error'));
      } finally {
        setBusy(null);
      }
    },
    [refresh, t],
  );

  if (pending.length === 0) return null;

  return (
    <div className={`fixed bottom-6 right-6 ${UI_LAYER.popover} flex w-[min(26rem,calc(100vw-3rem))] flex-col gap-3`}>
      {error && (
        <div role="alert" className="rounded-lg border border-status-danger-tint/40 bg-card px-3 py-2 text-xs text-status-danger">
          {error}
        </div>
      )}
      {pending.map((approval) => (
        <ApprovalCard
          key={approval.id}
          requestId={approval.id}
          toolName={approval.toolName}
          args={approval.args}
          status="pending"
          submitting={busy === approval.id}
          scopeUnavailableReason={{
            auto: t('approval.scope.entry_unavailable'),
            persistent: t('approval.scope.entry_unavailable'),
            ...(approval.sessionId
              ? {}
              : { session: t('approval.scope.entry_unavailable') }),
          }}
          expiresAt={approval.expiresAt
            ? Date.parse(approval.expiresAt) : undefined}
          expiredLabel={t('chat.run_approval.expired')}
          countdownLabel={(seconds) => t('chat.run_approval.countdown', { time: formatApprovalCountdown(seconds) })}
          onApprove={(note) => void decide(approval.id, 'approved', 'once', note)}
          onApproveAlways={(scope, note) => {
            if (scope === 'session') {
              void decide(approval.id, 'approved', 'session', note);
            }
          }}
          onReject={(feedback) => void decide(approval.id, 'rejected', 'once', feedback)}
          className="mt-0 max-w-none"
        />
      ))}
    </div>
  );
}
