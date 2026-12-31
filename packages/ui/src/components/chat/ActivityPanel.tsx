import React, { useEffect, useReducer, useRef, useState } from 'react';
import {
  ChevronRight, FileDiff, FileText, Folder, GitBranch, GitPullRequest,
  Laptop, List, MessagesSquare, Plug, Radar, Trash2, TriangleAlert,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';
import { HeaderIconButton } from './HeaderIconButton';
import { WorktreeCleanup } from './WorktreeCleanup';
import type {
  LocalPrStatus, LocalWorktreeEntry,
} from '../../lib/local-session';
import type { ConnectorStatus, SourceFile } from '../../lib/activity-data';
import { sourceOpenTarget } from '../../lib/workspace-panel-boundary';
import type { SessionTokenUsage } from './TokenUsageIndicators';
import type { WorkspaceTabKind } from '../../lib/workspace-tabs';
import {
  initialPrFormState, prFormReducer,
} from '../../lib/activity-pr-form';

type Translate = (key: string, options?: any) => string;

export interface ActivityPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Environment line, e.g. local machine name or cloud. */
  environmentLabel: string;
  /** Bound workspace path (local folder); relativizes source rows. */
  workspacePath?: string;
  /** Workspace/repository display label; cloud shows the bound
   *  repository (or the unbound state) in the same row position. */
  workspaceLabel?: string;
  /** True when workspaceLabel names the unbound state: the row is
   *  stated, not a dead click into an empty Files tab. */
  workspaceUnbound?: boolean;
  branch?: string;
  modelLabel?: string;
  /** Gateway MCP connector status; hidden when there is no data. */
  connectors?: ConnectorStatus[];
  connectorsError?: boolean;
  onReconnectConnector?: (id: string) => void;
  changesCount: number;
  changesAdditions?: number;
  changesDeletions?: number;
  onOpenSource?: (name: string) => void;
  onAddSourceFiles?: (files: File[]) => void;
  /** Create PR chain state: host git/gh status for local sessions,
   *  or the reason the chain does not exist (cloud). The form only
   *  opens when every link is present. */
  prStatus?: LocalPrStatus | null;
  prUnavailableReason?: string;
  prBusy?: boolean;
  prError?: string | null;
  prResult?: { url: string; existing: boolean } | null;
  permissionMode?: 'manual' | 'auto' | 'bypass';
  /** Conversation scope identity: when it changes (session switch,
   *  back to a draft) every panel-local state — the Create PR form
   *  above all — resets, so nothing typed for one conversation
   *  surfaces in the next. The workspace path is part of the scope
   *  too: retargeting the folder resets the form. */
  sessionScopeKey?: string | number;
  onCreatePr?: (input: {
    title: string; body: string; draft: boolean;
  }) => void;
  /** This main session's persisted side chats; the entry row creates
   *  or reuses the empty draft. */
  sideChats?: Array<{ id: string; title: string; running?: boolean }>;
  onOpenSideChat?: (id: string) => void;
  /** Stop a running side chat turn from the list. */
  onStopSideChat?: (id: string) => void;
  onNewSideChat?: () => void;
  /** Delete the side chat session itself (not just its tab). */
  onDeleteSideChat?: (id: string) => void;
  sideChatsLoading?: boolean;
  sideChatsError?: string | null;
  /** Source files; section is hidden when there is no data. */
  sources?: SourceFile[];
  contextUsage?: SessionTokenUsage | null;
  /** True when contextUsage is the local char-based estimate. */
  contextEstimate?: boolean;
  worktrees?: LocalWorktreeEntry[];
  worktreeError?: string | null;
  currentWorktreeBranch?: string;
  running?: boolean;
  onRemoveWorktree?: (name: string, commitFirst: boolean) => Promise<boolean>;
  sandboxUnavailable?: boolean;
  /** Sandbox env warnings; variable names only, never values. */
  sandboxWarnings?: string[];
  onOpenTab: (kind: WorkspaceTabKind) => void;
  /** Shown in the trigger tooltip where the chord is bound. */
  shortcutLabel?: string;
  t: Translate;
}

