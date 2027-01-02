import { Check, ChevronDown, Clock, MessageSquarePlus, ShieldAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/utils';
import {
  approvalConsequenceKey, approvalTitleKey, formatApprovalCountdown,
  presentToolCall,
} from '../lib/approval-presentation';
import { openOverlay, registerOverlay } from '../lib/overlay-mutex';
import { UI_LAYER } from './ui/layers';

/**
 * Approval is a system component owned by the host. Its props are defined
 * locally here, deliberately outside the generative UI protocol, so no
 * tool/MCP payload can produce an approval card. Local and cloud sessions
 * render this same card with the same actions.
 */
export interface UIApprovalCardProps {
  requestId: string;
  toolName: string;
  description: string;
  args?: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected';
}

export type ApprovalScope = 'once' | 'auto' | 'session' | 'persistent';

export interface ApprovalCardProps {
  requestId: UIApprovalCardProps['requestId'];
  toolName: UIApprovalCardProps['toolName'];
  description?: UIApprovalCardProps['description'];
  args?: UIApprovalCardProps['args'];
  status: UIApprovalCardProps['status'];
  /** Allow this one call. The note is kept in the approval record. */
  onApprove?: (note?: string) => void;
  /** Allow this call and switch the session to the auto tier. */
  onApproveAuto?: (note?: string) => void;
  /** Always allow: writes an exact allow rule at the chosen scope. */
  onApproveAlways?: (scope: 'session' | 'persistent', note?: string) => void;
  /** Precise rule the session/persistent scopes would write. */
  rulePattern?: string;
  /** Rule scopes that cannot express this call; shown with the reason. */
  ruleUnavailableScopes?: Array<'auto' | 'session' | 'persistent'>;
  /** Scopes this entry cannot honor, each with its reason. */
  scopeUnavailableReason?: Partial<Record<'auto' | 'session' | 'persistent', string>>;
  /** Workspace the call runs against, when the host knows it. */
  workspacePath?: string;
  /** Auto classifier fallback state; absent in manual mode and when
   * the host did not carry it (never fabricated). */
  classifierNotice?: 'timeout' | 'unparseable' | 'unavailable'
    | 'disabled' | 'shadow' | 'paused';
  /** Path-check reason for this ask; absent when the host did not
   * carry one (never fabricated). */
  permissionNotice?: 'symlink-alias' | 'unproven-read-only'
    | 'validation-failed' | 'rule-ask' | 'restriction-ask';
  onReject?: (feedback?: string) => void;
  /** Epoch ms when the host auto-denies; renders a muted countdown. */
  expiresAt?: number;
  expiredLabel?: string;
  countdownLabel?: (seconds: number) => string;
  submitting?: boolean;
  responseError?: boolean;
  className?: string;
}

export function ApprovalCard({
  toolName, args, status, onApprove, onApproveAuto, onApproveAlways,
  rulePattern, ruleUnavailableScopes, scopeUnavailableReason, workspacePath,
  classifierNotice, permissionNotice, onReject, expiresAt,
  expiredLabel, countdownLabel, submitting, responseError, className,
}: ApprovalCardProps) {
  const { t } = useTranslation();
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const menuRef = useRef<HTMLDivElement>(null);
  const expired = status === 'pending' && expiresAt !== undefined && now >= expiresAt;
  const isPending = status === 'pending' && !expired;
  const presentation = presentToolCall(toolName, args);
  const title = t(approvalTitleKey(presentation), { target: presentation.target ?? '' });
  const workingDirectory = presentation.cwd ?? presentation.foldedCwd ?? workspacePath;
  const trimmedNote = note.trim() || undefined;
  const disabled = submitting || !isPending;

  useEffect(() => {
    if (status !== 'pending' || expiresAt === undefined || expired) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [status, expiresAt, expired]);

  useEffect(() => registerOverlay('approval-scope-menu', () => setMenuOpen(false)), []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [menuOpen]);

  const choose = (scope: ApprovalScope) => {
    if (disabled) return;
    setMenuOpen(false);
    if (scope === 'once') onApprove?.(trimmedNote);
    else if (scope === 'auto') onApproveAuto?.(trimmedNote);
    else onApproveAlways?.(scope, trimmedNote);
  };

  useEffect(() => {
    if (!isPending) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
      event.preventDefault();
      if (event.shiftKey) { openOverlay('approval-scope-menu'); setMenuOpen(open => !open); }
      else choose('once');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // choose reads the latest note/submitting state each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  });

  const scopeOptions: Array<{
    scope: ApprovalScope; label: string; description: string;
    shortcut?: string; unavailable?: boolean; unavailableReason?: string;
  }> = [
    { scope: 'once', label: t('approval.scope.once'),
      description: t('approval.scope.once_desc'), shortcut: '⌘⏎' },
    { scope: 'auto', label: t('approval.scope.auto'),
      description: t('approval.scope.auto_desc'),
      unavailable: ruleUnavailableScopes?.includes('auto') || !!scopeUnavailableReason?.auto,
      unavailableReason: scopeUnavailableReason?.auto },
    { scope: 'session', label: t('approval.scope.session'),
      description: rulePattern
        ? `${t('approval.scope.session_desc')} ${t('approval.scope.rule')}: ${rulePattern}`
        : t('approval.scope.session_exact'),
      unavailable: ruleUnavailableScopes?.includes('session') || !!scopeUnavailableReason?.session,
      unavailableReason: scopeUnavailableReason?.session },
    { scope: 'persistent', label: t('approval.scope.persistent'),
      description: rulePattern
        ? `${t('approval.scope.persistent_desc')} ${t('approval.scope.rule')}: ${rulePattern}`
        : t('approval.scope.persistent_desc'),
      unavailable: ruleUnavailableScopes?.includes('persistent') || !!scopeUnavailableReason?.persistent,
      unavailableReason: scopeUnavailableReason?.persistent },
  ];

  return (
    <div
      data-approval-card
      className={cn(
        'mt-4 max-w-[560px] overflow-hidden rounded-2xl border border-border bg-card shadow-[0_8px_30px_rgba(0,0,0,0.04)]',
        className,
      )}
    >
      <div className="px-5 pt-4">
        <div className="flex items-start gap-2">
          <h4 className="min-w-0 flex-1 text-[15px] font-semibold text-foreground">{title}</h4>
          {isPending ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-status-warning-tint/10 px-2 py-0.5 text-[11px] font-medium text-status-warning">
              <Clock className="size-3" />
              {t('approval.needs_input')}
            </span>
          ) : (
            <span className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
              status === 'approved'
                ? 'bg-status-success-tint/10 text-status-success'
                : 'bg-muted text-muted-foreground',
            )}>
              {status === 'approved' ? <Check className="size-3" /> : <X className="size-3" />}
              {expired && expiredLabel ? expiredLabel
                : t(`approval.status.${status}`)}
            </span>
          )}
        </div>
        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
          {t(approvalConsequenceKey(presentation.kind))}
        </p>
        {permissionNotice && isPending && (
          <p className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-status-warning">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
            {t(`approval.permission.${permissionNotice}`)}
          </p>
        )}
        {classifierNotice && isPending && (
          <p className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-status-warning">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
            {t(`approval.classifier.${classifierNotice}`)}
          </p>
        )}
      </div>

      <div className="space-y-2 px-5 py-3">
        {presentation.description && (
          <p className="truncate text-[13px] font-medium text-foreground"
            title={presentation.description}>
            {presentation.description}
          </p>
        )}
        {presentation.command && (
          <pre title={presentation.command}
            className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs text-foreground">
            {presentation.displayCommand ?? presentation.command}
          </pre>
        )}
        {presentation.path && (
          <p className="break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs text-foreground">
            {presentation.path}
          </p>
        )}
        {presentation.url && (
          <p className="break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs text-foreground">
            {presentation.url}
          </p>
        )}
        {presentation.query && !presentation.command && (
          <p className="break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs text-foreground">
            {presentation.query}
          </p>
        )}
        {workingDirectory && (
          <p className="text-xs text-muted-foreground">
            {t('approval.working_directory')}:{' '}
            <span className="break-all font-mono">{workingDirectory}</span>
          </p>
        )}
        {presentation.edits.length > 0 && (
          <div className="max-h-56 overflow-auto rounded-lg border border-border text-xs">
            {presentation.edits.map((edit, index) => (
              <div key={index} className="border-b border-border last:border-b-0">
                <pre className="whitespace-pre-wrap break-all bg-destructive/10 p-2 font-mono text-destructive">
                  {edit.old_string.split('\n').map(line => `- ${line}`).join('\n')}
                </pre>
                <pre className="whitespace-pre-wrap break-all bg-status-success-tint/10 p-2 font-mono text-foreground">
                  {edit.new_string.split('\n').map(line => `+ ${line}`).join('\n')}
                </pre>
              </div>
            ))}
          </div>
        )}
        {presentation.content !== undefined && (
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-muted/30 p-2 font-mono text-xs text-foreground">
            {presentation.content}
          </pre>
        )}
        {!presentation.command && !presentation.path && !presentation.url
          && !presentation.query && args && Object.keys(args).length > 0 && (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs text-foreground">
            {JSON.stringify(args, null, 2)}
          </pre>
        )}
        {(ruleUnavailableScopes?.length ?? 0) > 0 && isPending && (
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
            {t('approval.scope.rule_unavailable')}
          </p>
        )}
      </div>

      {isPending && (
        <div className="border-t border-border/60 px-5 py-3">
          {responseError && (
            <p role="alert" className="mb-2 text-xs text-destructive">
              {t('chat.run_approval.error')}
            </p>
          )}
          {noteOpen && (
            <textarea
              aria-label={t('approval.add_note')}
              placeholder={t('approval.note_placeholder')}
              maxLength={2000}
              rows={2}
              autoFocus
              value={note}
              onChange={event => setNote(event.target.value)}
              className="mb-2 w-full resize-none rounded-lg border border-border bg-transparent p-2 text-[13px] text-foreground outline-none focus:border-primary/40"
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={disabled}
              aria-expanded={noteOpen}
              onClick={() => setNoteOpen(open => !open)}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <MessageSquarePlus className="size-3.5" />
              {t('approval.add_note')}
            </button>
            <span className="flex-1" />
            {expiresAt !== undefined && (
              <span className="text-[11px] text-muted-foreground/70">
                {countdownLabel
                  ? countdownLabel(Math.max(0, Math.ceil((expiresAt - now) / 1000)))
                  : t('chat.run_approval.countdown', {
                    time: formatApprovalCountdown(
                      Math.max(0, Math.ceil((expiresAt - now) / 1000))),
                  })}
              </span>
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onReject?.(trimmedNote)}
              className="rounded-lg border border-border px-3 py-1.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('approval.reject')}
            </button>
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                disabled={disabled}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => {
                  if (!menuOpen) openOverlay('approval-scope-menu');
                  setMenuOpen(open => !open);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t(scopeOptions.some(option =>
                  (option.scope === 'session' || option.scope === 'persistent')
                  && !option.unavailable)
                  ? 'approval.always' : 'approval.allow')}
                <span className="text-[11px] opacity-70">⇧⌘⏎</span>
                <ChevronDown className="size-3.5" />
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  className={`absolute bottom-full right-0 ${UI_LAYER.popover} mb-2 w-[320px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-popover shadow-lg`}
                >
                  {scopeOptions.map(option => (
                    <button
                      key={option.scope}
                      type="button"
                      role="menuitem"
                      disabled={disabled || option.unavailable}
                      onClick={() => choose(option.scope)}
                      className="block w-full px-3.5 py-2.5 text-left transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="flex items-center gap-2 text-[13px] font-medium text-foreground">
                        <span className="flex-1">{option.label}</span>
                        {option.shortcut && (
                          <span className="text-[11px] text-muted-foreground">{option.shortcut}</span>
                        )}
                      </span>
                      <span className="mt-0.5 block break-all text-xs leading-relaxed text-muted-foreground">
                        {option.unavailable
                          ? option.unavailableReason
                            ?? t('approval.scope.rule_unavailable')
                          : option.description}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
