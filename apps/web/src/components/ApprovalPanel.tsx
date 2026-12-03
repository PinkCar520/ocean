'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { UI_LAYER } from '@ocean/ui/components/ui/layers';
import { CHAT_OVERLAY_SURFACE } from '@ocean/ui/components/ui/overlay-styles';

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
 * 对话窗口审批面板（对齐 Codex/Claude：CLI 负责执行，审批弹在对话窗口）。
 *
 * 轮询 /api/approvals/pending（cookie 认证），有 CLI 本地执行触发的待审批时
 * 右下角弹出审批卡片，批准/拒绝走 /api/approvals/:id/decide。
 */
export function ApprovalPanel() {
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
      /* 网关瞬时不可用，下一轮再试 */
    }
  }, []);

  useEffect(() => {
    void refresh();
    timer.current = setInterval(refresh, 3000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [refresh]);

  const decide = useCallback(
    async (id: string, decision: 'approved' | 'rejected', scope: 'once' | 'session' = 'once') => {
      setBusy(id);
      setError(null);
      try {
        const res = await fetch(`/api/approvals/${id}/decide`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision, ...(scope === 'session' ? { scope } : {}) }),
        });
        if (!res.ok) {
          setError(`决策失败（HTTP ${res.status}）`);
        }
        await refresh();
      } catch (e) {
        setError(`决策失败：${e instanceof Error ? e.message : '网络错误'}`);
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  if (pending.length === 0) return null;

  const summary = (args: Record<string, unknown> | undefined) => {
    if (!args) return '';
    const text = JSON.stringify(args);
    return text.length > 120 ? `${text.slice(0, 117)}…` : text;
  };

  return (
    <div className={`fixed bottom-6 right-6 ${UI_LAYER.popover} flex w-80 flex-col gap-3`}>
      {error && (
        <div className="rounded-lg border border-status-danger-tint/40 bg-card px-3 py-2 text-xs text-status-danger">
          {error}
        </div>
      )}
      {pending.map((a) => (
        <div
          key={a.id}
          className={`${CHAT_OVERLAY_SURFACE} border p-4`}
        >
          <div className="flex items-center gap-2">
            <span className="inline-flex h-2 w-2 rounded-full bg-status-warning-tint" />
            <span className="text-sm font-semibold text-status-warning">
              待批准：{a.toolName}
            </span>
          </div>
          <div className="mt-2 max-h-24 overflow-y-auto rounded bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">
            {summary(a.args)}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              onClick={() => decide(a.id, 'approved')}
              disabled={busy === a.id}
              className="flex-1 rounded-lg bg-status-success-action px-3 py-1.5 text-sm font-medium text-white transition hover:bg-status-success-action/90 disabled:opacity-50"
            >
              批准
            </button>
            {a.sessionId && (
              <button
                onClick={() => decide(a.id, 'approved', 'session')}
                disabled={busy === a.id}
                className="flex-1 rounded-lg border border-status-success-tint/60 px-3 py-1.5 text-sm font-medium text-status-success transition hover:bg-status-success-tint/20 disabled:opacity-50"
              >
                本会话允许
              </button>
            )}
            <button
              onClick={() => decide(a.id, 'rejected')}
              disabled={busy === a.id}
              className="flex-1 rounded-lg bg-status-danger-action px-3 py-1.5 text-sm font-medium text-white transition hover:bg-status-danger-action/90 disabled:opacity-50"
            >
              拒绝
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
