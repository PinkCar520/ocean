import React, { useState, useRef, useEffect, useSyncExternalStore } from 'react';
import { useSidebarPreview } from '../lib/useSidebarPreview';
import { SidebarToggle } from './chat/SidebarToggle';
import { UI_LAYER } from './ui/layers';
import { ConfirmDialog } from './ui/confirm-dialog';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  Plus,
  FolderOpen,
  Compass,
  FolderRoot,
  GitBranch,
  GitMerge,
  BookOpen,
  MoreHorizontal,
  Star,
  Pin,
  PinOff,
  ChevronDown,
  Pencil,
  Trash2,
  X,
  ChevronUp,
  History,
  Search,
  Terminal,
  Archive,
  ArchiveRestore,
  Download,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { useTranslation } from 'react-i18next';
import { GlobalSearchModal } from './GlobalSearchModal';
import { NodeStatusIndicator } from './NodeStatusIndicator';
import { useProjects } from '../lib/useProjects';
import { ProjectCreateModal } from './ProjectCreateModal';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from './ui/dropdown-menu';
import type { ConversationSummary } from '../lib/useConversations';
import type {
  SessionActionError, SessionListError,
} from '../lib/session-reliability';
import { cliSyncBadge } from '../lib/cli-sync';
import {
  loadLocalWorktrees, type LocalUnreadableFile,
} from '../lib/local-session';
import { isLifeConversation } from '../lib/space-filter';
import {
  attentionDot, attentionStore,
} from '../lib/notification-reliability';

/** Running / pending-approval / unread dot for one row
 * (notification-reliability §1): approval breathes in warning,
 * running is brand, unread is a solid foreground dot. */
function AttentionDot({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const attention = useSyncExternalStore(
    attentionStore.subscribe,
    () => attentionStore.getSession(sessionId),
    () => undefined,
  );
  const dot = attentionDot(attention);
  if (!dot) return null;
  return (
    <span
      data-attention-dot={dot}
      role="img"
      aria-label={t(`sidebar.attention_${dot}`)}
      title={t(`sidebar.attention_${dot}`)}
      className={cn(
        'h-2 w-2 shrink-0 rounded-full',
        dot === 'approval' && 'animate-pulse bg-status-warning',
        dot === 'running' && 'bg-primary',
        dot === 'unread' && 'bg-foreground',
      )}
    />
  );
}

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  isCollapsed: boolean;
  onToggle: () => void;
  activeMainTab: string;
  onMainTabChange: (id: string) => void;
  onOpenProject?: (id: string) => void;
  onOpenSettings: () => void;
  onAccountMenuEnter?: () => void;
  onAccountMenuLeave?: () => void;
  onNewChat: () => void;
  conversations?: ConversationSummary[];
  currentChatId?: string | null;
  onLoadConversation?: (id: string) => void;
  onRenameConversation?: (id: string, title: string) => void;
  onDeleteConversation?: (id: string) => void;
  onPinConversation?: (id: string, pinned: boolean) => void;
  user?: any;
  onLogout?: () => void;
  token?: string | null;
}



const chatDragType = 'application/x-ocean-conversation';

