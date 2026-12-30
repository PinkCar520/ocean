'use client';

import { PlanReviewCard } from './PlanReviewCard';
import { ApprovalCard } from '../ApprovalCard';
import { InquiryWizardCard } from '../InquiryWizardCard';
import type { useRunInteractions } from '../../lib/useRunInteractions';
import { formatApprovalCountdown } from '../../lib/run-interaction';

export function RunInteractionPanel({ interaction, t, onPermissionModeChange }: {
  interaction: ReturnType<typeof useRunInteractions>;
  t: (key: string, options?: any) => string;
  /** Reflect an approve-and-switch-to-auto decision in the composer. */
  onPermissionModeChange?: (mode: 'auto') => void;
}) {
  const { pendingInquiry, pendingApproval, inquiryState, approvalState, submitInquiry, handleApprovalResponse } = interaction;
  return <>
        {pendingInquiry && !pendingApproval && (
          <section aria-label={t(pendingInquiry.planReview ? 'chat.plan_review.title' : 'chat.run_inquiry.title')}
            className="titlebar-no-drag pointer-events-auto z-10 max-h-[45dvh] shrink-0 overflow-auto px-4 md:px-8">
            <div className="mx-auto max-w-[800px] pb-2">
              <fieldset disabled={interaction.modeSaving || inquiryState === 'sending' || inquiryState === 'sent'} className="min-w-0">
                {pendingInquiry.planReview
                  ? <PlanReviewCard key={pendingInquiry.toolCallId} plan={pendingInquiry.planReview} submit={submitInquiry} t={t} />
                  : <InquiryWizardCard key={pendingInquiry.toolCallId}
                  skillName={t('chat.run_inquiry.title')}
                  description={pendingInquiry.description}
                  inquiries={pendingInquiry.inquiries}
                  onComplete={answers => void submitInquiry(answers)}
                  onCancel={() => void submitInquiry()}
                />}
              </fieldset>
              {inquiryState === 'error' && <p role="alert" className="mt-2 text-xs text-destructive">{t('chat.run_inquiry.error')}</p>}
            </div>
          </section>
        )}

        {pendingApproval && (
          <section aria-label={t('chat.run_approval.title')}
            className="titlebar-no-drag pointer-events-auto z-10 max-h-[40dvh] shrink-0 overflow-y-auto px-4 md:px-8">
            <div className="mx-auto max-w-[800px] pb-2">
              <ApprovalCard
                requestId={pendingApproval.id}
                toolName={pendingApproval.toolName}
                args={pendingApproval.args}
                status="pending"
                rulePattern={pendingApproval.rulePattern}
                ruleUnavailableScopes={pendingApproval.rulePattern ? [] : ['persistent']}
                submitting={approvalState === 'sending' || approvalState === 'sent'}
                responseError={approvalState === 'error'}
                onApprove={(note) => void handleApprovalResponse('approved', 'once', note)}
                onApproveAuto={(note) => {
                  void handleApprovalResponse('approved', 'auto', note);
                  onPermissionModeChange?.('auto');
                }}
                onApproveAlways={(ruleScope, note) => void handleApprovalResponse('approved', ruleScope, note)}
                expiresAt={pendingApproval.expiresAt}
                expiredLabel={t('chat.run_approval.expired')}
                countdownLabel={(seconds) => t('chat.run_approval.countdown', { time: formatApprovalCountdown(seconds) })}
                onReject={(feedback) => void handleApprovalResponse('denied', 'once', feedback)}
                className="mt-0 max-w-none shadow-none"
              />
            </div>
          </section>
        )}

  </>;
}
