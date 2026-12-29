import React, { useEffect, useRef } from 'react';
import {
  Activity, FileDiff, GitBranch, GitPullRequest, MessagesSquare, Plug,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';
import { HeaderIconButton } from './HeaderIconButton';
import { WorktreeCleanup } from './WorktreeCleanup';
import type { LocalWorktreeEntry } from '../../lib/local-session';
import type { SessionTokenUsage } from './TokenUsageIndicators';
import type { WorkspaceTabKind } from '../../lib/workspace-tabs';

type Translate = (key: string, options?: any) => string;

export interface ActivityPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Environment line, e.g. local machine name or cloud. */
  environmentLabel: string;
  workspacePath?: string;
  branch?: string;
  modelLabel?: string;
  /** Connector names; section is hidden when there is no data. */
  connectors?: string[];
  changesCount: number;
  /** No real create-PR path yet: the action stays visibly unavailable
   *  instead of pretending to work. */
  onCreatePr?: () => void;
  /** Existing side chats; the entry row itself always opens the tab. */
  sideChats?: Array<{ id: string; title: string }>;
  onOpenSideChat?: (id: string) => void;
  /** Source files; section is hidden when there is no data. */
  sources?: string[];
  contextUsage?: SessionTokenUsage | null;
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

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-2.5 pb-1 pt-3 text-xs font-medium text-muted-foreground first:pt-0">
      {children}
    </div>
  );
}

/**
 * Activity panel popover (DESIGN.md §5.1): anchored below the header
 * icon, no title row — content starts with the Environment section —
 * no close button; outside click or Escape closes it. Sections with
 * no data are hidden entirely rather than showing placeholder rows.
 */
export function ActivityPanel({
  open, onOpenChange, environmentLabel, workspacePath, branch,
  modelLabel, connectors, changesCount, onCreatePr, sideChats,
  onOpenSideChat, sources, contextUsage, worktrees = [],
  worktreeError = null, currentWorktreeBranch, running = false,
  onRemoveWorktree, sandboxUnavailable = false, sandboxWarnings = [],
  onOpenTab, shortcutLabel, t,
}: ActivityPanelProps) {
  const rootRef = useRef<HTMLDivElement>(null);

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
        <Activity size={16} />
      </HeaderIconButton>
      {open && (
        <div role="dialog" data-activity-panel
          aria-label={t('chat.activity.title')}
        title={shortcutLabel ? `${t('chat.activity.title')} ${shortcutLabel}` : t('chat.activity.title')}
          className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
            'absolute right-0 top-full mt-2 max-h-[calc(100vh-5rem)] w-[340px] max-w-[calc(100vw-2rem)] overflow-y-auto border p-4 text-sm text-foreground')}>
          <SectionLabel>{t('chat.activity.environment')}</SectionLabel>
          <div className="space-y-1 px-2.5 text-sm">
            <div>{environmentLabel}</div>
            {workspacePath && (
              <div className="break-all font-mono text-xs text-muted-foreground">
                {workspacePath}
              </div>
            )}
            {branch && (
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <GitBranch className="size-3.5 shrink-0" />
                <span className="font-mono">{branch}</span>
              </div>
            )}
            {modelLabel && (
              <div className="text-xs text-muted-foreground">{modelLabel}</div>
            )}
          </div>

          {connectors && connectors.length > 0 && (
            <>
              <SectionLabel>{t('chat.activity.connectors')}</SectionLabel>
              <ul className="px-2.5 text-sm">
                {connectors.map((name) => (
                  <li key={name} className="flex items-center gap-2 py-0.5">
                    <Plug className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate">{name}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          <SectionLabel>{t('chat.activity.changes')}</SectionLabel>
          <button type="button" data-activity-changes
            onClick={() => { onOpenChange(false); onOpenTab('changes'); }}
            className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
              'flex w-full items-center text-left')}>
            <FileDiff className="size-4 shrink-0 text-muted-foreground" />
            <span>{t('chat.activity.changes_count', { count: changesCount })}</span>
          </button>
          <div className="px-2.5 pt-1">
            <button type="button" data-activity-create-pr
              disabled={!onCreatePr}
              onClick={onCreatePr}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50">
              <GitPullRequest className="size-4" />
              {t('chat.activity.create_pr')}
            </button>
            {!onCreatePr && (
              <p className="mt-1 text-xs text-muted-foreground">
                {t('chat.activity.create_pr_unavailable')}
              </p>
            )}
          </div>

          <SectionLabel>{t('chat.activity.side_chats')}</SectionLabel>
          <button type="button" data-activity-side-chat
            onClick={() => { onOpenChange(false); onOpenTab('side-chat'); }}
            className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
              'flex w-full items-center text-left')}>
            <MessagesSquare className="size-4 shrink-0 text-muted-foreground" />
            <span>{t('chat.workspace_tabs.side_chat')}</span>
          </button>
          {sideChats && sideChats.length > 0 && (
            <ul>
              {sideChats.map((chat) => (
                <li key={chat.id}>
                  <button type="button"
                    onClick={() => {
                      onOpenChange(false);
                      if (onOpenSideChat) onOpenSideChat(chat.id);
                      else onOpenTab('side-chat');
                    }}
                    className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                      'flex w-full items-center text-left')}>
                    <span className="min-w-0 truncate">{chat.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {sources && sources.length > 0 && (
            <>
              <SectionLabel>{t('chat.activity.sources')}</SectionLabel>
              <ul className="px-2.5 text-sm">
                {sources.map((source) => (
                  <li key={source}
                    className="truncate py-0.5 font-mono text-xs text-muted-foreground">
                    {source}
                  </li>
                ))}
              </ul>
            </>
          )}

          {context && (
            <>
              <SectionLabel>{t('chat.meta.context_usage')}</SectionLabel>
              <div className="px-2.5 text-sm tabular-nums">
                {contextPercent !== null
                  ? t('chat.activity.context_percent', { percent: contextPercent })
                  : t('chat.activity.context_tokens', {
                      count: context.estimatedTokens.toLocaleString(),
                    })}
              </div>
            </>
          )}

          {onRemoveWorktree && (worktrees.length > 0 || worktreeError) && (
            <>
              <SectionLabel>{t('chat.activity.worktree_cleanup')}</SectionLabel>
              <div className="px-2.5">
                <WorktreeCleanup
                  worktrees={worktrees}
                  worktreeError={worktreeError}
                  currentWorktreeBranch={currentWorktreeBranch}
                  running={running}
                  onRemoveWorktree={onRemoveWorktree}
                  t={t}
                />
              </div>
            </>
          )}

          {(sandboxUnavailable || sandboxWarnings.length > 0) && (
            <>
              <SectionLabel>{t('chat.activity.warnings')}</SectionLabel>
              <div className="space-y-1 px-2.5 text-xs text-status-warning">
                {sandboxUnavailable && (
                  <div>{t('chat.local.no_sandbox')}</div>
                )}
                {sandboxWarnings.map((warning) => (
                  <div key={warning} role="alert" data-sandbox-env-warning>
                    {warning}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
