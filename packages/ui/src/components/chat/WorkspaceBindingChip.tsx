'use client';

import { contextTriggerClass } from './contextTriggerStyles';

import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  AlertTriangle, ChevronDown, Cloud, Folder, GitBranch, Laptop, Loader2,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import type { api } from '../../lib/api-client';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { globalToast } from '../GlobalToast';
import {
  bindingChipDisplay, bindingChipReducer, bindingErrorCode,
  bindingErrorMessageKey, bindingRequestBody, bindingStateFromServer,
  liveBinding, parseBindingMutation, parseRepositoryChoices,
  parseWorkspaceChoices, REPOSITORIES_PATH, WORKSPACES_PATH,
  workspaceBindingPath,
  type BindingChipDisplay, type BindingTarget, type RepositoryChoice,
  type SessionBinding, type WorkspaceChoice,
} from '../../lib/workspace-binding';

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Panel = 'menu' | 'picker' | 'branch';

const chipClass =
  cn(contextTriggerClass, 'text-[11px] disabled:cursor-not-allowed disabled:opacity-60');
const menuItemClass =
  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-foreground/5 disabled:cursor-not-allowed disabled:opacity-50';

/** Pure chip face; the container below owns transport and popover state. */
export function WorkspaceBindingChipView({ display, t, disabled, title, onClick }: {
  display: BindingChipDisplay;
  t: Translate;
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
}) {
  if (display.environment === null) {
    const bindLabel = t('chat.binding.bind');
    return (
      <Tooltip delayDuration={250}>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            <button type="button" disabled={disabled || display.busy}
              aria-label={bindLabel}
              onClick={onClick} className={cn(chipClass, 'text-muted-foreground')}>
              {display.busy
                ? <Loader2 className="size-3.5 animate-spin" />
                : <GitBranch className="size-3.5" />}
              <Folder data-context-compact-icon className="size-3.5" aria-hidden="true" />
              <span data-context-label="folder">{display.busy ? t('chat.binding.binding') : bindLabel}</span>
            </button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" variant="inverse">{title ?? bindLabel}</TooltipContent>
      </Tooltip>
    );
  }
  const EnvironmentIcon = display.environment === 'cloud' ? Cloud : Laptop;
  const stale = display.stale;
  const environmentLabel = t(`chat.binding.environment.${display.environment}`);
  const bindingLabel = stale ? t('chat.binding.stale') : display.label ?? environmentLabel;
  const ariaLabel = display.branch
    ? `${environmentLabel}: ${bindingLabel}; ${t('chat.local.branch')}: ${display.branch}`
    : `${environmentLabel}: ${bindingLabel}`;
  return (
    <button type="button" disabled={disabled || display.busy}
      aria-label={ariaLabel}
      onClick={onClick}
      className={cn(chipClass, display.warning ? 'text-status-warning' : 'text-foreground')}>
      <Tooltip delayDuration={250}>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            {display.busy
              ? <Loader2 className="size-3.5 animate-spin" />
              : display.warning
                ? <AlertTriangle className="size-3.5" />
                : <EnvironmentIcon className="size-3.5" />}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" variant="inverse">{title ?? environmentLabel}</TooltipContent>
      </Tooltip>
      <Tooltip delayDuration={250}>
        <TooltipTrigger asChild>
          <span className="inline-flex min-w-0 items-center">
            <Folder data-context-compact-icon className="size-3.5" aria-hidden="true" />
            <span data-context-label="folder" className="max-w-40 truncate">
              {bindingLabel}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" variant="inverse" className="max-w-80 break-all">
          {title ?? bindingLabel}
        </TooltipContent>
      </Tooltip>
      {display.branch && (
        <Tooltip delayDuration={250}>
          <TooltipTrigger asChild>
            <span className="inline-flex items-center gap-0.5 font-mono text-muted-foreground">
                <GitBranch className="size-3" />
                <span data-context-label="branch">{display.branch}</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" variant="inverse" className="max-w-80 break-all">
            {title ?? display.branch}
          </TooltipContent>
        </Tooltip>
      )}
      <ChevronDown className="size-3 text-muted-foreground" />
    </button>
  );
}

/**
 * Pure selector: Cloud repositories and Local workspaces, grouped.
 * Draft mode (cloudOnly) is a repository picker only — picking is
 * optional, and onPickNone is the explicit send-unbound choice.
 */
