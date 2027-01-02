'use client';

import React, {
  memo, useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import {
  Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown,
  Circle, ExternalLink, FileSymlink, History, MessageSquarePlus,
  RefreshCw, Search, X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { useShiki } from '../../lib/shiki';
import {
  DIFF_CARD_FILE_LINE_LIMIT, diffLanguageForPath,
} from '../../lib/diff-card';
import {
  aggregateChangesFiles, anchorsForPath, baseName, changesScopeLabel,
  commentAnchorKey, commentsForPath, dirName,
  estimateChangesCardHeight, fileMatchesQuery, gitSnapshotFiles,
  indexChangesComments, lineMatchesQuery, loadChangesComments,
  numberDiffLines, saveChangesComments, stabilizeChangesFiles,
  stabilizeCommentIndex, type ChangesCommentIndex,
  STATUS_LETTER,
  workspaceRelativePath,
  type ChangesCardEntry, type ChangesComment, type ChangesFileEntry,
  type GitChangesFileEntry, type NumberedDiffLine,
} from '../../lib/changes-pane';
import type {
  GitChangeGroup, GitChangesSnapshot,
} from '@ocean/contracts';
import { PaneMenu, type PaneMenuItem } from './PaneMenu';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '../ui/tooltip';

type Translate = (key: string, options?: Record<string, unknown>) => string;

export type ChangesPaneScope =
  | 'working-tree' | 'session' | 'branch' | string;

export interface ChangesPaneProps {
  entries: ChangesCardEntry[];
  /** Live git snapshots; null while first load / unbound. */
  workingTree?: GitChangesSnapshot | null;
  branchChanges?: GitChangesSnapshot | null;
  gitLoading?: boolean;
  gitError?: string | null;
  onRefreshGit?: () => void;
  /** Revert one git file; absent = revert unavailable (cloud). */
  onRevertGitFile?: (file: GitChangesFileEntry) => Promise<void>;
  revertUnavailableReason?: string;
  /** Comment persistence identity (session + workspace). */
  commentScopeKey?: string;
  /** Bound local workspace; enables Go to file for local paths. */
  workspacePath?: string;
  onOpenExternal?: (relativePath: string) => Promise<void>;
  /** Checkpoint rewind is currently allowed (local, not running). */
  rewindAvailable?: boolean;
  onRewind?: (checkpointId: string) => void;
  /** Open a workspace-relative path in the Files tab. */
  onOpenFile?: (relativePath: string) => void;
  /** Put a line comment into the composer; absent = comments stay local. */
  onSendComment?: (text: string) => void;
  t: Translate;
}

const STATUS_CLASS: Record<ChangesFileEntry['status'], string> = {
  added: 'text-status-success',
  modified: 'text-status-warning',
  deleted: 'text-status-danger',
  renamed: 'text-muted-foreground',
};

const HIGHLIGHT_CACHE_LIMIT = 8000;
const highlightCache = new Map<string, string | null>();

/**
 * 行高亮缓存：同一语言同一行内容只算一次，滚动与重渲染
 * 直接命中；有界淘汰最旧条目，长会话不无限增长。
 */
export function highlightLineCached(
  highlighter: {
    getLoadedLanguages: () => string[];
    codeToHtml: (code: string, options: {
      lang: string; theme: string;
    }) => string;
  },
  language: string,
  content: string,
): string | null {
  if (!content) return null;
  const lang = highlighter.getLoadedLanguages()
    .includes(language) ? language : 'text';
  const cacheKey = `${lang}\0${content}`;
  const cached = highlightCache.get(cacheKey);
  if (cached !== undefined) {
    highlightCache.delete(cacheKey);
    highlightCache.set(cacheKey, cached);
    return cached;
  }
  let result: string | null = null;
  try {
    const html = highlighter.codeToHtml(content, {
      lang, theme: 'github-light',
    });
    const match = /<code[^>]*>([\s\S]*)<\/code>/.exec(html);
    result = match ? match[1].replace(/\n$/, '') : null;
  } catch {
    result = null;
  }
  highlightCache.set(cacheKey, result);
  if (highlightCache.size > HIGHLIGHT_CACHE_LIMIT) {
    const oldest = highlightCache.keys().next().value;
    if (oldest !== undefined) highlightCache.delete(oldest);
  }
  return result;
}

function useLineHighlighter(language: string) {
  const { highlighter, isReady } = useShiki();
  return useCallback((content: string): string | null => {
    if (!isReady || !highlighter) return null;
    return highlightLineCached(highlighter, language, content);
  }, [highlighter, isReady, language]);
}

const LineCode = memo(function LineCode({ content, html, matched }: {
  content: string;
  html: string | null;
  matched: boolean;
}) {
  const className = cn(
    'min-w-0 flex-1 px-2 py-px',
    'whitespace-pre',
    matched && 'bg-status-warning/20',
  );
  return html
    ? <span className={className} dangerouslySetInnerHTML={{ __html: html }} />
    : <span className={className}>{content || ' '}</span>;
});

interface CommentState {
  comments: ChangesComment[];
  draft: { key: string; text: string } | null;
}

const GROUP_ORDER: GitChangeGroup[] = [
  'conflicted', 'staged', 'unstaged', 'untracked', 'branch',
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ChangesPane({
  entries, workingTree, branchChanges, gitLoading, gitError,
  onRefreshGit, onRevertGitFile, revertUnavailableReason,
  commentScopeKey, workspacePath, onOpenExternal,
  rewindAvailable, onRewind, onOpenFile, onSendComment, t,
}: ChangesPaneProps) {
  const workingUsable = Boolean(workingTree?.git && !workingTree.reason);
  const branchUsable = Boolean(branchChanges?.git && !branchChanges.reason);
  const [scope, setScope] = useState<ChangesPaneScope>(() =>
    workingTree?.git && !workingTree.reason ? 'working-tree'
      : branchChanges?.git && !branchChanges.reason ? 'branch'
      : workingTree || branchChanges ? 'session' : 'working-tree');
  const scopeTouchedRef = useRef(false);
  // Default scope follows availability until the user picks one:
  // Working tree, else Branch (cloud shared checkout), else Session.
  useEffect(() => {
    if (scopeTouchedRef.current) return;
    if (workingUsable) setScope('working-tree');
    else if (branchUsable) setScope('branch');
    else if (workingTree || branchChanges) setScope('session');
  }, [workingUsable, branchUsable, workingTree, branchChanges]);
  const pickScope = (next: ChangesPaneScope) => {
    scopeTouchedRef.current = true;
    setScope(next);
  };
  const [showList, setShowList] = useState(true);
  const [listPosition, setListPosition] = useState<'left' | 'right'>('left');
  const [scopeOpen, setScopeOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [goToOpen, setGoToOpen] = useState(false);
  const [goToQuery, setGoToQuery] = useState('');
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [activeFileKey, setActiveFileKey] = useState<string | null>(null);
  const [viewed, setViewed] = useState<ReadonlySet<string>>(new Set());
  const [visibleByPath, setVisibleByPath] =
    useState<Readonly<Record<string, number>>>({});
  const commentKey = commentScopeKey ?? 'default';
  const [comments, setComments] = useState<CommentState>(() =>
    loadChangesComments(
      typeof localStorage !== 'undefined' ? localStorage : undefined,
      commentKey));
  const commentKeyRef = useRef(commentKey);
  useEffect(() => {
    if (commentKeyRef.current === commentKey) return;
    commentKeyRef.current = commentKey;
    setComments(loadChangesComments(
      typeof localStorage !== 'undefined' ? localStorage : undefined,
      commentKey));
  }, [commentKey]);
  useEffect(() => {
    saveChangesComments(
      typeof localStorage !== 'undefined' ? localStorage : undefined,
      commentKey, comments);
  }, [commentKey, comments]);
  const fileRefs = useRef(new Map<string, HTMLElement>());
  const fileListRefs = useRef(new Map<string, HTMLButtonElement>());
  const changesScrollRef = useRef<HTMLDivElement>(null);
  const scopeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() === 'p') {
        event.preventDefault();
        setGoToOpen(true);
      } else if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setFindOpen(true);
        setQuery('');
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);
  useEffect(() => {
    if (!scopeOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !scopeRef.current?.contains(event.target)) setScopeOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setScopeOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [scopeOpen]);

  const isGitScope = scope === 'working-tree' || scope === 'branch';
  const activeSnapshot = scope === 'working-tree'
    ? workingTree : scope === 'branch' ? branchChanges : null;
  // 依赖按范围收窄：git 范围不依赖会话 entries，模型流式
  // 输出时不重算文件列表与身份比较。
  const gitFiles = useMemo<ChangesFileEntry[]>(() => scope === 'branch'
    ? gitSnapshotFiles(branchChanges)
    : gitSnapshotFiles(workingTree),
  [scope, workingTree, branchChanges]);
  const sessionFiles = useMemo<ChangesFileEntry[]>(() => isGitScope
    ? [] : aggregateChangesFiles(
      entries, scope === 'session' ? 'all' : scope),
  [entries, scope, isGitScope]);
  const rawFiles = isGitScope ? gitFiles : sessionFiles;
  // 轮询拿到内容未变的快照时保持文件对象身份，卡片不重渲染。
  const stableFilesRef = useRef<readonly ChangesFileEntry[]>([]);
  const files = useMemo(() => {
    const stabilized = stabilizeChangesFiles(
      stableFilesRef.current, rawFiles);
    stableFilesRef.current = stabilized;
    return stabilized;
  }, [rawFiles]);
  const commentIndexRef = useRef<ChangesCommentIndex>(
    indexChangesComments([]));
  const commentIndex = useMemo(() => {
    const stabilized = stabilizeCommentIndex(
      commentIndexRef.current, indexChangesComments(comments.comments));
    commentIndexRef.current = stabilized;
    return stabilized;
  }, [comments.comments]);
  const visibleFiles = useMemo(
    () => files.filter((file) => fileMatchesQuery(file, query)),
    [files, query]);
  const allCollapsed = files.length > 0
    && files.every((file) => collapsed.has(file.key));
  const totals = useMemo(() => files.reduce(
    (sum, file) => ({
      additions: sum.additions + file.additions,
      deletions: sum.deletions + file.deletions,
    }), { additions: 0, deletions: 0 }), [files]);

  const toggleIn = (
    set: ReadonlySet<string>, key: string,
  ): ReadonlySet<string> => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };

  // 回调身份稳定：父层内联回调经 ref 转发，卡片 memo 不被
  // 每次渲染的新函数击穿；行为始终取最新 props。
  const latestRef = useRef({
    onSendComment, onOpenFile, onOpenExternal, onRevertGitFile, onRewind,
  });
  latestRef.current = {
    onSendComment, onOpenFile, onOpenExternal, onRevertGitFile, onRewind,
  };
  const stableSendComment = useCallback(
    (text: string) => latestRef.current.onSendComment?.(text), []);
  const stableOpenFile = useCallback(
    (path: string) => latestRef.current.onOpenFile?.(path), []);
  const stableOpenExternal = useCallback(
    (path: string) => latestRef.current.onOpenExternal
      ? latestRef.current.onOpenExternal(path)
      : Promise.resolve(), []);
  const stableRevert = useCallback(
    (file: GitChangesFileEntry) => latestRef.current.onRevertGitFile
      ? latestRef.current.onRevertGitFile(file)
      : Promise.resolve(), []);
  const stableRewind = useCallback(
    (checkpointId: string) => latestRef.current.onRewind?.(checkpointId),
    []);
  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((prev) => toggleIn(prev, key));
  }, []);
  const toggleViewed = useCallback((key: string) => {
    setViewed((prev) => toggleIn(prev, key));
  }, []);
  const loadMore = useCallback((key: string) => {
    setVisibleByPath((prev) => ({
      ...prev,
      [key]: (prev[key] ?? DIFF_CARD_FILE_LINE_LIMIT)
        + DIFF_CARD_FILE_LINE_LIMIT,
    }));
  }, []);
  const registerSection = useCallback(
    (key: string, node: HTMLElement | null) => {
      if (node) fileRefs.current.set(key, node);
      else fileRefs.current.delete(key);
    }, []);
  const registerListEntry = useCallback(
    (key: string, node: HTMLButtonElement | null) => {
      if (node) fileListRefs.current.set(key, node);
      else fileListRefs.current.delete(key);
    }, []);

  const scrollToFile = useCallback((path: string) => {
    setActiveFileKey(path);
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
    requestAnimationFrame(() => {
      const target = fileRefs.current.get(path);
      const scroller = changesScrollRef.current;
      if (!target || !scroller) return;
      const top = scroller.scrollTop + target.getBoundingClientRect().top
        - scroller.getBoundingClientRect().top;
      scroller.scrollTo({ top, behavior: 'smooth' });
    });
  }, []);

  useEffect(() => {
    setActiveFileKey((current) => files.some((file) => file.key === current)
      ? current : files[0]?.key ?? null);
    const scroller = changesScrollRef.current;
    if (!scroller || typeof IntersectionObserver === 'undefined') return;
    const keysByElement = new Map<HTMLElement, string>();
    for (const [key, element] of fileRefs.current) {
      if (visibleFiles.some((file) => file.key === key)) {
        keysByElement.set(element, key);
      }
    }
    const observer = new IntersectionObserver((observations) => {
      const current = observations
        .filter((item) => item.isIntersecting)
        .sort((left, right) => left.boundingClientRect.top
          - right.boundingClientRect.top)[0];
      if (current) {
        const key = keysByElement.get(current.target as HTMLElement);
        if (key) setActiveFileKey(key);
      }
    }, { root: scroller, rootMargin: '-30% 0px -65% 0px' });
    for (const element of keysByElement.keys()) observer.observe(element);
    return () => observer.disconnect();
  }, [files, visibleFiles]);

  useEffect(() => {
    if (!showList || !activeFileKey) return;
    fileListRefs.current.get(activeFileKey)?.scrollIntoView({ block: 'nearest' });
  }, [activeFileKey, showList]);

  const menuItems: PaneMenuItem[] = [
    {
      id: 'show-file-list', label: t('chat.changes.menu_show_file_list'),
      checked: showList, onSelect: () => setShowList((value) => !value),
    },
    {
      id: 'file-list-position',
      label: t('chat.changes.menu_file_list_position'),
      children: [
        {
          id: 'file-list-left',
          label: t('chat.changes.menu_file_list_left'),
          checked: listPosition === 'left',
          onSelect: () => { setListPosition('left'); setShowList(true); },
        },
        {
          id: 'file-list-right',
          label: t('chat.changes.menu_file_list_right'),
          checked: listPosition === 'right',
          onSelect: () => { setListPosition('right'); setShowList(true); },
        },
      ],
    },
  ];

  const baseBranch = branchChanges?.defaultBranch
    ?? workingTree?.defaultBranch ?? null;
  const reasonNote = (snapshot: GitChangesSnapshot | null | undefined) =>
    !snapshot ? undefined
      : snapshot.reason === 'not-git' || !snapshot.git
        ? t('chat.changes.not_git')
        : snapshot.reason === 'shared-checkout'
          ? t('chat.changes.shared_checkout')
          : snapshot.reason === 'bare' ? t('chat.changes.bare_repo')
          : snapshot.reason === 'no-default-branch'
            ? t('chat.changes.no_default_branch')
            : snapshot.reason === 'branch-mismatch'
              ? t('chat.changes.branch_mismatch')
              : !snapshot ? t('chat.changes.loading') : undefined;
  const scopeOptions: Array<{
    id: ChangesPaneScope; label: string; note?: string;
    disabled?: boolean;
  }> = [
    {
      id: 'working-tree', label: t('chat.changes.scope_working_tree'),
      note: reasonNote(workingTree), disabled: !workingUsable,
    },
    { id: 'session', label: t('chat.changes.scope_session') },
    ...entries.map((entry, index) => ({
      id: entry.id, label: changesScopeLabel(entry, index),
    })),
    {
      id: 'branch',
      label: baseBranch
        ? t('chat.changes.scope_branch', { base: baseBranch })
        : t('chat.changes.scope_branch_plain'),
      note: reasonNote(branchChanges), disabled: !branchUsable,
    },
  ];
  const scopeLabel = scopeOptions.find((option) => option.id === scope)
    ?.label ?? t('chat.changes.scope_session');
  const scopeNote = scope === 'working-tree'
    ? `${t('chat.changes.working_tree_note')} ${t('chat.changes.current_state_note')}`
    : scope === 'branch'
      ? t(workingTree?.reason === 'shared-checkout'
          ? 'chat.changes.branch_note_cloud' : 'chat.changes.branch_note',
          { base: baseBranch ?? '' })
      : t('chat.changes.session_note');

  const fileList = showList && (
    <ul data-changes-file-list
      className={cn('min-h-0 shrink-0 space-y-0.5 overflow-y-auto overscroll-contain',
        'w-[244px] border-border/60 px-2',
        listPosition === 'left' ? 'border-r' : 'border-l')}>
      {visibleFiles.map((file) => (
        <ChangesFileListItem key={file.key} file={file}
          active={activeFileKey === file.key}
          onSelect={scrollToFile}
          registerEntry={registerListEntry} />
      ))}
    </ul>
  );

  return (
    <div data-changes-pane className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[46px] shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
        {/* Compare range is a button + menu (preview form), never a
            native select. */}
        <div ref={scopeRef} className="relative min-w-0 flex-1">
          <TooltipProvider>
            <Tooltip delayDuration={250}>
              <TooltipTrigger asChild>
                <button type="button" data-changes-scope
                  aria-haspopup="menu" aria-expanded={scopeOpen}
                  aria-label={t('chat.changes.scope')}
                  onClick={() => setScopeOpen((value) => !value)}
                  className="flex max-w-full items-center gap-1 rounded-full bg-muted px-3 py-1.5 text-xs font-medium text-foreground hover:bg-foreground/5">
                  <span className="min-w-0 truncate">{scopeLabel}</span>
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse" className="max-w-80">
                {scopeNote}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          {scopeOpen && (
            <div role="menu" data-changes-scope-menu
              className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
                'absolute left-0 top-full mt-1 max-h-80 w-72 overflow-auto border p-1.5')}>
              {scopeOptions.map((option) => (
                <button key={option.id} type="button"
                  role="menuitemcheckbox"
                  aria-checked={scope === option.id}
                  disabled={option.disabled}
                  data-changes-scope-option={option.id}
                  onClick={() => {
                    pickScope(option.id); setScopeOpen(false);
                  }}
                  className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                    'flex w-full items-center text-left text-foreground disabled:cursor-not-allowed disabled:opacity-50')}>
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    {scope === option.id && <Check className="size-3.5" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate">{option.label}</span>
                    {option.note && (
                      <span className="block text-[11px] leading-snug text-muted-foreground">
                        {option.note}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        {(totals.additions > 0 || totals.deletions > 0) && (
          <span className="shrink-0 font-mono text-[11px] tabular-nums">
            <span className="text-status-success">+{totals.additions}</span>{' '}
            <span className="text-status-danger">−{totals.deletions}</span>
          </span>
        )}
        <TooltipProvider>
          <Tooltip delayDuration={250}>
            <TooltipTrigger asChild>
              <button type="button" data-changes-find
                aria-label={t('chat.changes.menu_find')}
                aria-pressed={findOpen}
                onClick={() => {
                  setFindOpen((value) => !value);
                  setQuery('');
                }}
                className="shrink-0 rounded-md p-2 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
                <Search className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" variant="inverse">
              {t('chat.changes.menu_find')}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        {onRefreshGit && (
          <TooltipProvider>
            <Tooltip delayDuration={250}>
              <TooltipTrigger asChild>
                <button type="button" data-changes-refresh
                  aria-label={t('chat.changes.menu_reload')}
                  aria-busy={gitLoading || undefined} onClick={onRefreshGit}
                  className="group shrink-0 rounded-md p-2 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
                  <RefreshCw className={cn('size-4 transition-transform',
                    gitLoading ? 'animate-spin' : 'group-hover:rotate-180')} />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse">
                {t('chat.changes.menu_reload')}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
        <TooltipProvider>
          <Tooltip delayDuration={250}>
            <TooltipTrigger asChild>
              <button type="button" data-changes-toggle-all
                aria-label={t(allCollapsed
                  ? 'chat.changes.menu_expand_all' : 'chat.changes.menu_collapse_all')}
                onClick={() => setCollapsed(allCollapsed
                  ? new Set() : new Set(files.map((file) => file.key)))}
                className="shrink-0 rounded-md p-2 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
                {allCollapsed
                  ? <ChevronsUpDown className="size-4" />
                  : <ChevronsDownUp className="size-4" />}
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" variant="inverse">
              {t(allCollapsed
                ? 'chat.changes.menu_expand_all' : 'chat.changes.menu_collapse_all')}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <TooltipProvider>
          <Tooltip delayDuration={250}>
            <TooltipTrigger asChild>
              <button type="button" data-changes-toggle-list
                aria-label={t('chat.changes.menu_show_file_list')}
                aria-pressed={showList}
                onClick={() => setShowList((value) => !value)}
                className="shrink-0 rounded-md p-2 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
                <FileSymlink className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" variant="inverse">
              {t('chat.changes.menu_show_file_list')}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <PaneMenu label={t('chat.changes.menu')} items={menuItems}
          dataAttr="data-changes-menu" />
      </div>
      {gitError && (
        <p role="alert" className="shrink-0 px-3 pt-1 text-[11px] text-status-danger">
          {t(activeSnapshot || files.length > 0
            ? 'chat.changes.refresh_failed' : 'chat.changes.load_failed',
            { message: gitError })}{' '}
          {onRefreshGit && (
            <button type="button" onClick={onRefreshGit}
              className="underline">{t('chat.changes.retry')}</button>
          )}
        </p>
      )}
      {activeSnapshot?.truncated
        && activeSnapshot.totalFiles > activeSnapshot.files.length && (
        <p className="shrink-0 px-3 pt-1 text-[11px] text-muted-foreground">
          {t('chat.changes.truncated_note', {
            shown: activeSnapshot.files.length,
            total: activeSnapshot.totalFiles,
          })}
        </p>
      )}
      {goToOpen && (
        <div className="mx-3 mt-2 shrink-0 rounded-lg border border-border p-2">
          <div className="flex items-center gap-1">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input autoFocus value={goToQuery}
              onChange={(event) => setGoToQuery(event.target.value)}
              placeholder={t('chat.changes.go_to_placeholder')}
              aria-label={t('chat.changes.menu_go_to_file')}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none" />
            <button type="button" aria-label={t('chat.changes.close')}
              onClick={() => { setGoToOpen(false); setGoToQuery(''); }}
              className="rounded-md p-0.5 text-muted-foreground hover:bg-foreground/5">
              <X className="size-3.5" />
            </button>
          </div>
          <ul className="mt-1 max-h-36 overflow-auto">
            {files
              .filter((file) => file.path.toLowerCase()
                .includes(goToQuery.trim().toLowerCase()))
              .map((file) => (
                <li key={file.key}>
                  <button type="button"
                    onClick={() => { setGoToOpen(false); scrollToFile(file.key); }}
                    className="w-full truncate rounded-md px-1.5 py-1 text-left font-mono text-xs hover:bg-foreground/5">
                    {file.path}
                  </button>
                </li>
              ))}
          </ul>
        </div>
      )}
      {findOpen && (
        <div className="mx-3 mt-2 flex shrink-0 items-center gap-1 rounded-lg border border-border px-2 py-1.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input autoFocus value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('chat.changes.find_placeholder')}
            aria-label={t('chat.changes.menu_find')}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none" />
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {t('chat.changes.find_count', { count: visibleFiles.length })}
          </span>
          <button type="button" aria-label={t('chat.changes.close')}
            onClick={() => { setFindOpen(false); setQuery(''); }}
            className="rounded-md p-0.5 text-muted-foreground hover:bg-foreground/5">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <div className={cn('flex min-h-0 flex-1 gap-2 px-3 pb-3 pt-2',
        'flex-row')}>
        {listPosition === 'left' && fileList}
        <div ref={changesScrollRef}
          className="min-h-0 min-w-0 flex-1 space-y-2 overflow-auto">
          {GROUP_ORDER.map((group) => {
            const groupFiles = visibleFiles.filter((file) =>
              isGitScope
                ? (file as GitChangesFileEntry).group === group
                : group === 'branch');
            if (groupFiles.length === 0) return null;
            return (
              <div key={group} className="space-y-2">
                {isGitScope && scope === 'working-tree' && (
                  <h3 data-changes-group={group}
                    className="px-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {t(`chat.changes.group_${group}`)}
                    {' '}({groupFiles.length})
                  </h3>
                )}
                {groupFiles.map((file) => (
                  <ChangesFileSection
                    key={file.key}
                    entry={file}
                    expanded={!collapsed.has(file.key)}
                    viewed={viewed.has(file.key)}
                    query={query}
                    visibleLimit={visibleByPath[file.key]
                      ?? DIFF_CARD_FILE_LINE_LIMIT}
                    fileComments={commentsForPath(
                      commentIndex.byPath, file.path)}
                    commentsByAnchor={anchorsForPath(commentIndex, file.path)}
                    draft={comments.draft
                      && comments.draft.key.startsWith(`${file.path}|`)
                      ? comments.draft : null}
                    setComments={setComments}
                    onSendComment={onSendComment
                      ? stableSendComment : undefined}
                    relativePath={isGitScope
                      ? file.path
                      : workspaceRelativePath(file.path, workspacePath)}
                    onOpenFile={onOpenFile ? stableOpenFile : undefined}
                    onOpenExternal={onOpenExternal
                      ? stableOpenExternal : undefined}
                    onRevertGitFile={onRevertGitFile
                      ? stableRevert : undefined}
                    revertUnavailableReason={scope === 'branch'
                      ? t('chat.changes.revert_unavailable_branch')
                      : revertUnavailableReason}
                    rewindAvailable={rewindAvailable}
                    onRewind={onRewind ? stableRewind : undefined}
                    sectionRef={registerSection}
                    onToggle={toggleCollapsed}
                    onToggleViewed={toggleViewed}
                    onLoadMore={loadMore}
                    t={t}
                  />
                ))}
              </div>
            );
          })}
          {comments.comments
            .filter((comment) => !files.some((file) =>
              file.path === comment.path
              || workspaceRelativePath(file.path, workspacePath)
                === comment.path))
            .map((comment) => (
              <div key={comment.id}
                className="rounded-xl border border-border bg-card px-3 py-2 text-xs">
                <p className="font-mono text-[11px] text-muted-foreground">
                  {comment.path}:{comment.newLine ?? comment.oldLine ?? ''}
                  {' '}<span className="text-status-warning">
                    {t('chat.changes.comment_anchor_stale')}
                  </span>
                </p>
                <p className="mt-1 whitespace-pre-wrap">{comment.text}</p>
                <div className="mt-1 flex gap-1">
                  {onSendComment && (
                    <button type="button"
                      onClick={() => onSendComment(
                        `${comment.path}:${comment.newLine ?? comment.oldLine ?? ''}\n${comment.text}`)}
                      className="rounded-md border border-border px-1.5 py-0.5 text-[11px] hover:bg-foreground/5">
                      {t('chat.changes.comment_send')}
                    </button>
                  )}
                  <button type="button"
                    aria-label={t('chat.changes.comment_delete')}
                    onClick={() => setComments((prev) => ({
                      ...prev,
                      comments: prev.comments.filter(
                        (item) => item.id !== comment.id),
                    }))}
                    className="rounded-md p-0.5 text-muted-foreground hover:bg-foreground/5">
                    <X className="size-3.5" />
                  </button>
                </div>
              </div>
            ))}
          {visibleFiles.length === 0 && (
            <p className="text-xs text-muted-foreground">
              {query
                ? t('chat.changes.find_none')
                : gitLoading && isGitScope && !activeSnapshot
                  ? t('chat.changes.loading')
                  : scope === 'working-tree'
                    ? workingUsable
                      ? t('chat.changes.empty_working_tree')
                      : reasonNote(workingTree)
                        ?? t('chat.changes.unavailable')
                    : scope === 'branch'
                      ? branchUsable
                        ? t('chat.changes.empty_branch',
                          { base: baseBranch ?? '' })
                        : reasonNote(branchChanges)
                          ?? t('chat.changes.unavailable')
                      : t('chat.changes.empty_session')}
            </p>
          )}
        </div>
        {listPosition === 'right' && fileList}
      </div>
    </div>
  );
}

const ChangesFileListItem = memo(function ChangesFileListItem({
  file, active, onSelect, registerEntry,
}: {
  file: ChangesFileEntry;
  active: boolean;
  onSelect: (key: string) => void;
  registerEntry: (key: string, node: HTMLButtonElement | null) => void;
}) {
  return (
    <li className="[content-visibility:auto] [contain-intrinsic-size:auto_36px]">
      <button type="button" data-changes-file-entry={file.path}
        ref={(node) => registerEntry(file.key, node)}
        onClick={() => onSelect(file.key)}
        aria-current={active ? 'true' : undefined}
        className={cn('flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-foreground/5',
          active && 'bg-foreground/5')}>
        <span aria-hidden="true"
          className={cn('w-3 shrink-0 text-center font-mono font-semibold',
            STATUS_CLASS[file.status])}>
          {STATUS_LETTER[file.status]}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{baseName(file.path)}</span>
          {dirName(file.path) && (
            <span className="block truncate text-[11px] text-muted-foreground">
              {dirName(file.path)}
            </span>
          )}
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums">
          <span className="text-status-success">+{file.additions}</span>{' '}
          <span className="text-status-danger">−{file.deletions}</span>
        </span>
      </button>
    </li>
  );
});

const ChangesFileSection = memo(function ChangesFileSection({
  entry, expanded, viewed, query,
  visibleLimit, fileComments, commentsByAnchor, draft,
  setComments, onSendComment, relativePath,
  onOpenFile, onOpenExternal, onRevertGitFile, revertUnavailableReason,
  rewindAvailable, onRewind, sectionRef, onToggle,
  onToggleViewed, onLoadMore, t,
}: {
  entry: ChangesFileEntry;
  expanded: boolean;
  viewed: boolean;
  query: string;
  visibleLimit: number;
  fileComments: ChangesComment[];
  commentsByAnchor: Map<string, ChangesComment[]>;
  draft: { key: string; text: string } | null;
  setComments: React.Dispatch<React.SetStateAction<CommentState>>;
  onSendComment?: (text: string) => void;
  relativePath: string | null;
  onOpenFile?: (relativePath: string) => void;
  onOpenExternal?: (relativePath: string) => Promise<void>;
  onRevertGitFile?: (file: GitChangesFileEntry) => Promise<void>;
  revertUnavailableReason?: string;
  rewindAvailable?: boolean;
  onRewind?: (checkpointId: string) => void;
  sectionRef: (key: string, node: HTMLElement | null) => void;
  onToggle: (key: string) => void;
  onToggleViewed: (key: string) => void;
  onLoadMore: (key: string) => void;
  t: Translate;
}) {
  const highlight = useLineHighlighter(diffLanguageForPath(entry.path));
  const allLines = useMemo(() => numberDiffLines(entry.file), [entry.file]);
  const lines = useMemo(
    () => allLines.slice(0, visibleLimit), [allLines, visibleLimit]);
  // 本卡行高亮整段记忆：卡片因评论等重渲染时不逐行重算，
  // 跨卡相同行再由全局缓存命中。
  const lineHtml = useMemo(
    () => lines.map((numbered) => highlight(numbered.line.content)),
    [lines, highlight]);
  const remaining = allLines.length - lines.length;
  const gitEntry = entry as GitChangesFileEntry;
  const statsOnly = entry.binary || gitEntry.kind === 'submodule'
    || gitEntry.group === 'conflicted'
    || entry.file.hunks.length === 0;
  const [confirmingRevert, setConfirmingRevert] = useState(false);
  const [revertError, setRevertError] = useState<string | null>(null);
  const [externalError, setExternalError] = useState<string | null>(null);
  const [reverting, setReverting] = useState(false);

  const lineKey = (numbered: NumberedDiffLine) => commentAnchorKey({
    path: entry.path, oldLine: numbered.oldLine,
    newLine: numbered.newLine, lineContent: numbered.line.content,
  });
  const anchoredKeys = useMemo(
    () => new Set(allLines.map((numbered) => lineKey(numbered))),
    // lineKey derives from entry.path + line identity in allLines.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allLines, entry.path]);
  const staleComments = fileComments.filter((comment) =>
    !anchoredKeys.has(commentAnchorKey(comment)));

  const commentRow = (comment: ChangesComment, stale: boolean) => {
    const location = `${comment.path}:${comment.newLine ?? comment.oldLine ?? ''}`;
    return (
      <div key={comment.id} className="mt-1.5 flex items-start gap-2">
        <p className="min-w-0 flex-1 whitespace-pre-wrap">
          {comment.text}
          {stale && (
            <span className="ml-1.5 text-[11px] text-status-warning">
              {t('chat.changes.comment_anchor_stale')}
            </span>
          )}
        </p>
        {onSendComment && (
          <button type="button"
            onClick={() => onSendComment(`${location}\n${comment.text}`)}
            className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[11px] hover:bg-foreground/5">
            {t('chat.changes.comment_send')}
          </button>
        )}
        <button type="button" aria-label={t('chat.changes.comment_delete')}
          onClick={() => setComments((prev) => ({
            ...prev,
            comments: prev.comments.filter((item) => item.id !== comment.id),
          }))}
          className="shrink-0 rounded-md p-0.5 text-muted-foreground hover:bg-foreground/5">
          <X className="size-3.5" />
        </button>
      </div>
    );
  };

  const commentBlock = (numbered: NumberedDiffLine) => {
    const key = lineKey(numbered);
    const existing = commentsByAnchor.get(key) ?? [];
    const drafting = draft?.key === key;
    if (existing.length === 0 && !drafting) return null;
    return (
      <div data-changes-comment-block
        className="border-y border-border/60 bg-muted/50 px-3 py-2 font-sans text-xs">
        <p className="text-[11px] text-muted-foreground">
          {t('chat.changes.comment_local_note')}
        </p>
        {existing.map((comment) => commentRow(comment, false))}
        {drafting && (
          <div className="mt-1.5">
            <textarea autoFocus value={draft?.text ?? ''} rows={2}
              onChange={(event) => setComments((prev) => ({
                ...prev, draft: { key, text: event.target.value },
              }))}
              placeholder={t('chat.changes.comment_placeholder')}
              aria-label={t('chat.changes.comment_add')}
              className="w-full rounded-md border border-border bg-background p-2 text-xs" />
            <div className="mt-1 flex gap-1">
              <button type="button"
                disabled={!draft?.text.trim()}
                onClick={() => setComments((prev) => ({
                  comments: [...prev.comments, {
                    id: `${Date.now()}-${prev.comments.length}`,
                    path: entry.path,
                    oldLine: numbered.oldLine,
                    newLine: numbered.newLine,
                    lineContent: numbered.line.content,
                    text: prev.draft?.text.trim() ?? '',
                    createdAt: Date.now(),
                  }],
                  draft: null,
                }))}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-foreground/5 disabled:opacity-50">
                {t('chat.changes.comment_add')}
              </button>
              <button type="button"
                onClick={() => setComments((prev) => ({
                  ...prev, draft: null,
                }))}
                className="rounded-md px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/5">
                {t('chat.changes.close')}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const addCommentButton = (numbered: NumberedDiffLine) => (
    <button type="button" aria-label={t('chat.changes.comment_add')}
      title={t('chat.changes.comment_add')}
      data-changes-add-comment
      onClick={() => setComments((prev) => (
        prev.draft?.text.trim() && prev.draft.key !== lineKey(numbered)
          ? prev
          : { ...prev, draft: { key: lineKey(numbered), text: '' } }
      ))}
      className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 hover:bg-foreground/5 hover:text-foreground focus:opacity-100 group-hover:opacity-100">
      <MessageSquarePlus className="size-3.5" />
    </button>
  );

  const unifiedRow = (numbered: NumberedDiffLine, index: number) => {
    const key = `${lineKey(numbered)}|${index}`;
    const { line } = numbered;
    return (
      <React.Fragment key={key}>
        <div data-diff-line={line.type}
          className={cn('group flex items-stretch',
            line.type === 'addition' && 'bg-status-success/10',
            line.type === 'deletion' && 'bg-status-danger/10')}>
          <span className="w-9 shrink-0 select-none pr-1 text-right tabular-nums text-muted-foreground/70">
            {numbered.oldLine ?? ''}
          </span>
          <span className="w-9 shrink-0 select-none pr-1 text-right tabular-nums text-muted-foreground/70">
            {numbered.newLine ?? ''}
          </span>
          <span aria-hidden="true" className={cn('w-3 shrink-0 select-none text-center',
            line.type === 'addition' && 'text-status-success',
            line.type === 'deletion' && 'text-status-danger')}>
            {line.type === 'addition' ? '+' : line.type === 'deletion' ? '−' : ''}
          </span>
          <LineCode content={line.content} html={lineHtml[index]}
            matched={lineMatchesQuery(line, query)} />
          {addCommentButton(numbered)}
        </div>
        {commentBlock(numbered)}
      </React.Fragment>
    );
  };

  return (
    <section ref={(node) => sectionRef(entry.key, node)}
      data-changes-file={entry.path}
      style={{
        contentVisibility: 'auto',
        containIntrinsicSize: `auto ${estimateChangesCardHeight({
          expanded,
          visibleLines: lines.length,
          statsOnly,
          hasLoadMore: remaining > 0,
          commentBlocks: fileComments.length + (draft ? 1 : 0),
        })}px`,
      }}
      className={cn('overflow-hidden rounded-xl border border-border bg-card',
        viewed && 'opacity-70')}>
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <button type="button" aria-expanded={expanded}
          aria-label={t(expanded ? 'chat.diff_card.collapse' : 'chat.diff_card.expand')}
          onClick={() => onToggle(entry.key)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          {expanded
            ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
          <span aria-hidden="true"
            className={cn('w-3 shrink-0 text-center font-mono text-xs font-semibold',
              STATUS_CLASS[entry.status])}
            title={t(`chat.diff_card.status.${entry.status}`)}>
            {STATUS_LETTER[entry.status]}
          </span>
          <span className="min-w-0 truncate text-xs">
            <span className="font-medium">{baseName(entry.path)}</span>
            {dirName(entry.path) && (
              <span className="ml-1.5 text-muted-foreground">{dirName(entry.path)}</span>
            )}
            {entry.previousPath && (
              <span className="ml-1.5 text-muted-foreground">
                ← {t('chat.changes.renamed_from',
                  { path: entry.previousPath })}
              </span>
            )}
          </span>
          {entry.occurrences > 1 && (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {t('chat.changes.occurrences', { count: entry.occurrences })}
            </span>
          )}
        </button>
        <span className="shrink-0 font-mono text-[11px] tabular-nums">
          <span className="text-status-success">+{entry.additions}</span>{' '}
          <span className="text-status-danger">−{entry.deletions}</span>
        </span>
        {entry.checkpointId && onRewind && (
          <button type="button" disabled={!rewindAvailable}
            title={rewindAvailable
              ? t('chat.changes.rewind')
              : t('chat.changes.rewind_unavailable')}
            aria-label={t('chat.changes.rewind')}
            onClick={() => onRewind(entry.checkpointId!)}
            className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40">
            <History className="size-3.5" />
          </button>
        )}
        <button type="button"
          disabled={!relativePath || !onOpenFile}
          title={relativePath && onOpenFile
            ? t('chat.changes.open_in_files')
            : t('chat.changes.open_in_files_unavailable')}
          aria-label={t('chat.changes.open_in_files')}
          onClick={() => relativePath && onOpenFile?.(relativePath)}
          className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40">
          <FileSymlink className="size-3.5" />
        </button>
        <button type="button"
          disabled={!relativePath || !onOpenExternal}
          title={relativePath && onOpenExternal
            ? t('chat.changes.external_open')
            : t('chat.changes.external_open_unavailable')}
          aria-label={t('chat.changes.external_open')}
          onClick={() => {
            if (relativePath && onOpenExternal) {
              void onOpenExternal(relativePath).catch((error: unknown) => {
                setExternalError(error instanceof Error
                  ? error.message : String(error));
              });
            }
          }}
          className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40">
          <ExternalLink className="size-3.5" />
        </button>
        {gitEntry.group && (
          <button type="button" data-changes-revert={entry.path}
            disabled={!onRevertGitFile || gitEntry.group === 'conflicted' || gitEntry.group === 'branch'}
            title={gitEntry.group === 'branch'
              ? revertUnavailableReason
                ?? t('chat.changes.revert_unavailable_branch')
              : !onRevertGitFile
              ? revertUnavailableReason ?? t('chat.changes.revert')
              : gitEntry.group === 'conflicted'
                ? t('chat.changes.revert_unavailable_conflict')
                : t('chat.changes.revert')}
            aria-label={t('chat.changes.revert')}
            onClick={() => { setConfirmingRevert(true); setRevertError(null); }}
            className="shrink-0 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40">
            {t('chat.changes.revert')}
          </button>
        )}
        <button type="button" aria-pressed={viewed}
          title={t('chat.changes.viewed')}
          aria-label={t('chat.changes.viewed')}
          data-changes-viewed={viewed || undefined}
          onClick={() => onToggleViewed(entry.key)}
          className={cn('flex size-5 shrink-0 items-center justify-center rounded-full border',
            viewed
              ? 'border-status-success bg-status-success text-white'
              : 'border-border text-transparent hover:border-muted-foreground')}>
          {viewed ? <Check className="size-3" /> : <Circle className="size-3" />}
        </button>
      </div>
      {confirmingRevert && gitEntry.group && (
        <div data-changes-revert-confirm
          className="border-t border-border/60 bg-muted/50 px-3 py-2 text-xs">
          <p>{t(`chat.changes.revert_confirm_${gitEntry.group}`,
            { path: entry.path })}</p>
          <div className="mt-1.5 flex gap-1">
            <button type="button" disabled={reverting}
              onClick={() => {
                if (!onRevertGitFile) return;
                setReverting(true);
                void onRevertGitFile(gitEntry)
                  .then(() => setConfirmingRevert(false))
                  .catch((error: unknown) => setRevertError(
                    error instanceof Error ? error.message : String(error)))
                  .finally(() => setReverting(false));
              }}
              className="rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-foreground/5 disabled:opacity-50">
              {t('chat.changes.revert_confirm_action')}
            </button>
            <button type="button" disabled={reverting}
              onClick={() => setConfirmingRevert(false)}
              className="rounded-md px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/5">
              {t('chat.changes.revert_cancel')}
            </button>
          </div>
        </div>
      )}
      {externalError && (
        <p role="alert" className="border-t border-border/60 px-3 py-2 text-[11px] text-status-danger">
          {t('chat.changes.external_open_failed',
            { message: externalError })}
        </p>
      )}
      {revertError && (
        <p role="alert" className="border-t border-border/60 px-3 py-2 text-[11px] text-status-danger">
          {t('chat.changes.revert_failed', { message: revertError })}
        </p>
      )}
      {expanded && staleComments.length > 0 && (
        <div className="border-t border-border/60 bg-muted/50 px-3 py-2 text-xs">
          <p className="text-[11px] text-muted-foreground">
            {t('chat.changes.comment_stale_note')}
          </p>
          {staleComments.map((comment) => commentRow(comment, true))}
        </div>
      )}
      {expanded && (
        statsOnly ? (
          <p className="border-t border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
            {gitEntry.group === 'conflicted'
              ? t('chat.changes.conflict_note')
              : gitEntry.kind === 'submodule'
                ? t('chat.changes.submodule_note')
                : entry.binary
                  ? t('chat.changes.binary_note', {
                    size: gitEntry.sizeBytes !== undefined
                      ? t('chat.changes.size_suffix',
                        { size: formatBytes(gitEntry.sizeBytes) }) : '',
                  })
                  : entry.truncated
                    ? t('chat.changes.file_truncated', {
                      additions: entry.additions,
                      deletions: entry.deletions,
                    })
                    : t('chat.changes.no_textual_diff', {
                      size: gitEntry.sizeBytes !== undefined
                        ? t('chat.changes.size_suffix',
                          { size: formatBytes(gitEntry.sizeBytes) }) : '',
                    })}
          </p>
        ) : (
          <div className="overflow-x-auto border-t border-border/60 py-1 font-mono text-[11px] leading-5">
            {gitEntry.kind === 'symlink' && (
              <p className="px-3 py-1 font-sans text-[11px] text-muted-foreground">
                {t('chat.changes.symlink_note', {
                  size: gitEntry.sizeBytes !== undefined
                    ? t('chat.changes.size_suffix',
                      { size: formatBytes(gitEntry.sizeBytes) }) : '',
                })}
              </p>
            )}
            {lines.map(unifiedRow)}
            {remaining > 0 && (
              <button type="button" onClick={() => onLoadMore(entry.key)}
                className="m-2 rounded-md border border-border px-3 py-1.5 font-sans text-xs hover:bg-foreground/5">
                {t('chat.diff_card.load_more', { remaining })}
              </button>
            )}
          </div>
        )
      )}
    </section>
  );
});