// ── Single conversation row ──
function ChatRow({
  chat,
  isActive,
  worktreeBranch,
  onLoad,
  onRename,
  onDelete,
  onPin,
  onArchiveToggle,
  onExport,
}: {
  chat: ConversationSummary;
  isActive: boolean;
  /** Managed-worktree branch for local worktree sessions (overlay);
   * undefined for ordinary sessions. '' before the branch reports. */
  worktreeBranch?: string;
  onLoad: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
  onPin: () => void;
  onArchiveToggle?: () => void;
  onExport?: () => void;
}) {
  const { t } = useTranslation();
  const [isHovered, setIsHovered] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [expandedDateGroups, setExpandedDateGroups] = useState<Record<string, boolean>>({});
  const [renameValue, setRenameValue] = useState(chat.title);
  const renameRef = useRef<HTMLInputElement>(null);

  // Focus input when rename mode activates
  useEffect(() => {
    if (isRenaming) {
      setRenameValue(chat.title);
      setTimeout(() => renameRef.current?.select(), 50);
    }
  }, [isRenaming]);

  const commitRename = () => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== chat.title) {
      onRename(trimmed);
    }
    setIsRenaming(false);
  };

  const cancelRename = () => {
    setRenameValue(chat.title);
    setIsRenaming(false);
  };

  const [menuOpen, setMenuOpen] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  if (isRenaming) {
    return (
      <div className="px-2">
        <div className="w-full px-3 py-1.5 rounded-[12px] bg-card ring-2 ring-primary/30 shadow-sm flex items-center gap-2">
          {chat.pinned && (
            <Pin className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
          )}
          <input
            ref={renameRef}
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename();
              if (e.key === 'Escape') cancelRename();
            }}
            className="flex-1 bg-transparent text-[13px] font-medium text-foreground outline-none min-w-0"
            autoFocus
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className="relative group"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onDoubleClick={() => setIsRenaming(true)}
    >
      <button
        onClick={onLoad}
        draggable={!chat.pinned}
        onDragStart={event => {
          event.dataTransfer.setData(chatDragType, chat.id);
          event.dataTransfer.effectAllowed = 'move';
        }}
        title={chat.title}
        className={cn(
          'w-full text-left px-2.5 py-1.5 text-[13px] font-medium rounded-[8px] transition-all flex items-center gap-2 min-w-0',
          isActive
            ? 'bg-foreground/[0.06] text-foreground'
            : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
        )}
      >
        {chat.pinned && (
          <Pin className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate flex-1">{chat.title}</span>
        <AttentionDot sessionId={chat.id} />
        {isLifeConversation(chat) && (
          <span className="shrink-0 inline-flex items-center rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {t('space.life', '生活')}
          </span>
        )}
        {worktreeBranch !== undefined && (
          <span
            data-worktree-badge
            title={worktreeBranch
              ? `${t('chat.local.worktree_branch')} ${worktreeBranch}`
              : t('chat.local.worktree')}
            className="shrink-0 inline-flex items-center gap-1 rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
          >
            <GitBranch className="w-3 h-3" />
            {t('chat.local.worktree')}
          </span>
        )}
        {cliSyncBadge(chat) && (
          <span
            title={t('sidebar.cli_synced_hint')}
            className="shrink-0 inline-flex items-center gap-1 rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
          >
            <Terminal className="w-3 h-3" />
            {t('sidebar.cli_synced')}
          </span>
        )}
      </button>

      {/* Three-dot trigger — using standard DropdownMenu for reliability */}
      {(isHovered || menuOpen || isActive) && (
        <div className="absolute right-4 top-1/2 -translate-y-1/2 z-[60]">
          <DropdownMenu onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                className={cn(
                  'p-1.5 rounded-lg transition-all outline-none',
                  menuOpen
                    ? 'text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
            </DropdownMenuTrigger>

            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onClick={onPin} className="gap-3 py-1.5 cursor-pointer">
                {chat.pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
                <span>{t(chat.pinned ? 'sidebar.unpin' : 'sidebar.pin')}</span>
              </DropdownMenuItem>

              <DropdownMenuItem onClick={() => setIsRenaming(true)} className="gap-3 py-1.5 cursor-pointer">
                <Pencil className="w-4 h-4 text-muted-foreground" />
                <span>{t('sidebar.rename')}</span>
              </DropdownMenuItem>

              {onArchiveToggle && (
                <DropdownMenuItem onClick={onArchiveToggle} className="gap-3 py-1.5 cursor-pointer">
                  {chat.status === 'archived'
                    ? <ArchiveRestore className="w-4 h-4 text-muted-foreground" />
                    : <Archive className="w-4 h-4 text-muted-foreground" />}
                  <span>{t(chat.status === 'archived'
                    ? 'sidebar.restore' : 'sidebar.archive')}</span>
                </DropdownMenuItem>
              )}

              {onExport && (
                <DropdownMenuItem onClick={onExport} className="gap-3 py-1.5 cursor-pointer">
                  <Download className="w-4 h-4 text-muted-foreground" />
                  <span>{t('sidebar.export_markdown')}</span>
                </DropdownMenuItem>
              )}

              <DropdownMenuSeparator />

              <DropdownMenuItem onClick={() => setIsConfirmOpen(true)} className="gap-3 py-1.5 text-status-danger focus:text-status-danger focus:bg-status-danger-tint/10 cursor-pointer">
                <Trash2 className="w-4 h-4" />
                <span>{t('sidebar.delete')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      <ConfirmDialog
        open={isConfirmOpen}
        onOpenChange={setIsConfirmOpen}
        title={t('sidebar.delete_chat_title')}
        description={t('sidebar.delete_chat_desc', { title: chat.title })}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('common.delete')}
        onConfirm={() => {
          onDelete();
          setIsConfirmOpen(false);
        }}
      />
    </div>
  );
}

// ── Main Sidebar ──
import { useWorkspace, type ProjectCategory } from '../contexts/WorkspaceContext';
import { api } from '../lib/api-client';

function projectLocalPath(project: any): string | undefined {
  const match = project.description?.match(/\(path:(.*?)\)/);
  return match?.[1] || undefined;
}

/** Default permanent-worktree name from the project name. */
function worktreeNameSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64)
    .replace(/[._-]+$/, '');
  return slug || 'project';
}

/**
 * Project row with the full organisation menu
 * (docs/specs/settings-configuration.md §3): pin, permanent
 * worktree, rename and archive all persist through the gateway;
 * failures surface inline and the list resyncs from the server.
 */
function ProjectRow({
  project,
  isActive,
  onClick,
  onChanged,
  client = api,
}: {
  project: any;
  isActive: boolean;
  onClick: () => void;
  onChanged?: () => void;
  client?: typeof api;
}) {
  const { t } = useTranslation();
  const [isHovered, setIsHovered] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(project.name);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [worktreeDialogOpen, setWorktreeDialogOpen] = useState(false);
  const [worktreeName, setWorktreeName] = useState('');
  const [creatingWorktree, setCreatingWorktree] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isRenaming) {
      setRenameValue(project.name);
      setTimeout(() => renameRef.current?.select(), 50);
    }
  }, [isRenaming, project.name]);

  const patchProject = async (patch: Record<string, unknown>) => {
    const result = await client.patch<any>(
      `/api/knowledge-projects/${project.id}`, patch);
    if (result?.success === false) {
      throw new Error(result.error || t('sidebar.project.action_failed'));
    }
    onChanged?.();
  };

  const runAction = async (action: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err: any) {
      setError(err?.message || t('sidebar.project.action_failed'));
      onChanged?.();
    }
  };

  const commitRename = () => {
    const trimmed = renameValue.trim();
    setIsRenaming(false);
    if (!trimmed || trimmed === project.name) return;
    void runAction(() => patchProject({ name: trimmed }));
  };

  const localPath = projectLocalPath(project);
  const bridge = (window as any).api;
  const canCreateWorktree = Boolean(localPath && bridge?.createLocalWorktree);
  const worktreeDisabledReason = !localPath
    ? t('sidebar.project.worktree_no_path')
    : !bridge?.createLocalWorktree
      ? t('sidebar.project.worktree_desktop_only')
      : undefined;

  // Reveal is a desktop-only, local-path action: the web surface
  // has no file manager to open, and the gateway must never be
  // asked to reveal a path on the server. Disabled with a reason
  // instead of falling back to a wrong-face endpoint.
  const canReveal = Boolean(localPath && bridge?.revealInFinder);
  const revealDisabledReason = !localPath
    ? t('sidebar.project.worktree_no_path')
    : !bridge?.revealInFinder
      ? t('sidebar.project.worktree_desktop_only')
      : undefined;
  const handleReveal = (targetPath?: string) => {
    const path = targetPath || localPath;
    if (!path || !bridge?.revealInFinder) return;
    void runAction(async () => {
      const res = await bridge.revealInFinder(path);
      if (res && res.success === false) {
        throw new Error(res.error || t('sidebar.project.action_failed'));
      }
    });
  };

  const createWorktree = async () => {
    if (!localPath || creatingWorktree) return;
    setCreatingWorktree(true);
    setError(null);
    try {
      const info = await bridge.createLocalWorktree(
        localPath, worktreeName.trim() || worktreeNameSlug(project.name));
      await patchProject({
        worktreePath: info.path,
        worktreeBranch: info.branch,
      });
      setNotice(t(info.created
        ? 'sidebar.project.worktree_created'
        : 'sidebar.project.worktree_exists', { branch: info.branch }));
      setWorktreeDialogOpen(false);
    } catch (err: any) {
      setError(err?.message || t('sidebar.project.action_failed'));
    } finally {
      setCreatingWorktree(false);
    }
  };

  if (isRenaming) {
    return (
      <div className="px-2 pl-6 mt-1">
        <div className="w-full px-3 py-1.5 rounded-[12px] bg-card ring-2 ring-primary/30 shadow-sm flex items-center gap-2">
          <input
            ref={renameRef}
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename();
              if (e.key === 'Escape') setIsRenaming(false);
            }}
            className="flex-1 bg-transparent text-[12px] font-medium text-foreground outline-none min-w-0"
            autoFocus
          />
        </div>
      </div>
    );
  }

  const displayName = project.name || 'Untitled';
  const archived = Boolean(project.archivedAt);

  return (
    <div
      className="relative group pl-6 pr-2 mt-0.5"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onDoubleClick={() => setIsRenaming(true)}
    >
      <button
        onClick={onClick}
        title={displayName}
        className={cn(
          'w-full text-left px-2.5 py-1.5 text-[12px] font-medium rounded-[8px] transition-all flex items-center gap-2 min-w-0',
          archived && 'opacity-60',
          isActive
            ? 'bg-foreground/[0.06] text-foreground'
            : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
        )}
      >
        {project.pinned
          ? <Pin className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
          : <FolderRoot className="w-3.5 h-3.5 shrink-0 opacity-70" />}
        <span className="truncate flex-1">{displayName}</span>
        {project.worktreeBranch && (
          <GitBranch className="w-3 h-3 shrink-0 text-muted-foreground/70" />
        )}
      </button>
      {error && (
        <p role="alert" className="px-2.5 py-1 text-[11px] text-destructive">{error}</p>
      )}
      {notice && (
        <p role="status" className="px-2.5 py-1 text-[11px] text-status-success">{notice}</p>
      )}

      {(isHovered || menuOpen) && (
        <div className="absolute right-4 top-1/2 -translate-y-1/2 z-[60]">
          <DropdownMenu onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                aria-label={`${displayName} menu`}
                className={cn(
                  'p-1 rounded-md transition-all outline-none',
                  menuOpen
                    ? 'text-primary bg-foreground/5'
                    : 'text-muted-foreground hover:text-foreground hover:bg-foreground/10'
                )}
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
            </DropdownMenuTrigger>

            <DropdownMenuContent align="end" className="w-56 py-1.5">
              <DropdownMenuItem
                onClick={() => void runAction(() =>
                  patchProject({ pinned: !project.pinned }))}
                className="gap-3 py-2 cursor-pointer font-medium text-[13px]"
              >
                {project.pinned
                  ? <PinOff className="w-4 h-4 text-muted-foreground" />
                  : <Star className="w-4 h-4 text-muted-foreground" />}
                <span>{t(project.pinned
                  ? 'sidebar.project.unpin' : 'sidebar.project.pin')}</span>
              </DropdownMenuItem>

              <DropdownMenuItem
                disabled={!canReveal}
                title={revealDisabledReason}
                onClick={() => handleReveal()}
                className="gap-3 py-2 cursor-pointer font-medium text-[13px]"
              >
                <FolderOpen className="w-4 h-4 text-muted-foreground" />
                <span>{t('sidebar.project.reveal')}</span>
              </DropdownMenuItem>

              {project.worktreePath ? (
                <DropdownMenuItem
                  disabled={!bridge?.revealInFinder}
                  title={bridge?.revealInFinder ? undefined : t('sidebar.project.worktree_desktop_only')}
                  onClick={() => handleReveal(project.worktreePath)}
                  className="gap-3 py-2 cursor-pointer font-medium text-[13px]"
                >
                  <GitMerge className="w-4 h-4 text-muted-foreground" />
                  <span className="truncate">
                    {t('sidebar.project.worktree_branch', {
                      branch: project.worktreeBranch ?? '',
                    })}
                  </span>
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  disabled={!canCreateWorktree}
                  title={worktreeDisabledReason}
                  onClick={() => {
                    setWorktreeName(worktreeNameSlug(project.name));
                    setError(null);
                    setWorktreeDialogOpen(true);
                  }}
                  className="gap-3 py-2 cursor-pointer font-medium text-[13px]"
                >
                  <GitMerge className="w-4 h-4 text-muted-foreground" />
                  <span>{t('sidebar.project.create_worktree')}</span>
                </DropdownMenuItem>
              )}

              <DropdownMenuItem
                onClick={() => setIsRenaming(true)}
                className="gap-3 py-2 cursor-pointer font-medium text-[13px]"
              >
                <Pencil className="w-4 h-4 text-muted-foreground" />
                <span>{t('sidebar.project.rename')}</span>
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              <DropdownMenuItem
                onClick={() => void runAction(() =>
                  patchProject({ archived: !archived }))}
                className="gap-3 py-2 cursor-pointer font-medium text-[13px]"
              >
                {archived
                  ? <ArchiveRestore className="w-4 h-4 text-muted-foreground" />
                  : <BookOpen className="w-4 h-4 text-muted-foreground" />}
                <span>{t(archived
                  ? 'sidebar.project.restore' : 'sidebar.project.archive')}</span>
              </DropdownMenuItem>

              <DropdownMenuItem
                onClick={() => setConfirmRemoveOpen(true)}
                className="gap-3 py-2 text-status-danger focus:text-status-danger focus:bg-status-danger-tint/10 cursor-pointer font-medium text-[13px]"
              >
                <Trash2 className="w-4 h-4" />
                <span>{t('sidebar.project.remove')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      <Dialog open={worktreeDialogOpen} onOpenChange={setWorktreeDialogOpen}>
        <DialogContent className="max-w-md" aria-describedby={undefined}>
          <DialogHeader className="pr-8 text-left">
            <DialogTitle>{t('sidebar.project.worktree_name_title')}</DialogTitle>
            <DialogDescription>
              {t('sidebar.project.worktree_name_desc')}
            </DialogDescription>
          </DialogHeader>
          <div>
            <label className="mb-1 block text-sm font-medium text-foreground">
              {t('sidebar.project.worktree_name')}
            </label>
            <Input
              value={worktreeName}
              onChange={(event) => setWorktreeName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void createWorktree();
              }}
              className="h-10 rounded-xl font-mono text-sm"
            />
            {error && (
              <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setWorktreeDialogOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={creatingWorktree || !worktreeName.trim()}
              onClick={() => void createWorktree()}
            >
              {t('sidebar.project.worktree_create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmRemoveOpen}
        onOpenChange={setConfirmRemoveOpen}
        title={t('sidebar.project.remove_title')}
        description={t('sidebar.project.remove_desc', { name: displayName })}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('sidebar.project.remove')}
        onConfirm={() => {
          setConfirmRemoveOpen(false);
          void runAction(async () => {
            const result = await client.delete<any>(
              `/api/knowledge-projects/${project.id}`);
            if (result?.success === false) {
              throw new Error(result.error || t('sidebar.project.action_failed'));
            }
            onChanged?.();
          });
        }}
      />
    </div>
  );
}

function ProjectQuickAddDropdown({ onCreated, client = api }: { onCreated?: (project: { id: string; name: string }) => void; client?: typeof api }) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [isNaming, setIsNaming] = useState(false);

  const handlePickLocalPath = async () => {
    try {
      let path = '';
      if ((window as any).api?.openFolderPicker) {
        const res = await (window as any).api.openFolderPicker();
        if (res.success && res.path) path = res.path;
      } else {
        const res = await client.post<any>('/api/user/node/open-folder-picker');
        if (res.success && res.path) path = res.path;
      }

      if (path) {
        // 用最后的文件夹名作为项目名
        const name = path.split(/[/\\]/).pop() || 'Imported Project';
        const result = await client.post<{ success: boolean; data?: { id: string; name: string } }>('/api/knowledge-projects', {
          name,
          category: 'Engineering',
          description: `(path:${path})`
        });
        if (!result.success || !result.data?.id) throw new Error('Project import failed.');
        onCreated?.({ id: result.data.id, name: result.data.name || name });
      }
    } catch (err) {
      console.error('Failed to trigger local picker:', err);
      alert('无法调起本地助手。请确保 Ocean 本地助手（Daemon）已启动并处于登录状态。');
    }
    setMenuOpen(false);
  };

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button className="absolute right-2 opacity-0 group-hover:opacity-100 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-foreground/10 transition-all z-10">
            <Plus className="w-3.5 h-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right" className="w-56">
          <DropdownMenuItem onClick={() => { setMenuOpen(false); setIsNaming(true); }} className="gap-3 py-2 cursor-pointer font-medium">
            <FolderRoot className="w-4 h-4 text-muted-foreground" />
            <span>{t('projects.new_button', 'New project')}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ProjectCreateModal 
        isOpen={isNaming} 
        onClose={() => setIsNaming(false)} 
        client={client}
        onCreated={(project) => {
          setIsNaming(false);
          onCreated?.(project);
        }} 
      />
    </>
  );
}

interface SidebarProps {
  // ... other props
  onOpenSearch?: () => void; // 新增可选 prop
}

export function Sidebar({
  resourceClient = api,
  isOpen,
  onClose,
  isCollapsed,
  isFullscreen = false,
  isElectron: isElectronProp,
  onToggle,
  activeMainTab,
  onMainTabChange,
  onOpenProject,
  onOpenSettings,
  onAccountMenuEnter,
  onAccountMenuLeave,
  onOpenSearch, // 接收
  onNewChat,
  conversations,
  currentChatId,
  onLoadConversation,
  onRenameConversation,
  onDeleteConversation,
  onPinConversation,
  archivedConversations,
  listError,
  actionError,
  onRetryList,
  onRetryAction,
  onArchiveConversation,
  onRestoreConversation,
  onExportConversation,
  onSearchConversations,
  initialProjects,
  user,
  onLogout,
  token
}: any) {
  const { t, i18n } = useTranslation();
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
  const { projects, fetchProjects: fetchProjectsData } = useProjects(initialProjects, resourceClient);
  const { activeProject, setActiveProjectId } = useWorkspace();
  const selectProject = (id: string) => {
    setActiveProjectId(id);
    if (onOpenProject) onOpenProject(id);
    else onMainTabChange('chat');
  };
  const [isDesktop, setIsDesktop] = useState(false);
  const [detectedElectron, setDetectedElectron] = useState(false);
  // Host-provided wins: the Electron host knows its surface on the first frame,
  // so the toggle paints straight at 90/20px instead of jumping from 22px.
  const isElectron = isElectronProp ?? detectedElectron;
  const sidebarPreview = useSidebarPreview(isDesktop && isCollapsed);
  const visuallyCollapsed = isCollapsed && !sidebarPreview.open;

  // Fallback for hosts that do not pass isElectron.
  useEffect(() => {
    setDetectedElectron(!!(window as any).electron);
  }, []);

  // 桌面端视口检测（避免 SSR 时读取 window.innerWidth 导致 hydration mismatch）
  useEffect(() => {
    const checkDesktop = () => setIsDesktop(window.innerWidth >= 768);
    checkDesktop();
    window.addEventListener('resize', checkDesktop);
    return () => window.removeEventListener('resize', checkDesktop);
  }, []);

  // 动态获取项目列表（供全局命令菜单使用）
  useEffect(() => {
    if (token && initialProjects === undefined) fetchProjectsData();
  }, [fetchProjectsData, initialProjects, token]);


  // Cmd+K / Ctrl+K 快捷键打开搜索
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setIsSearchModalOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Unified entry: one list across spaces, no scene filter.
  // Titles come from the merged rows alone (§3 one title
  // source): the local auto title already entered the merge,
  // so this list and the header cannot disagree.
  const visibleConversations =
    (conversations ?? []) as ConversationSummary[];
  // Worktree identifier overlay: the server row has no worktree
  // info, so local worktree sessions are marked from the same local
  // record that restores their isolation on reopen.
  const localWorktrees = loadLocalWorktrees();
  const visibleArchived =
    (archivedConversations ?? []) as ConversationSummary[];
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [archivedProjectsExpanded, setArchivedProjectsExpanded] = useState(false);
  // Archived projects leave the main list for a collapsed section
  // (settings-configuration spec §3); pinned order comes from the API.
  const activeProjects = (projects as any[]).filter(proj => !proj.archivedAt);
  const archivedProjects = (projects as any[]).filter(proj => proj.archivedAt);

  // 移除内部强制排序，严格遵循 App.tsx 传入的原始数组顺序（Index 排序）
  const recentChats = visibleConversations.slice(0, 12);

  const pinnedChats = visibleConversations.filter(chat => chat.pinned);
  const [pinnedExpanded, setPinnedExpanded] = useState(true);
  const [visiblePinTipKey, setVisiblePinTipKey] = useState<string | null>(null);
  const tipShownRef = useRef<string | null>(null);
  const pinTipKey = `ocean-pin-tip:${user?.id ?? user?.workId ?? 'local'}`;

  useEffect(() => {
    if (!pinnedChats.length || isCollapsed || tipShownRef.current === pinTipKey) return;
    tipShownRef.current = pinTipKey;
    try {
      if (localStorage.getItem(pinTipKey)) return;
      localStorage.setItem(pinTipKey, '1');
    } catch {
      // The ref prevents repeat prompts if storage is unavailable.
    }
    setPinnedExpanded(true);
    setVisiblePinTipKey(pinTipKey);
  }, [pinnedChats.length, isCollapsed, pinTipKey]);

  const renderChat = (chat: ConversationSummary) => (
    <ChatRow
      key={chat.id}
      chat={chat}
      isActive={chat.id === currentChatId}
      worktreeBranch={chat.executionEnvironment === 'local'
        ? localWorktrees[chat.id] : undefined}
      onLoad={() => onLoadConversation?.(chat.id)}
      onRename={title => onRenameConversation?.(chat.id, title)}
      onDelete={() => onDeleteConversation?.(chat.id)}
      onPin={() => onPinConversation?.(chat.id, !chat.pinned)}
      onArchiveToggle={onArchiveConversation || onRestoreConversation
        ? () => {
            if (chat.status === 'archived') onRestoreConversation?.(chat.id);
            else onArchiveConversation?.(chat.id);
          }
        : undefined}
      onExport={onExportConversation
        ? () => onExportConversation(chat.id)
        : undefined}
    />
  );

  // docs/specs/session-reliability.md banners: partial list failure and dual-write action
  // failure name the failed side and offer retry; shown rows stay.
  const listBannerText = (error: SessionListError): string => {
    const parts: string[] = [];
    if (error.serverFailed && error.localFailed) {
      parts.push(t('sidebar.list_failed_both'));
    } else if (error.serverFailed) {
      parts.push(t('sidebar.list_failed_server'));
    } else if (error.localFailed) {
      parts.push(t('sidebar.list_failed_local'));
    }
    if (error.localUnreadableCount > 0) {
      parts.push(t('sidebar.list_unreadable_local', {
        count: error.localUnreadableCount,
      }));
    }
    if (error.sideUnreadableCount > 0) {
      parts.push(t('sidebar.list_unreadable_side', {
        count: error.sideUnreadableCount,
      }));
    }
    if (error.unreadableFiles.length > 0) {
      // §2: corrupted files are not retryable; say so plainly.
      parts.push(t('sidebar.list_unreadable_manual'));
    }
    return parts.join(' ');
  };
  const unreadableReasonText = (reason: string): string =>
    t(`sidebar.list_unreadable_reason_${reason.replace(/-/g, '_')}`);
  const actionBannerText = (error: SessionActionError): string =>
    t('sidebar.action_failed', {
      action: t(`sidebar.action_${error.kind}`),
      sides: error.failedSides
        .map((side) => t(`sidebar.side_${side}`))
        .join(' / '),
    });

  // 按日期分组：Today / Yesterday / Last 7 days / Older
  type GroupKey = 'today' | 'yesterday' | 'last7' | 'older';
  const groupOrder: GroupKey[] = ['today', 'yesterday', 'last7', 'older'];

  const groupedChats = (() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const yesterdayStart = todayStart - 86400000;
    const last7Start = todayStart - 7 * 86400000;

    const groups: Record<GroupKey, ConversationSummary[]> = {
      today: [],
      yesterday: [],
      last7: [],
      older: [],
    };

    visibleConversations.forEach((chat: ConversationSummary) => {
      if (chat.pinned) return;
      const updatedAt = new Date(chat.updatedAt).getTime();
      if (updatedAt >= todayStart) groups.today.push(chat);
      else if (updatedAt >= yesterdayStart) groups.yesterday.push(chat);
      else if (updatedAt >= last7Start) groups.last7.push(chat);
      else groups.older.push(chat);
    });

    return groups;
  })();

  const groupLabels: Record<GroupKey, string> = {
    today: t('sidebar.today', 'Today'),
    yesterday: t('sidebar.yesterday', 'Yesterday'),
    last7: t('sidebar.last_7_days', 'Last 7 days'),
    older: t('sidebar.older', 'Older'),
  };

  const navItems = [
    { id: 'library', icon: FolderOpen, label: t('sidebar.library') },
    { id: 'explore', icon: Compass, label: t('sidebar.explore', 'Explore') },
    { id: 'workflows', icon: GitMerge, label: t('sidebar.workflows') },
    { id: 'projects', icon: FolderRoot, label: t('sidebar.projects') || 'Projects' },
  ];

  return (
    <>
      {isOpen && (
        <div className="fixed inset-0 bg-black/20 z-40 md:hidden" onClick={onClose} />
      )}

      {/* 
        MacOS Desktop Permanent Drag Region 
        Start it after the traffic lights and sidebar toggle so it doesn't cover controls.
        This ensures the OS doesn't apply its fallback 38px unclickable drag zone over our button when the sidebar is hidden.
      */}
      {isElectron && (
        <div className={cn(UI_LAYER.navigation, "hidden md:flex fixed top-0 left-[130px] right-0 h-14 titlebar-drag")} />
      )}

      {/* Geometry lives in SidebarToggle so the loading skeleton can render the
          same placeholder in the same place. */}
      <SidebarToggle
        isElectron={isElectron}
        isFullscreen={isFullscreen}
        collapsed={visuallyCollapsed}
        label={t(isCollapsed ? 'sidebar.expandLeft' : 'sidebar.collapseLeft')}
        onPointerEnter={sidebarPreview.begin}
        onPointerLeave={sidebarPreview.leave}
        onToggle={() => {
          sidebarPreview.reset();
          onToggle();
        }}
      />

      <aside
        onPointerEnter={sidebarPreview.keep}
        onPointerLeave={sidebarPreview.leave}
        className={cn(
          // Width changes snap: a width transition re-wraps the conversation
          // column's text on every frame, which reads as the middle pane
          // "retyping" itself. Only the mobile slide stays animated.
          "fixed left-0 top-0 h-screen bg-muted flex flex-col shrink-0 z-50 transition-transform duration-300 ease-in-out overflow-hidden border-r border-border/60",
          isOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0",
          visuallyCollapsed && "md:border-r-0",
          sidebarPreview.open && "shadow-xl"
        )}
        style={{
          width: isDesktop
            ? (visuallyCollapsed ? '0px' : '256px')
            : undefined
        }}
      >
        <div className="w-64 h-full flex flex-col shrink-0">
          {/* 1. Header (Mobile Close / Desktop Drag Area) */}
          <div className="flex items-center border-b border-border/60 h-14 titlebar-no-drag justify-end px-3">
            {/* Close button for mobile */}
            <button
              className="md:hidden p-1.5 text-muted-foreground titlebar-no-drag"
              onClick={onClose}
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* 2. Global Actions (New Chat & Search) */}
          <div className="space-y-1 mt-3 px-3">
            <button
              onClick={onNewChat}
              className="w-full flex items-center justify-start font-medium text-[13px] text-muted-foreground hover:bg-foreground/5 hover:text-foreground transition-all px-2.5 py-1.5 gap-3 rounded-[8px] focus:outline-none"
              title={t('sidebar.new_chat')}
            >
              <Plus className="w-4 h-4" />
              <span>{t('sidebar.new_chat')}</span>
            </button>

            <button
              onClick={() => setIsSearchModalOpen(true)}
              className="w-full flex items-center font-medium text-[13px] text-muted-foreground hover:bg-foreground/5 hover:text-foreground transition-all gap-3 px-2.5 py-1.5 rounded-[8px] focus:outline-none"
              title={i18n.language === 'zh' ? '搜索聊天' : 'Search Chats'}
            >
              <Search className="w-4 h-4" />
              <span className="flex-1 text-left">{i18n.language === 'zh' ? '搜索聊天' : 'Search Chats'}</span>
              <kbd className="hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono text-muted-foreground bg-muted border border-border/60 shrink-0">
                ⌘K
              </kbd>
            </button>
          </div>

          {/* Separator */}
          <div className="border-t border-border/60 mx-3 mt-3" />

          {/* 3. Navigation Links (Platform Modules) */}
          <nav className="mt-3 space-y-1 relative px-3">
            {navItems.map((item) => {
              const isActive = activeMainTab === item.id;
              return (
                <React.Fragment key={item.id}>
                  <div className="relative group flex items-center w-full">
                    <button
                      onClick={() => onMainTabChange(item.id)}
                      className={cn(
                        'w-full flex items-center font-medium text-[13px] transition-all focus:outline-none gap-3 px-2.5 py-1.5 rounded-[8px]',
                        isActive
                          ? 'bg-foreground/[0.06] text-foreground'
                          : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
                      )}
                      title={item.label}
                    >
                      <item.icon className="w-4 h-4" />
                      <span className="flex-1 text-left">{item.label}</span>
                    </button>
                    {item.id === 'projects' && !visuallyCollapsed && (
                      <ProjectQuickAddDropdown client={resourceClient} onCreated={project => { void fetchProjectsData(); selectProject(project.id); }} />
                    )}
                  </div>
                  {/* 渲染项目子列表 */}
                  {item.id === 'projects' && !visuallyCollapsed && projects.length > 0 && (
                    <div className="mt-1 mb-2 space-y-0.5">
                      {activeProjects.map((proj: any) => (
                        <ProjectRow
                          key={proj.id}
                          project={proj}
                          isActive={activeProject?.id === proj.id}
                          onClick={() => selectProject(proj.id)}
                          onChanged={fetchProjectsData}
                          client={resourceClient}
                        />
                      ))}
                      {archivedProjects.length > 0 && (
                        <>
                          <button
                            type="button"
                            aria-expanded={archivedProjectsExpanded}
                            onClick={() => setArchivedProjectsExpanded(expanded => !expanded)}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 pl-8 text-left text-[12px] font-medium text-muted-foreground hover:bg-foreground/5"
                          >
                            <Archive className="w-3.5 h-3.5" />
                            {t('sidebar.project.archived')}
                            <span className="text-[11px] text-muted-foreground/70">
                              {archivedProjects.length}
                            </span>
                            <ChevronDown className={cn('w-3.5 h-3.5 transition-transform', !archivedProjectsExpanded && '-rotate-90')} />
                          </button>
                          {archivedProjectsExpanded && archivedProjects.map((proj: any) => (
                            <ProjectRow
                              key={proj.id}
                              project={proj}
                              isActive={activeProject?.id === proj.id}
                              onClick={() => selectProject(proj.id)}
                              onChanged={fetchProjectsData}
                              client={resourceClient}
                            />
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </nav>

          {/* Separator */}
          <div className={cn("border-t border-border/60", isCollapsed ? "mx-3 mt-3" : "mx-3 mt-3")} />

          {/* 4. Recent Activity & All Chats */}
          <div className={cn("flex-1 mt-5 overflow-y-auto no-scrollbar relative", visuallyCollapsed ? "px-2 hidden" : "px-3")}>
            <div className="absolute top-0 left-6 right-6 h-px bg-border -mt-2 opacity-70" />

            {listError && (
              <div role="alert" className="mb-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                <div className="flex items-start justify-between gap-2">
                  <span>{listBannerText(listError)}</span>
                  {/* Retry only for list-level failures (§2):
                      corrupted files need manual handling. */}
                  {onRetryList && (listError.serverFailed
                    || listError.localFailed) && (
                    <button type="button" onClick={onRetryList} className="shrink-0 font-medium underline">
                      {t('common.retry')}
                    </button>
                  )}
                </div>
                {listError.unreadableFiles.length > 0 && (
                  <ul className="mt-1 space-y-0.5">
                    {listError.unreadableFiles.map((file: LocalUnreadableFile) => (
                      <li key={file.fileName} className="flex min-w-0 gap-1.5">
                        <span className="min-w-0 truncate font-mono" title={file.fileName}>
                          {file.fileName}
                        </span>
                        <span className="shrink-0">
                          {unreadableReasonText(file.reason)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {actionError && (
              <div role="alert" className="mb-2 flex items-start justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                <span>{actionBannerText(actionError)}</span>
                {onRetryAction && (
                  <button type="button" onClick={onRetryAction} className="shrink-0 font-medium underline">
                    {t('common.retry')}
                  </button>
                )}
              </div>
            )}

            <button
              onClick={() => onMainTabChange('all_chats')}
              className={cn(
                'w-full flex items-center gap-3 px-2.5 py-1.5 mb-2 rounded-[8px] font-medium text-[13px] transition-all focus:outline-none',
                activeMainTab === 'all_chats' ? 'bg-foreground/[0.06] text-foreground' : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
              )}
            >
              <History className="w-4 h-4" />
              <span>{t('sidebar.all_chats')}</span>
            </button>

            {visibleConversations.length > 0 && (
              <section
                className="mb-3 rounded-lg"
                onDragOver={event => {
                  if (!event.dataTransfer.types.includes(chatDragType)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                }}
                onDrop={event => {
                  if (!event.dataTransfer.types.includes(chatDragType)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const id = event.dataTransfer.getData(chatDragType);
                  if (visibleConversations.some(chat => chat.id === id && !chat.pinned)) {
                    setPinnedExpanded(true);
                    onPinConversation?.(id, true);
                  }
                }}
              >
                <button
                  type="button"
                  aria-expanded={pinnedExpanded}
                  onClick={() => setPinnedExpanded(expanded => !expanded)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-muted-foreground hover:bg-foreground/5"
                >
                  {t('sidebar.pinned')}
                  <ChevronDown className={cn('w-3.5 h-3.5 transition-transform', !pinnedExpanded && '-rotate-90')} />
                </button>
                {visiblePinTipKey === pinTipKey && pinnedChats.length > 0 && (
                  <div role="status" className="my-1 flex items-start gap-2 rounded-lg bg-primary/10 px-2.5 py-2 text-xs text-foreground">
                    <Pin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                    <span className="flex-1">{t('sidebar.pinTip')}</span>
                    <button type="button" aria-label={t('sidebar.dismissPinTip')} onClick={() => setVisiblePinTipKey(null)}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                {pinnedExpanded && <div className="space-y-0.5">{pinnedChats.map(renderChat)}</div>}
              </section>
            )}

            {/* Grouped conversation list */}
            <div className="space-y-3 mt-3">
              {visibleConversations.length === 0 ? (
                <p className="px-2 text-[11px] text-muted-foreground/60 italic">{t('sidebar.no_conversations')}</p>
              ) : (
                groupOrder.map(groupKey => {
                  const chats = groupedChats[groupKey];
                  if (chats.length === 0) return null;
                  return (
                    <div key={groupKey}>
                      <h4 className="text-[10px] font-bold text-muted-foreground/80 uppercase tracking-widest px-2.5 mb-1.5">
                        {groupLabels[groupKey]}
                      </h4>
                      <div className="space-y-0.5">
                        {chats.map(renderChat)}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {visibleArchived.length > 0 && (
              <section className="mt-3">
                <button
                  type="button"
                  aria-expanded={archivedExpanded}
                  onClick={() => setArchivedExpanded(expanded => !expanded)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-muted-foreground hover:bg-foreground/5"
                >
                  <Archive className="w-4 h-4" />
                  {t('sidebar.archived')}
                  <span className="text-xs text-muted-foreground/70">
                    {visibleArchived.length}
                  </span>
                  <ChevronDown className={cn('w-3.5 h-3.5 transition-transform', !archivedExpanded && '-rotate-90')} />
                </button>
                {archivedExpanded && (
                  <div className="space-y-0.5">
                    {visibleArchived.map(renderChat)}
                  </div>
                )}
              </section>
            )}
          </div>

          {/* 5. Bottom Profile */}
          <div className="pb-3 mt-auto px-3">
            <button
              onClick={onOpenSettings}
              onPointerEnter={event => { if (event.pointerType === 'mouse') onAccountMenuEnter?.(); }}
              onPointerLeave={event => { if (event.pointerType === 'mouse') onAccountMenuLeave?.(); }}
              className="w-full flex items-center border border-transparent hover:bg-card hover:border-border/50 hover:shadow-[0_2px_8px_rgba(0,0,0,0.02)] transition-all text-left group overflow-hidden outline-none gap-3 p-2 rounded-xl"
              title={user?.name?.trim() || t('user_center.tabs.account')}
            >
              <div className="relative">
                <img
                  src={user?.avatar || "https://lh3.googleusercontent.com/aida-public/AB6AXuA0oS2KtsdNSGQoheV6v31oxAq-NhwZzQ47xg8__EJhv8OqGKGnZL3wep9OPHmM8x2Ik6mpZYLUp_nlIoldi6DXVNzDnTDsq10ls1jkUj-t_evdmGKwkn_t5xfFRgHK6-mmcStkVS-zdI45IF3rmBL3mH9KmAB8N9AvKqU-Dv45N0-NNrOIrD2ZlsGh9MmfkPMjEPcNRAJQVNa20KRYE9eY-Svv7Taq6vVmmqM9HxckuxqA9UWUSYJjawCeP6JhTrR_2ym5Y9kmaeo"}
                  alt="profile"
                  className="w-8 h-8 rounded-full border border-border shrink-0 object-cover"
                />
              </div>
              <div className="flex flex-col flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-medium text-muted-foreground group-hover:text-foreground transition-colors truncate">{user?.name?.trim() || t('user_center.tabs.account')}</span>
                  <NodeStatusIndicator token={token} isCollapsed={false} isDesktopApp={isElectron} />
                </div>
                <span className="text-[10px] text-muted-foreground truncate uppercase tracking-widest font-bold mt-0.5">{user?.department || t('sidebar.admin')}</span>
              </div>
              <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0" />
            </button>
          </div>
        </div>
      </aside>
      <GlobalSearchModal
        isOpen={isSearchModalOpen}
        onClose={() => setIsSearchModalOpen(false)}
        conversations={conversations}
        onSearchConversations={onSearchConversations}
        projects={projects}
        onSelectChat={(id) => {
          if (onLoadConversation) onLoadConversation(id);
          onMainTabChange('chat');
        }}
        onSelectProject={selectProject}
      />
    </>
  );
}