function Section({ title, action, children }: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="border-b border-border/60 px-4 pb-1.5 pt-3.5 last:border-b-0">
      <h4 className="mb-2 flex items-center gap-2 text-[13px] font-bold">
        <span className="flex-1">{title}</span>
        {action}
      </h4>
      {children}
    </section>
  );
}

const ROW = 'flex min-h-[34px] w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-[13px]';

/**
 * Activity panel popover (DESIGN.md §5.1): anchored below the header
 * icon, no title row — content starts with the Environment section —
 * no close button; outside click or Escape closes it. Sections with
 * no data are hidden entirely rather than showing placeholder rows.
 */
export function ActivityPanel({
  open, onOpenChange, environmentLabel, workspacePath, workspaceLabel,
  workspaceUnbound = false, branch, modelLabel, connectors, connectorsError = false, onReconnectConnector,
  changesCount, changesAdditions = 0, changesDeletions = 0,
  onOpenSource, onAddSourceFiles,
  prStatus, prUnavailableReason, prBusy = false, prError, prResult,
  permissionMode = 'auto', sessionScopeKey, onCreatePr, sideChats,
  onOpenSideChat, onStopSideChat, onNewSideChat, onDeleteSideChat,
  sideChatsLoading = false, sideChatsError,
  sources, contextUsage, contextEstimate = false,
  worktrees = [],
  worktreeError = null, currentWorktreeBranch, running = false,
  onRemoveWorktree, sandboxUnavailable = false, sandboxWarnings = [],
  onOpenTab, shortcutLabel, t,
}: ActivityPanelProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [prForm, dispatchPrForm] = useReducer(
    prFormReducer, initialPrFormState);
  const {
    open: prFormOpen, title: prTitle, body: prBody,
    draft: prDraft, confirming: prConfirming,
  } = prForm;
  const [connectorsOpen, setConnectorsOpen] = useState(false);
  const [sourcesAll, setSourcesAll] = useState(false);
  const [confirmDeleteSideChatId, setConfirmDeleteSideChatId] =
    useState<string | null>(null);
  const [sourceNotice, setSourceNotice] = useState<string | null>(null);
  const [envSaved, setEnvSaved] = useState(() => {
    try {
      return window.localStorage.getItem('ocean.saved-environment')
        === environmentLabel;
    } catch { return false; }
  });
  // Session isolation for panel-local state: the parent resets the
  // Create PR chain data it owns, but the form draft lives here, so
  // a scope change resets it here — render-phase, so the previous
  // conversation's title/body/draft/confirm state is never painted
  // (or submittable) in the next conversation. The side chat
  // delete confirmation is panel-local too and resets with it.
  const scopeKey = `${sessionScopeKey ?? ''}\0${workspacePath ?? ''}`;
  const [prevScopeKey, setPrevScopeKey] = useState(scopeKey);
  if (prevScopeKey !== scopeKey) {
    setPrevScopeKey(scopeKey);
    dispatchPrForm({ type: 'reset' });
    setConnectorsOpen(false);
    setSourcesAll(false);
    setConfirmDeleteSideChatId(null);
    setSourceNotice(null);
  }
  const prReason = prUnavailableReason
    ?? (prStatus && !prStatus.available && !prStatus.existingPrUrl
      ? t(`chat.activity.create_pr_reason_${(prStatus.reason
          ?? 'unavailable').replace(/-/g, '_')}`, {
          count: prStatus.dirtyCount,
        })
      : undefined);
  const submitPr = () => {
    if (!prTitle.trim() || prBusy) return;
    if (permissionMode === 'manual' && !prConfirming) {
      dispatchPrForm({ type: 'set-confirming', confirming: true });
      return;
    }
    dispatchPrForm({ type: 'set-confirming', confirming: false });
    onCreatePr?.({ title: prTitle.trim(), body: prBody, draft: prDraft });
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !rootRef.current?.contains(event.target)) {
        onOpenChange(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open, onOpenChange]);

  const context = contextUsage?.context;
  const contextPercent = context?.contextWindow
    ? Math.round((context.estimatedTokens / context.contextWindow) * 100)
    : null;

  return (
    <div ref={rootRef} className="relative">
      <HeaderIconButton
        data-activity-panel-trigger
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('chat.activity.title')}
        title={shortcutLabel ? `${t('chat.activity.title')} ${shortcutLabel}` : t('chat.activity.title')}
        onClick={() => onOpenChange(!open)}
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        className={open ? 'bg-muted text-foreground' : 'text-muted-foreground'}
      >
        <List size={16} />
      </HeaderIconButton>
      {open && (
        <div role="dialog" data-activity-panel
          aria-label={t('chat.activity.title')}
        title={shortcutLabel ? `${t('chat.activity.title')} ${shortcutLabel}` : t('chat.activity.title')}
          className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
            'absolute right-0 top-full mt-2 max-h-[calc(100vh-5rem)] w-[330px] max-w-[calc(100vw-2rem)] overflow-y-auto border text-sm text-foreground')}>
          <Section title={t('chat.activity.environment')}>
            <div className={ROW}>
              <Laptop className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">
                {environmentLabel}
              </span>
            </div>
            {(workspaceLabel ?? workspacePath) && (
              workspaceUnbound ? (
                <div data-activity-folder-unbound className={ROW}>
                  <Folder className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {workspaceLabel ?? workspacePath}
                  </span>
                </div>
              ) : (
                <button type="button" data-activity-folder
                  onClick={() => {
                    onOpenChange(false); onOpenTab('files');
                  }}
                  className={`${ROW} hover:bg-muted`}>
                  <Folder className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    {workspaceLabel ?? workspacePath}
                  </span>
                </button>
              )
            )}
            {branch && (
              <div data-activity-branch>
                <div className={ROW}>
                  <GitBranch className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    {branch}
                  </span>
                </div>
                <p data-activity-branch-locked
                  className="px-1.5 pb-1 text-[11px] leading-snug text-muted-foreground">
                  {t('chat.activity.branch_locked')}
                </p>
              </div>
            )}
            {modelLabel && (
              <div className="px-1.5 py-1 text-xs text-muted-foreground">
                {modelLabel}
              </div>
            )}
            {onRemoveWorktree && (worktrees.length > 0 || worktreeError) && (
              <div className="px-1.5 py-1">
                <WorktreeCleanup
                  worktrees={worktrees}
                  worktreeError={worktreeError}
                  currentWorktreeBranch={currentWorktreeBranch}
                  running={running}
                  onRemoveWorktree={onRemoveWorktree}
                  t={t}
                />
              </div>
            )}
            {(sandboxUnavailable || sandboxWarnings.length > 0) && (
              <div className="my-1.5 space-y-1 rounded-[10px] border border-status-warning/40 bg-status-warning/10 px-2.5 py-2 text-xs leading-relaxed text-status-warning">
                {sandboxUnavailable && (
                  <div className="flex gap-2">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                    <span>{t('chat.local.no_sandbox')}</span>
                  </div>
                )}
                {sandboxWarnings.map((warning) => (
                  <div key={warning} role="alert" data-sandbox-env-warning
                    className="flex gap-2">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                    <span>{warning}</span>
                  </div>
                ))}
              </div>
            )}
            {context && (
              <>
                <div className={ROW}>
                  <Radar className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex-1 tabular-nums">
                    {contextEstimate
                      ? t('chat.activity.context_estimate', {
                          count: context.estimatedTokens.toLocaleString(),
                        })
                      : contextPercent !== null
                        ? t('chat.activity.context_row', {
                            percent: contextPercent,
                          })
                        : t('chat.activity.context_tokens', {
                            count: context.estimatedTokens.toLocaleString(),
                          })}
                  </span>
                  {contextPercent !== null && !contextEstimate && (
                    <span className="text-xs text-muted-foreground">
                      {t('chat.activity.context_percent', {
                        percent: contextPercent,
                      })}
                    </span>
                  )}
                </div>
                {contextPercent !== null && (
                  <div className="mx-1.5 mb-2 h-1.5 overflow-hidden rounded-full bg-muted"
                    data-activity-context-bar>
                    <div className="h-full rounded-full bg-primary"
                      style={{
                        width: `${Math.min(100, contextPercent)}%`,
                      }} />
                  </div>
                )}
              </>
            )}
          </Section>

          {((connectors && connectors.length > 0) || connectorsError) && (
            <Section title={t('chat.activity.connectors')}>
              {connectorsError ? (
                <p className="px-1.5 py-1 text-xs text-muted-foreground">
                  {t('chat.activity.connectors_failed')}
                </p>
              ) : (
                <>
                  <button type="button" data-activity-connectors
                    aria-expanded={connectorsOpen}
                    onClick={() => setConnectorsOpen((value) => !value)}
                    className={`${ROW} hover:bg-muted`}>
                    <Plug className="size-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1">
                      {t('chat.activity.connectors')}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t('chat.activity.connectors_to_reconnect', {
                        count: connectors!.filter((connector) =>
                          connector.enabled
                          && connector.status !== 'online').length,
                      })}
                    </span>
                    <ChevronRight className={`size-4 shrink-0 text-muted-foreground transition-transform ${connectorsOpen ? 'rotate-90' : ''}`} />
                  </button>
                  {connectorsOpen && connectors!.map((connector) => (
                    <div key={connector.name} className={ROW}>
                      <span className="min-w-0 flex-1 truncate pl-[25px]">
                        {t('chat.activity.connector_status', {
                          name: connector.name,
                          status: connector.enabled
                            ? connector.status
                            : t('chat.activity.connector_disabled'),
                        })}
                      </span>
                      {connector.enabled
                        && connector.status !== 'online'
                        && connector.id && onReconnectConnector && (
                        <button type="button"
                          data-activity-reconnect={connector.id}
                          onClick={() =>
                            onReconnectConnector(connector.id!)}
                          className="shrink-0 rounded-lg border border-border bg-muted px-2 py-1 text-xs font-semibold hover:border-primary/50">
                          {t('chat.activity.reconnect')}
                        </button>
                      )}
                    </div>
                  ))}
                </>
              )}
            </Section>
          )}

          <Section title={t('chat.activity.changes')}>
          <div className="flex items-center gap-2">
            <button type="button" data-activity-changes
              onClick={() => { onOpenChange(false); onOpenTab('changes'); }}
              className={`${ROW} min-w-0 flex-1 hover:bg-muted`}>
              <FileDiff className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-xs">
                {changesCount === 0
                  ? t('chat.activity.changes_none')
                  : workspacePath
                    ? `${workspacePath.split('/').filter(Boolean).pop() ?? ''}${branch ? ` · ${branch}` : ''}`
                    : t('chat.activity.changes_count', {
                        count: changesCount,
                      })}
              </span>
              {changesCount > 0 && (
                <span className="shrink-0 font-mono text-xs tabular-nums">
                  <span className="text-status-success">
                    +{changesAdditions}
                  </span>{' '}
                  <span className="text-status-danger">
                    −{changesDeletions}
                  </span>
                </span>
              )}
            </button>
          </div>
          <p data-activity-changes-scope
            className="px-1.5 pt-1 text-[11px] leading-snug text-muted-foreground">
            {t('chat.activity.changes_scope')}
          </p>
          <div className="px-1.5 pt-1">
            {prResult || prStatus?.existingPrUrl ? (
              <a data-activity-pr-result
                href={prResult?.url ?? prStatus!.existingPrUrl!}
                target="_blank" rel="noreferrer"
                className="block break-all text-xs text-primary underline">
                {t(prResult && !prResult.existing
                  ? 'chat.activity.create_pr_created'
                  : 'chat.activity.create_pr_existing', {
                    url: prResult?.url ?? prStatus!.existingPrUrl!,
                  })}
              </a>
            ) : (
              <>
                <button type="button" data-activity-create-pr
                  disabled={!prStatus?.available || prBusy}
                  onClick={() => dispatchPrForm({ type: 'toggle-open' })}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50">
                  <GitPullRequest className="size-4" />
                  {t('chat.activity.create_pr')}
                </button>
                {prStatus?.available && prStatus.branch && (
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    {t('chat.activity.create_pr_branch', {
                      branch: prStatus.branch,
                      base: prStatus.defaultBranch ?? '',
                    })}
                  </p>
                )}
                {prReason && (
                  <p data-activity-pr-reason
                    className="mt-1 text-xs text-muted-foreground">
                    {prReason}
                  </p>
                )}
                {prFormOpen && prStatus?.available && (
                  <div data-activity-pr-form className="mt-2 space-y-2">
                    <input value={prTitle}
                      onChange={(event) => dispatchPrForm({ type: 'set-title', title: event.target.value })}
                      placeholder={t(
                        'chat.activity.create_pr_title_placeholder')}
                      aria-label={t(
                        'chat.activity.create_pr_title_placeholder')}
                      className="w-full rounded-lg border border-border bg-transparent px-2.5 py-1.5 text-sm outline-none" />
                    <textarea value={prBody} rows={3}
                      onChange={(event) => dispatchPrForm({ type: 'set-body', body: event.target.value })}
                      placeholder={t(
                        'chat.activity.create_pr_body_placeholder')}
                      aria-label={t(
                        'chat.activity.create_pr_body_placeholder')}
                      className="w-full resize-none rounded-lg border border-border bg-transparent px-2.5 py-1.5 text-sm outline-none" />
                    <label className="flex items-center gap-2 text-xs">
                      <input type="checkbox" checked={prDraft}
                        onChange={(event) => dispatchPrForm({
                          type: 'set-draft', draft: event.target.checked,
                        })} />
                      {t('chat.activity.create_pr_draft')}
                    </label>
                    {prConfirming && (
                      <p className="text-xs">
                        {t('chat.activity.create_pr_confirm')}
                      </p>
                    )}
                    <div className="flex gap-2">
                      <button type="button" disabled={!prTitle.trim() || prBusy}
                        onClick={submitPr}
                        className="rounded-lg bg-muted px-3 py-1.5 text-sm hover:bg-muted/70 disabled:opacity-40">
                        {t('chat.activity.create_pr_submit')}
                      </button>
                      <button type="button"
                        onClick={() => dispatchPrForm({ type: 'close' })}
                        className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted">
                        {t('chat.activity.create_pr_cancel')}
                      </button>
                    </div>
                  </div>
                )}
                {prError && (
                  <p role="alert" className="mt-1 text-xs text-status-warning">
                    {prError}
                  </p>
                )}
              </>
            )}
          </div>

          </Section>

          <Section title={t('chat.activity.side_chats')}>
          <button type="button" data-activity-side-chat
            onClick={() => {
              onOpenChange(false);
              if (onNewSideChat) onNewSideChat();
              else onOpenTab('side-chat');
            }}
            className={`${ROW} hover:bg-muted`}>
            <MessagesSquare className="size-4 shrink-0 text-muted-foreground" />
            <span>{t('chat.side_chat.new')}</span>
          </button>
          {sideChatsLoading && (
            <p data-activity-side-chats-loading
              className="px-1.5 py-1 text-xs text-muted-foreground">
              {t('chat.side_chat.loading')}
            </p>
          )}
          {sideChatsError && (
            <p role="alert" data-activity-side-chats-error
              className="px-1.5 py-1 text-xs text-status-warning">
              {sideChatsError}
            </p>
          )}
          {!sideChatsLoading && !sideChatsError
            && (!sideChats || sideChats.length === 0) && (
            <p data-activity-side-chats-empty
              className="px-1.5 py-1 text-xs text-muted-foreground">
              {t('chat.activity.side_chats_empty')}
            </p>
          )}
          {sideChats && sideChats.length > 0 && (
            <ul>
              {sideChats.map((chat) => (
                <li key={chat.id} className="group flex items-center">
                  <button type="button" data-activity-side-chat-item={chat.id}
                    onClick={() => {
                      onOpenChange(false);
                      if (onOpenSideChat) onOpenSideChat(chat.id);
                      else onOpenTab('side-chat');
                    }}
                    className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                      'flex min-w-0 flex-1 items-center text-left')}>
                    {chat.running && (
                      <span role="img"
                        aria-label={t('chat.activity.side_chat_running')}
                        title={t('chat.activity.side_chat_running')}
                        data-activity-side-chat-running={chat.id}
                        className="size-2 shrink-0 animate-pulse rounded-full bg-status-success" />
                    )}
                    <span className="min-w-0 truncate">{chat.title}</span>
                  </button>
                  {chat.running && onStopSideChat && (
                    <button type="button"
                      data-activity-side-chat-stop={chat.id}
                      aria-label={t('chat.activity.side_chat_stop')}
                      title={t('chat.activity.side_chat_stop')}
                      onClick={() => onStopSideChat(chat.id)}
                      className="shrink-0 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                      {t('chat.activity.side_chat_stop')}
                    </button>
                  )}
                  {onDeleteSideChat && (
                    confirmDeleteSideChatId === chat.id ? (
                      <span className="flex shrink-0 items-center gap-1">
                        <button type="button"
                          data-activity-side-chat-delete-confirm={chat.id}
                          onClick={() => {
                            setConfirmDeleteSideChatId(null);
                            onDeleteSideChat(chat.id);
                          }}
                          className="rounded-md px-1.5 py-1 text-xs text-status-danger hover:bg-muted">
                          {t('chat.side_chat.delete_confirm')}
                        </button>
                        <button type="button"
                          onClick={() => setConfirmDeleteSideChatId(null)}
                          className="rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted">
                          {t('chat.side_chat.delete_cancel')}
                        </button>
                      </span>
                    ) : (
                      <button type="button" disabled={chat.running}
                        data-activity-side-chat-delete={chat.id}
                        aria-label={t('chat.side_chat.delete', {
                          name: chat.title,
                        })}
                        title={t('chat.side_chat.delete', {
                          name: chat.title,
                        })}
                        onClick={() => setConfirmDeleteSideChatId(chat.id)}
                        className="shrink-0 rounded-md p-1.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-status-danger focus:opacity-100 group-hover:opacity-100 disabled:opacity-30">
                        <Trash2 className="size-3.5" />
                      </button>
                    )
                  )}
                </li>
              ))}
            </ul>
          )}

          </Section>

          {sources && sources.length > 0 && (
            <Section title={t('chat.activity.sources')}
              action={onAddSourceFiles ? (
                <button type="button" data-activity-sources-add
                  onClick={() => {
                    const picker = document.createElement('input');
                    picker.type = 'file';
                    picker.multiple = true;
                    picker.onchange = () => {
                      if (picker.files) {
                        onAddSourceFiles([...picker.files]);
                      }
                    };
                    picker.click();
                  }}
                  className="text-xs font-semibold text-muted-foreground hover:text-foreground">
                  {t('chat.activity.sources_add')}
                </button>
              ) : undefined}>
              <ul>
                {(sourcesAll ? sources : sources.slice(0, 3))
                  .map((source) => {
                  const target = sourceOpenTarget(source, workspacePath);
                  return (
                  <li key={`${source.kind}:${source.name}`}>
                    <button type="button"
                      data-activity-source={target.displayPath}
                      data-activity-source-kind={target.kind}
                      title={target.displayPath}
                      onClick={() => {
                        if (target.kind === 'file') {
                          onOpenChange(false);
                          onOpenSource?.(target.openPath);
                        } else if (target.kind === 'attachment') {
                          setSourceNotice(t(
                            'chat.activity.source_attachment_note',
                            { name: source.name }));
                        } else {
                          setSourceNotice(t(
                            'chat.activity.source_outside_note',
                            { name: source.name }));
                        }
                      }}
                      className={`${ROW} min-h-8 hover:bg-muted`}>
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate font-mono text-xs">
                        {target.displayPath}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {target.kind === 'outside-workspace'
                          ? t('chat.activity.source_outside')
                          : t(`chat.activity.sources_${source.kind}`)}
                      </span>
                    </button>
                  </li>
                  );
                })}
              </ul>
              {sourceNotice && (
                <p role="status" data-activity-source-notice
                  className="px-1.5 py-1 text-[11px] leading-snug text-muted-foreground">
                  {sourceNotice}
                </p>
              )}
              {sources.length > 3 && (
                <button type="button" data-activity-sources-all
                  onClick={() => setSourcesAll((value) => !value)}
                  className={`${ROW} hover:bg-muted`}>
                  <List className="size-4 shrink-0 text-muted-foreground" />
                  <span className="text-muted-foreground">
                    {t(sourcesAll
                      ? 'chat.activity.sources_collapse'
                      : 'chat.activity.sources_all')}
                  </span>
                </button>
              )}
            </Section>
          )}
        </div>
      )}
    </div>
  );
}
