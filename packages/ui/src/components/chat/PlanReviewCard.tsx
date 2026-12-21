'use client';

import { useState } from 'react';

export function PlanReviewCard({ plan, submit, t }: {
  plan: { text: string; digest: string };
  submit: (answers?: Record<string, string>) => Promise<void>;
  t: (key: string) => string;
}) {
  const [feedback, setFeedback] = useState('');
  const label = (key: string) => t('chat.plan_review.' + key);
  return <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm">
    <h3 className="font-semibold">{label('title')}</h3>
    <pre dir="auto" className="max-h-[21dvh] overflow-auto whitespace-pre-wrap break-words font-sans">{plan.text}</pre>
    <p className="text-xs text-muted-foreground">{label('scope')}</p>
    <textarea aria-label={label('feedback')} placeholder={label('feedback')} maxLength={2000}
      className="w-full rounded-md border border-border bg-transparent p-2" rows={2}
      value={feedback} onChange={event => setFeedback(event.target.value)} />
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-40"
        disabled={!!feedback.trim()} onClick={() => void submit({ decision: 'approve', digest: plan.digest, mode: 'auto' })}>{label('approve_auto')}</button>
      <button type="button" className="rounded-md border border-border px-3 py-2 disabled:opacity-40"
        disabled={!!feedback.trim()} onClick={() => void submit({ decision: 'approve', digest: plan.digest, mode: 'manual' })}>{label('approve_manual')}</button>
      <button type="button" className="rounded-md border border-destructive/50 px-3 py-2 text-destructive disabled:opacity-40"
        disabled={!!feedback.trim()} onClick={() => void submit({ decision: 'approve', digest: plan.digest, mode: 'bypass' })}>{label('approve_bypass')}</button>
      <button type="button" className="rounded-md border border-border px-3 py-2 disabled:opacity-40"
        disabled={!feedback.trim()} onClick={() => void submit({ decision: 'revise', digest: plan.digest, feedback: feedback.trim() })}>{label('revise')}</button>
      <button type="button" className="text-muted-foreground" onClick={() => void submit()}>{label('cancel')}</button>
    </div>
  </div>;
}