export function BindingPickerView({ repositories, workspaces, loading, error, t, onPick, cloudOnly, onPickNone, onRetry }: {
  repositories: RepositoryChoice[];
  workspaces: WorkspaceChoice[];
  loading: boolean;
  error: boolean;
  t: Translate;
  onPick: (target: BindingTarget) => void;
  cloudOnly?: boolean;
  onPickNone?: () => void;
  /** Re-request the choices after a load failure. */
  onRetry?: () => void;
}) {
  return (
    <div className="w-72 space-y-3">
      <p className="text-xs font-medium">{t('chat.binding.picker_title')}</p>
      {loading ? (
        <p className="inline-flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />{t('chat.binding.loading')}
        </p>
      ) : error ? (
        <div className="space-y-1">
          <p className="px-2 text-xs text-status-warning">{t('chat.binding.load_failed')}</p>
          {/* A load failure must not trap the draft: sending
              unbound stays available, and retry really re-requests
              instead of the copy promising it with no button. */}
          {onPickNone && (
            <button type="button" className={menuItemClass} onClick={onPickNone}>
              <span className="min-w-0 flex-1 truncate">{t('chat.binding.no_repository')}</span>
            </button>
          )}
          {onRetry && (
            <button type="button" className={menuItemClass} onClick={onRetry}>
              <span className="min-w-0 flex-1 truncate">{t('chat.binding.retry')}</span>
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Cloud className="size-3.5" />{t('chat.binding.environment.cloud')}
            </p>
            {onPickNone && (
              <button type="button" className={menuItemClass} onClick={onPickNone}>
                <span className="min-w-0 flex-1 truncate">{t('chat.binding.no_repository')}</span>
              </button>
            )}
            {repositories.length === 0 && (
              <p className="px-2 text-xs text-muted-foreground">{t('chat.binding.no_repositories')}</p>
            )}
            {repositories.map((repo) => (
              <button key={repo.id} type="button" disabled={!repo.available}
                title={repo.available ? undefined : t('chat.binding.url_only')}
                className={menuItemClass}
                onClick={() => onPick({
                  environment: 'cloud', repositoryId: repo.id, label: repo.name,
                })}>
                <span className="min-w-0 flex-1 truncate">{repo.name}</span>
                <span className="font-mono text-muted-foreground">{repo.defaultBranch}</span>
                {!repo.available && (
                  <span className="text-status-warning">{t('chat.binding.unavailable')}</span>
                )}
              </button>
            ))}
          </div>
          {!cloudOnly && (
          <div className="space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Laptop className="size-3.5" />{t('chat.binding.environment.local')}
            </p>
            {workspaces.length === 0 && (
              <p className="px-2 text-xs text-muted-foreground">{t('chat.binding.no_workspaces')}</p>
            )}
            {workspaces.map((workspace) => (
              <button key={workspace.id} type="button" className={menuItemClass}
                onClick={() => onPick({
                  environment: 'local', workspaceId: workspace.id, label: workspace.name,
                })}>
                <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
              </button>
            ))}
          </div>
          )}
          <p className="text-xs text-muted-foreground">
            {t(cloudOnly ? 'chat.binding.draft_hint' : 'chat.binding.next_message_hint')}
          </p>
        </>
      )}
    </div>
  );
}

/** Pure bound/stale/warning menu. */
export function BindingMenuView({ display, t, onRebind, onChangeBranch, onUnbind }: {
  display: BindingChipDisplay;
  t: Translate;
  onRebind: () => void;
  onChangeBranch: () => void;
  onUnbind: () => void;
}) {
  const stale = display.stale;
  return (
    <div className="w-56 space-y-1">
      {stale && (
        <p className="px-2 py-1 text-xs text-status-warning">{t('chat.binding.stale_hint')}</p>
      )}
      {display.kind === 'branch-warning' && (
        <p className="px-2 py-1 text-xs text-status-warning">
          {t('chat.binding.branch_warning_hint', { branch: display.branch ?? '' })}
        </p>
      )}
      <button type="button" className={menuItemClass} onClick={onRebind}>
        {stale ? t('chat.binding.rebind') : t('chat.binding.change')}
      </button>
      {!stale && (
        <button type="button" className={menuItemClass} onClick={onChangeBranch}>
          {t('chat.binding.change_branch')}
        </button>
      )}
      <button type="button" className={menuItemClass} onClick={onUnbind}>
        {t('chat.binding.unbind')}
      </button>
    </div>
  );
}

/** Repository picked on a cloud draft, before any session exists. */
export interface DraftRepositorySelection {
  repositoryId: string;
  label?: string;
  branch?: string;
}

export interface WorkspaceBindingChipProps {
  sessionId: string | null;
  client: typeof api;
  t: Translate;
  /** Binding from the session read; applied once initialBindingLoaded. */
  initialBinding?: SessionBinding;
  initialBindingLoaded?: boolean;
  /** Branch-missing tool results seen in the stream so far. */
  branchNotFoundCount?: number;
  /**
   * Cloud draft (no session yet): the chip is a repository selector.
   * The pick is remembered by the parent and bound atomically when
   * sending creates the session; null sends unbound. Absent handler
   * (e.g. incognito) keeps the chip disabled on a draft.
   */
  draftSelection?: DraftRepositorySelection | null;
  onDraftSelect?: (selection: DraftRepositorySelection | null) => void;
}

export function WorkspaceBindingChip({
  sessionId, client, t, initialBinding = null, initialBindingLoaded = true,
  branchNotFoundCount = 0, draftSelection = null, onDraftSelect,
}: WorkspaceBindingChipProps) {
  const draftMode = !sessionId && Boolean(onDraftSelect);
  const [state, dispatch] = useReducer(
    bindingChipReducer,
    initialBinding,
    (binding) => draftSelection
      ? bindingStateFromServer({
          environment: 'cloud',
          repositoryId: draftSelection.repositoryId,
          branch: draftSelection.branch ?? '',
          label: draftSelection.label,
        })
      : bindingStateFromServer(binding),
  );
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>('menu');
  const [branchDraft, setBranchDraft] = useState('');
  const [choices, setChoices] = useState<{
    repositories: RepositoryChoice[];
    workspaces: WorkspaceChoice[];
    loading: boolean;
    error: boolean;
    loaded: boolean;
  }>({ repositories: [], workspaces: [], loading: false, error: false, loaded: false });

  const display = bindingChipDisplay(state);
  const binding = liveBinding(state);

  // Refresh recovery: apply the session read once it lands.
  const appliedInitRef = useRef(false);
  useEffect(() => {
    // A draft has no server binding to recover; its pick is local.
    if (draftMode || !initialBindingLoaded || appliedInitRef.current) return;
    appliedInitRef.current = true;
    dispatch({ type: 'server-binding', binding: initialBinding });
  }, [draftMode, initialBindingLoaded, initialBinding]);

  // A tool reporting a missing branch turns a bound chip into a warning.
  const seenBranchFailuresRef = useRef(0);
  useEffect(() => {
    if (branchNotFoundCount > seenBranchFailuresRef.current) {
      seenBranchFailuresRef.current = branchNotFoundCount;
      dispatch({ type: 'branch-not-found' });
    }
  }, [branchNotFoundCount]);

  const loadChoices = useCallback(async () => {
    setChoices((previous) => ({ ...previous, loading: true, error: false }));
    // Draft picker is cloud repositories only; skip the workspace list.
    const [repositories, workspaces] = await Promise.allSettled([
      client.get<unknown>(REPOSITORIES_PATH),
      draftMode
        ? Promise.resolve<unknown>(null)
        : client.get<unknown>(WORKSPACES_PATH),
    ]);
    setChoices({
      repositories: repositories.status === 'fulfilled'
        ? parseRepositoryChoices(repositories.value) : [],
      workspaces: workspaces.status === 'fulfilled'
        ? parseWorkspaceChoices(workspaces.value) : [],
      loading: false,
      error: draftMode
        ? repositories.status === 'rejected'
        : repositories.status === 'rejected' && workspaces.status === 'rejected',
      loaded: true,
    });
  }, [client, draftMode]);

  useEffect(() => {
    if (open && panel === 'picker' && !choices.loaded && !choices.loading) {
      void loadChoices();
    }
  }, [open, panel, choices.loaded, choices.loading, loadChoices]);

  // The binding payload carries ids, not names; resolve the label once.
  const labelLookupRef = useRef<string | null>(null);
  useEffect(() => {
    if (draftMode || !binding || display.label) return;
    const targetId = binding.repositoryId ?? binding.workspaceId;
    if (!targetId || labelLookupRef.current === targetId) return;
    labelLookupRef.current = targetId;
    const path = binding.environment === 'cloud' ? REPOSITORIES_PATH : WORKSPACES_PATH;
    void client.get<unknown>(path).then((payload) => {
      const found = binding.environment === 'cloud'
        ? parseRepositoryChoices(payload).find((choice) => choice.id === targetId)
        : parseWorkspaceChoices(payload).find((choice) => choice.id === targetId);
      if (found) dispatch({ type: 'label-resolved', label: found.name });
    }).catch(() => undefined);
  }, [draftMode, binding, display.label, client]);

  const reportError = useCallback((error: unknown) => {
    globalToast(t(bindingErrorMessageKey(bindingErrorCode(error))), 'error');
  }, [t]);

  const bind = useCallback(async (target: BindingTarget) => {
    if (draftMode) {
      // No session row yet: remember the pick; sending creates the
      // session and binds in the same write. Nothing to PUT.
      if (target.environment !== 'cloud' || !target.repositoryId) return;
      setOpen(false);
      dispatch({
        type: 'bind-succeeded',
        binding: {
          environment: 'cloud',
          repositoryId: target.repositoryId,
          branch: target.branch ?? '',
          label: target.label,
        },
        label: target.label,
      });
      onDraftSelect?.({
        repositoryId: target.repositoryId,
        label: target.label,
        ...(target.branch ? { branch: target.branch } : {}),
      });
      return;
    }
    if (!sessionId) return;
    setOpen(false);
    dispatch({ type: 'bind-requested', target });
    try {
      const payload = await client.put<unknown>(
        workspaceBindingPath(sessionId), bindingRequestBody(target));
      const result = parseBindingMutation(payload);
      dispatch({ type: 'bind-succeeded', binding: result.binding, label: target.label });
    } catch (error) {
      dispatch({ type: 'request-failed' });
      reportError(error);
    }
  }, [draftMode, onDraftSelect, sessionId, client, reportError]);

  const unbind = useCallback(async () => {
    if (draftMode) {
      setOpen(false);
      dispatch({ type: 'unbind-succeeded' });
      onDraftSelect?.(null);
      return;
    }
    if (!sessionId) return;
    setOpen(false);
    dispatch({ type: 'unbind-requested' });
    try {
      const payload = await client.delete<unknown>(workspaceBindingPath(sessionId));
      const result = parseBindingMutation(payload);
      dispatch({ type: 'unbind-succeeded' });
    } catch (error) {
      dispatch({ type: 'request-failed' });
      reportError(error);
    }
  }, [draftMode, onDraftSelect, sessionId, client, reportError]);

  const changeBranch = useCallback(() => {
    if (!binding || !branchDraft.trim()) return;
    void bind({
      environment: binding.environment,
      workspaceId: binding.workspaceId,
      repositoryId: binding.repositoryId,
      branch: branchDraft.trim(),
      label: display.label ?? undefined,
    });
  }, [binding, branchDraft, bind, display.label]);

  const needsSession = !sessionId && !draftMode;
  const waitingInit = Boolean(sessionId) && !initialBindingLoaded;

  return (
    <Popover open={open} onOpenChange={(next) => {
      setOpen(next);
      if (next) setPanel(display.environment === null ? 'picker' : 'menu');
    }}>
      <PopoverTrigger asChild>
        <span>
          <WorkspaceBindingChipView
            display={display}
            t={t}
            disabled={needsSession || waitingInit}
            title={needsSession ? t('chat.binding.needs_session') : undefined}
          />
        </span>
      </PopoverTrigger>
      <PopoverContent className="p-2">
        {panel === 'picker' && (
          <BindingPickerView
            repositories={choices.repositories}
            workspaces={choices.workspaces}
            loading={choices.loading}
            error={choices.error}
            t={t}
            onPick={(target) => void bind(target)}
            cloudOnly={draftMode}
            onPickNone={draftMode ? () => void unbind() : undefined}
            onRetry={() => void loadChoices()}
          />
        )}
        {panel === 'menu' && (
          <BindingMenuView
            display={display}
            t={t}
            onRebind={() => setPanel('picker')}
            onChangeBranch={() => {
              setBranchDraft(display.branch ?? '');
              setPanel('branch');
            }}
            onUnbind={() => void unbind()}
          />
        )}
        {panel === 'branch' && (
          <div className="w-56 space-y-2 p-1">
            <label className="block text-xs font-medium" htmlFor="binding-branch">
              {t('chat.binding.branch')}
            </label>
            <input id="binding-branch" value={branchDraft}
              onChange={(event) => setBranchDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') changeBranch(); }}
              className="w-full rounded-md border bg-transparent px-2 py-1.5 font-mono text-xs" />
            <button type="button" disabled={!branchDraft.trim()}
              className={cn(menuItemClass, 'justify-center border')}
              onClick={changeBranch}>
              {t('chat.binding.change_branch')}
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
