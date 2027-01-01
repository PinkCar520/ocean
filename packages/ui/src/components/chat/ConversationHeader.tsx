import { useEffect, useRef, useState } from 'react';
import { HeaderIconButton } from './HeaderIconButton';
import { CHAT_OVERLAY_SURFACE, CHAT_OVERLAY_ROW, OVERLAY_TITLE } from '../ui/overlay-styles';
import { Brain, Check, ChevronDown, FolderMinus, FolderPlus, Link, Pencil, Share2, Pin, PinOff, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api-client';
import { ConversationInvites, type ShareOwner } from './ConversationInvites';
import type { ConversationSummary } from '../../lib/useConversations';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from '../ui/popover';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '../ui/dropdown-menu';

import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';

type Metadata = Pick<ConversationSummary, 'pinned' | 'projectId'>;
type Project = { id: string; name: string };

interface Props {
  sessionId: string | null;
  conversation?: ConversationSummary;
  shareLeafId?: string;
  shareOwner?: ShareOwner;
  link?: (id: string) => string;
  rename?: (id: string, title: string) => Promise<void>;
  remove?: (id: string) => Promise<void>;
  update?: (id: string, metadata: Metadata) => Promise<void>;
  /** Memory off for this chat: slashed memory icon beside the title
   *  (Anthropic shape); memory on shows no icon. */
  memoryOff?: boolean;
  /** Sharing publishes the server copy of the conversation. A local run has no
   *  server copy to publish, so the entry is hidden instead of failing. */
  shareable?: boolean;
}

export function ConversationHeader({ sessionId, conversation, shareLeafId, shareOwner, link, rename, remove, update, memoryOff, shareable = true }: Props) {
  const { t } = useTranslation();
  const title = conversation?.title || t('sidebar.new_chat', 'New Chat');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState('');
  const [projectError, setProjectError] = useState('');
  const projectTriggerRef = useRef<HTMLDivElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const [draftTitle, setDraftTitle] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLButtonElement>(null);
  const focusTitleRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [projects, setProjects] = useState<Project[] | null>(null);

  const projectId = conversation?.projectId;
  const projectName = projects?.find(project => project.id === projectId)?.name;
  const visibleProjects = projects?.filter(project => project.name.toLocaleLowerCase().includes(projectQuery.trim().toLocaleLowerCase()));

  useEffect(() => {
    // Local-only sessions have no server project choices (§6).
    if (!sessionId || conversation?.source === 'local' || (!projectOpen && !projectId)) return;
    const abort = new AbortController();
    api.get<{ data: Project[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/project-choices`, { signal: abort.signal })
      .then(result => { if (!abort.signal.aborted) setProjects(result.data); })
      .catch(() => { if (!abort.signal.aborted) setProjectError(t('chat.header.failed')); });
    return () => abort.abort();
  }, [projectOpen, projectId, sessionId, t, conversation?.source]);

  async function perform(operation: () => Promise<void>, success?: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await operation();
      setNotice(success ?? '');
      setDeleteOpen(false);
    } catch {
      setError(t('chat.header.failed'));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (draftTitle !== null && document.activeElement !== titleInputRef.current) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    } else if (draftTitle === null && focusTitleRef.current) {
      focusTitleRef.current = false;
      titleRef.current?.focus();
    }
  }, [draftTitle]);

  function beginRename() {
    if (!sessionId || !rename || busy) return;
    setError('');
    setNotice('');
    setDraftTitle(title);
  }

  function finishRename() {
    focusTitleRef.current = true;
    setDraftTitle(null);
  }

  async function saveTitle() {
    const nextTitle = draftTitle?.trim();
    if (!sessionId || !rename || busy || !nextTitle) return;
    if (nextTitle === title) {
      finishRename();
      return;
    }
    await perform(async () => {
      await rename(sessionId, nextTitle);
      finishRename();
    });
  }

  function showProjectMenu(open: boolean) {
    setProjectOpen(open);
    if (open) {
      setProjectQuery('');
      setProjectError('');
    }
  }

  async function changeProject(nextProjectId: string | null) {
    if (!sessionId || !update || busy) return;
    if (nextProjectId === projectId) {
      setMenuOpen(false);
      setProjectOpen(false);
      return;
    }
    setBusy(true);
    setProjectError('');
    setError('');
    try {
      await update(sessionId, { projectId: nextProjectId });
      setMenuOpen(false);
      setProjectOpen(false);
    } catch {
      setProjectError(t('chat.header.failed'));
    } finally {
      setBusy(false);
    }
  }

  function openDelete() {
    setError('');
    setNotice('');
    setProjectOpen(false);
    setMenuOpen(false);
    setDeleteOpen(true);
  }

  const control = 'titlebar-no-drag pointer-events-auto flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50';
  const actionItem = `${CHAT_OVERLAY_ROW} min-h-9 gap-2.5 px-2.5 py-1.5 text-sm focus:text-foreground`;
  const shareLabel = t('chat.header.share');

  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        {projectName && (
          <>
            <span className="titlebar-no-drag max-w-[35%] shrink-0 truncate text-sm text-muted-foreground" title={projectName}>
              {projectName}
            </span>
            <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">/</span>
          </>
        )}
        {draftTitle === null ? (
          <Tooltip disableHoverableContent>
            <TooltipTrigger asChild>
              <button
                ref={titleRef}
                type="button"
                disabled={!sessionId || !rename || busy}
                className={`${control} min-w-0 font-medium`}
                aria-label={`${t('sidebar.rename')}: ${title}`}
                onDoubleClick={beginRename}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    beginRename();
                  }
                }}
              >
                <span className="min-w-0 truncate">{title}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent variant="inverse" side="bottom" className="max-w-80 break-words">{title}</TooltipContent>
          </Tooltip>
        ) : (
          <input
            ref={titleInputRef}
            aria-label={t('sidebar.rename')}
            className="titlebar-no-drag pointer-events-auto w-64 min-w-0 rounded-lg border border-border bg-background px-2 py-1.5 text-sm font-medium outline-none focus:border-primary"
            value={draftTitle}
            readOnly={busy}
            onChange={event => setDraftTitle(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Enter') void saveTitle();
                else if (!busy) {
                  setError('');
                  finishRename();
                }
              }
            }}
          />
        )}
        {memoryOff && (
          <span
            data-memory-off-icon
            role="img"
            aria-label={t('chat.memory_off')}
            title={t('chat.memory_off')}
            className="titlebar-no-drag pointer-events-auto relative inline-flex shrink-0 items-center justify-center text-muted-foreground"
          >
            <Brain size={16} aria-hidden="true" />
            <span aria-hidden="true" className="absolute left-1/2 top-1/2 h-px w-5 -translate-x-1/2 -translate-y-1/2 -rotate-45 bg-current" />
          </span>
        )}
        <DropdownMenu open={menuOpen} onOpenChange={open => {
          setMenuOpen(open);
          if (!open) {
            setProjectOpen(false);
            setProjectError('');
          }
        }}>
          <Tooltip disableHoverableContent>
            <DropdownMenuTrigger asChild>
              <TooltipTrigger asChild>
                <button type="button" disabled={!sessionId || draftTitle !== null} className={`${control} shrink-0`} aria-label={t('chat.header.actions')}>
                  <ChevronDown size={15} className="text-muted-foreground" />
                </button>
              </TooltipTrigger>
            </DropdownMenuTrigger>
            <TooltipContent variant="inverse" side="bottom">{t('chat.header.actions')}</TooltipContent>
          </Tooltip>
          {sessionId && (
            <DropdownMenuContent align="start" sideOffset={6} collisionPadding={8} onCloseAutoFocus={event => {
              if (deleteOpen) {
                event.preventDefault();
              } else if (titleInputRef.current) {
                event.preventDefault();
                titleInputRef.current.focus();
              }
            }} className={`${CHAT_OVERLAY_SURFACE} titlebar-no-drag w-44 min-w-0 max-w-[calc(100vw-1rem)] p-1 text-foreground`}>
              <DropdownMenuItem className={actionItem} disabled={!update || busy} onSelect={() => update && void perform(() => update(sessionId, { pinned: !conversation?.pinned }))}>
                {conversation?.pinned ? <PinOff size={16} /> : <Pin size={16} />}
                {t(conversation?.pinned ? 'sidebar.unpin' : 'sidebar.pin')}
              </DropdownMenuItem>
              <DropdownMenuItem className={actionItem} disabled={!rename || busy} onSelect={beginRename}><Pencil size={16} />{t('sidebar.rename')}</DropdownMenuItem>
              {conversation?.source !== 'local' && (
              <DropdownMenuSub open={projectOpen} onOpenChange={showProjectMenu}>
                <DropdownMenuSubTrigger ref={projectTriggerRef} disabled={!update || busy} className={`${actionItem} [&>svg]:size-4 [&>svg]:shrink-0 data-[disabled]:opacity-50`}>
                  <FolderPlus size={16} />
                  {t(projectId ? 'chat.header.changeProject' : 'chat.header.project')}
                </DropdownMenuSubTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuSubContent
                    ref={projectMenuRef}
                    collisionPadding={8}
                    className={`${CHAT_OVERLAY_SURFACE} titlebar-no-drag w-64 max-w-[calc(100vw-1rem)] p-1 text-foreground`}
                    onEscapeKeyDown={event => {
                      event.preventDefault();
                      setProjectOpen(false);
                      projectTriggerRef.current?.focus();
                    }}
                  >
                    <input
                      type="text"
                      aria-label={t('chat.header.searchProjects')}
                      placeholder={t('chat.header.searchProjects')}
                      className="w-full rounded-md px-2.5 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                      value={projectQuery}
                      onChange={event => setProjectQuery(event.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Escape' || event.key === 'Tab') return;
                        event.stopPropagation();
                        if (!event.nativeEvent.isComposing && event.key === 'ArrowDown') {
                          event.preventDefault();
                          projectMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus();
                        }
                      }}
                    />
                    <DropdownMenuSeparator className="mx-0 bg-border" />
                    <div className="max-h-64 overflow-y-auto">
                      {visibleProjects?.map(project => (
                        <DropdownMenuItem
                          className={actionItem}
                          key={project.id}
                          disabled={busy}
                          onSelect={event => {
                            event.preventDefault();
                            void changeProject(project.id);
                          }}
                        >
                          <span className="min-w-0 flex-1 truncate">{project.name}</span>
                          {project.id === projectId && <Check size={16} aria-label={t('chat.header.currentProject')} className="shrink-0 text-primary" />}
                        </DropdownMenuItem>
                      ))}
                      {!projectError && !visibleProjects?.length && (
                        <p role="status" className="px-2.5 py-2 text-sm text-muted-foreground">
                          {t(!projects ? 'chat.header.loadingProjects' : projectQuery.trim() ? 'chat.header.noProjectMatches' : 'chat.header.noProjects')}
                        </p>
                      )}
                    </div>
                    {projectError && <p role="alert" className="px-2.5 py-2 text-xs text-destructive">{projectError}</p>}
                  </DropdownMenuSubContent>
                </DropdownMenuPortal>
              </DropdownMenuSub>
              )}
              {projectId && conversation?.source !== 'local' && (
                <DropdownMenuItem className={actionItem} disabled={!update || busy} onSelect={event => {
                  event.preventDefault();
                  void changeProject(null);
                }}>
                  <FolderMinus size={16} />{t('chat.header.removeProject')}
                </DropdownMenuItem>
              )}
              {!projectOpen && projectError && <p role="alert" className="px-2 py-1 text-xs text-destructive">{projectError}</p>}
              <DropdownMenuItem className={actionItem} disabled={!link || busy} onSelect={() => link && void perform(() => navigator.clipboard.writeText(link(sessionId)), t('chat.header.linkCopied'))}>
                <Link size={16} />{t('chat.header.copyLink')}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="mx-0 bg-border" />
              <DropdownMenuItem disabled={!remove || busy} className={`${actionItem} text-destructive focus:text-destructive`} onSelect={openDelete}>
                <Trash2 size={16} />{t('sidebar.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          )}
        </DropdownMenu>
        <span role="status" className="titlebar-no-drag shrink-0 text-xs text-muted-foreground">{notice || (!deleteOpen && error)}</span>
      </div>
      {shareable && conversation?.source !== 'local' && (
      <Popover modal={false}>
        <Tooltip disableHoverableContent>
          <PopoverTrigger asChild>
            <TooltipTrigger asChild>
              <HeaderIconButton disabled={!sessionId} aria-label={shareLabel}>
                <Share2 size={16} />
              </HeaderIconButton>
            </TooltipTrigger>
          </PopoverTrigger>
          <TooltipContent variant="inverse" side="bottom">{shareLabel}</TooltipContent>
        </Tooltip>
        <PopoverContent aria-label={shareLabel} align="end" sideOffset={6} collisionPadding={12} className={`${CHAT_OVERLAY_SURFACE} titlebar-no-drag pointer-events-auto w-[27rem] max-w-[calc(100vw-1.5rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-0 text-foreground`}>
          <div className="space-y-1 px-4 pt-4">
            <div className="flex items-center justify-between gap-3">
              <p className={OVERLAY_TITLE}>{shareLabel}</p>
              <PopoverClose asChild>
                <button type="button" className={`${CHAT_OVERLAY_ROW} grid size-7 shrink-0 cursor-pointer place-items-center p-0 text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary [&>svg]:size-4`} aria-label={t('chat.header.closeShare')} title={t('chat.header.closeShare')}>
                  <X size={20} />
                </button>
              </PopoverClose>
            </div>
            <p className="text-sm leading-relaxed text-muted-foreground">{t('chat.header.inviteDescription')}</p>
          </div>
          {sessionId && link && (
            <ConversationInvites sessionId={sessionId} leafId={shareLeafId} getLink={link} owner={shareOwner} />
          )}
        </PopoverContent>
      </Popover>
      )}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={visible => { if (!visible && !busy) setDeleteOpen(false); }}
        className="titlebar-no-drag"
        title={t('sidebar.delete_chat_title')}
        description={t('sidebar.delete_chat_desc', { title })}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('common.delete')}
        busy={busy}
        error={error}
        onConfirm={sessionId && remove ? () => void perform(() => remove(sessionId)) : undefined}
      />
    </>
  );
}
