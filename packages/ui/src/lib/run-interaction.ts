import type { UIInquiryStep } from '../types/ui-protocol';
import type { api } from './api-client';

export type RunApproval = { id: string; runId: string; toolName: string; args: Record<string, unknown>; expiresAt?: number; rulePattern?: string };
export type RunInquiry = { interactionMode?: 'manual' | 'auto' | 'bypass'; planReview?: { text: string; digest: string }; runId: string; toolCallId: string; description?: string; inquiries: UIInquiryStep[] };
export type RunInteraction = { kind: 'approval'; data: RunApproval } | { kind: 'inquiry'; data: RunInquiry };
export type InteractionApi = Pick<typeof api, 'get' | 'post'>;
export type ResponseState = 'sending' | 'sent' | 'error';

export function interactionPath(sessionId: string | null, leafId: string | null) {
  return sessionId ? '/api/chat/sessions/' + encodeURIComponent(sessionId) + '/pending-interaction' +
    (leafId ? '?leafId=' + encodeURIComponent(leafId) : '') : null;
}
export function latestRunEvent<T>(parts: readonly unknown[], type: string): T | null {
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part && typeof part === 'object' && 'type' in part && part.type === type) {
      return ('data' in part ? part.data : null) as T | null ?? null;
    }
  }
  return null;
}
export function responseKey(kind: 'approval' | 'inquiry', runId: string, id: string) {
  return JSON.stringify([kind, runId, id]);
}

// The gate changes synchronously before the first await; repeated clicks do
// not dispatch a second request. A failed request remains explicitly retryable.
export function createResponseGate() {
  const states = new Map<string, ResponseState>();
  return {
    state: (key: string) => states.get(key),
    async submit(key: string, send: () => Promise<unknown>, changed: () => void) {
      const current = states.get(key);
      if (current === 'sending' || current === 'sent') return;
      states.set(key, 'sending'); changed();
      try {
        await send();
        states.set(key, 'sent');
      } catch {
        states.set(key, 'error');
      }
      changed();
    },
  };
}
export function decideApproval(client: InteractionApi, approval: RunApproval, status: 'approved' | 'denied',
  scope: 'once' | 'auto' | 'session' | 'persistent' = 'once', feedback?: string) {
  return client.post('/api/runs/' + encodeURIComponent(approval.runId) + '/approvals/' + encodeURIComponent(approval.id) + '/decide', {
    decision: status === 'approved' ? 'approved' : 'rejected', scope,
    ...(feedback?.trim() ? { feedback: feedback.trim().slice(0, 2000) } : {}),
  });
}

/** Countdown clock for approval expiry (24h TTL reads as 23:59:12). */
export function formatApprovalCountdown(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}
export function answerInquiry(client: InteractionApi, inquiry: RunInquiry, answers?: Record<string, string | string[]>) {
  return client.post('/api/runs/' + encodeURIComponent(inquiry.runId) + '/inquiries/' + encodeURIComponent(inquiry.toolCallId) + '/answer',
    answers ? { status: 'answered', answers } : { status: 'dismissed' });
}

export function selectPlanReviewMode(client: InteractionApi, inquiry: RunInquiry, interactionMode: 'manual' | 'auto' | 'bypass') {
  return client.post<{interactionMode:'manual'|'auto'|'bypass'}>('/api/runs/' + encodeURIComponent(inquiry.runId) +
    '/inquiries/' + encodeURIComponent(inquiry.toolCallId) + '/mode', {interactionMode,digest:inquiry.planReview?.digest});
}

// Recovery is single-flight and scoped to one mounted session/leaf/account.
export function startInteractionRecovery(client: InteractionApi, path: string,
  onInteraction: (value: RunInteraction | null) => void, onFinished: () => Promise<void>) {
  let active = true;
  let runId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  async function refresh() {
    try {
      const result = await client.get<{ interaction: RunInteraction | null }>(path, options);
      if (!active) return;
      onInteraction(result.interaction);
      if (result.interaction) runId = result.interaction.data.runId;
      if (!runId) return;
      if (!result.interaction) {
        const run = await client.get<{ status: string }>('/api/runs/' + encodeURIComponent(runId) + '/status', options);
        if (!active) return;
        if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
          await onFinished();
          return;
        }
      }
      if (active) timer = setTimeout(refresh, 2500);
    } catch {
      if (active) timer = setTimeout(refresh, 5000);
    }
  }
  void refresh();
  return () => { active = false; controller.abort(); clearTimeout(timer); };
}
