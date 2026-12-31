'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, ChevronDown, ChevronRight, Circle, ExternalLink, FileSymlink,
  History, MessageSquarePlus, Search, X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { useShiki } from '../../lib/shiki';
import {
  DIFF_CARD_FILE_LINE_LIMIT, diffLanguageForPath,
} from '../../lib/diff-card';
import {
  aggregateChangesFiles, baseName, changesScopeLabel, dirName,
  fileMatchesQuery, hideWhitespaceOnlyLines, lineMatchesQuery,
  numberDiffLines, sideBySideRows, STATUS_LETTER, workspaceRelativePath,
  type ChangesCardEntry, type ChangesFileEntry, type ChangesScope,
  type NumberedDiffLine,
} from '../../lib/changes-pane';
import { PaneMenu, type PaneMenuItem } from './PaneMenu';
import {
  changesCommentsEmpty, changesCommentsStorageKey, emptyChangesComments,
  parseChangesComments, serializeChangesComments,
} from '../../lib/workspace-panel-boundary';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';

type Translate = (key: string, options?: Record<string, unknown>) => string;

export interface ChangesPaneProps {
  entries: ChangesCardEntry[];
  /** Bound local workspace; enables Go to file for local paths. */
  workspacePath?: string;
  /** Checkpoint rewind is currently allowed (local, not running). */
  rewindAvailable?: boolean;
  onRewind?: (checkpointId: string) => void;
  /** Open a workspace-relative path in the Files tab. */
  onOpenFile?: (relativePath: string) => void;
  /** Put a line comment into the composer; absent = comments stay local. */
  onSendComment?: (text: string) => void;
  /** Conversation identity for comment persistence: comments and an
   *  unsent draft survive tab/session switches and reload, stored
   *  only on this device under this scope. */
  commentScope?: string;
  permissionMode?: 'manual' | 'auto' | 'bypass';
  /** Stage/unstage/discard one workspace-relative path on the bound
   *  local git workspace; absent = stated unavailable, never faked. */
  onGitAction?: (input: {
    action: 'stage' | 'unstage' | 'discard';
    path: string; confirmed: boolean;
  }) => Promise<{ status?: string }>;
  gitUnavailableReason?: string;
  t: Translate;
}

const STATUS_CLASS: Record<ChangesFileEntry['status'], string> = {
  added: 'text-status-success',
  modified: 'text-status-warning',
  deleted: 'text-status-danger',
  renamed: 'text-muted-foreground',
};

function useLineHighlighter(language: string) {
  const { highlighter, isReady } = useShiki();
  return useMemo(() => (content: string): string | null => {
    if (!isReady || !highlighter || !content) return null;
    try {
      const langs = highlighter.getLoadedLanguages();
      const lang = langs.includes(language as never) ? language : 'text';
      const html = highlighter.codeToHtml(content, {
        lang, theme: 'github-light',
      });
      const match = /<code[^>]*>([\s\S]*)<\/code>/.exec(html);
      return match ? match[1].replace(/\n$/, '') : null;
    } catch {
      return null;
    }
  }, [highlighter, isReady, language]);
}

function LineCode({ content, highlight, wrap, matched }: {
  content: string;
  highlight: (content: string) => string | null;
  wrap: boolean;
  matched: boolean;
}) {
  const html = highlight(content);
  const className = cn(
    'min-w-0 flex-1 px-2 py-px',
    wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
    matched && 'bg-status-warning/20',
  );
  return html
    ? <span className={className} dangerouslySetInnerHTML={{ __html: html }} />
    : <span className={className}>{content || ' '}</span>;
}

interface CommentState {
  byLine: Record<string, string[]>;
  draftKey: string | null;
  draft: string;
}

function loadChangesComments(scope?: string): CommentState {
  if (!scope || typeof window === 'undefined') return emptyChangesComments;
  try {
    return parseChangesComments(window.localStorage.getItem(
      changesCommentsStorageKey(scope)));
  } catch {
    return emptyChangesComments;
  }
}

export function ChangesPane({
  entries, workspacePath, rewindAvailable, onRewind, onOpenFile,
  onSendComment, commentScope, permissionMode = 'auto', onGitAction,
  gitUnavailableReason, t,
}: ChangesPaneProps) {
  const [scope, setScope] = useState<ChangesScope>('all');
  const [showList, setShowList] = useState(true);
  const [listPosition, setListPosition] = useState<'top' | 'left'>('top');
  const [scopeOpen, setScopeOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [goToOpen, setGoToOpen] = useState(false);
  const [goToQuery, setGoToQuery] = useState('');
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [viewed, setViewed] = useState<ReadonlySet<string>>(new Set());
  const [sideBySide, setSideBySide] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [hideWhitespace, setHideWhitespace] = useState(false);
  const [visibleByPath, setVisibleByPath] =
    useState<Readonly<Record<string, number>>>({});
  const [comments, setComments] = useState<CommentState>(
    () => loadChangesComments(commentScope));
  const [loadedCommentScope, setLoadedCommentScope] =
    useState(commentScope);
  if (loadedCommentScope !== commentScope) {
    // Scope switch: load that conversation's comments render-phase,
    // so the previous conversation's draft is never painted (or
    // persisted) under the new scope.
    setLoadedCommentScope(commentScope);
    setComments(loadChangesComments(commentScope));
  }
  useEffect(() => {
    if (!commentScope || loadedCommentScope !== commentScope) return;
    try {
      const key = changesCommentsStorageKey(commentScope);
      if (changesCommentsEmpty(comments)) {
        window.localStorage.removeItem(key);
      } else {
        window.localStorage.setItem(
          key, serializeChangesComments(comments));
      }
    } catch { /* storage unavailable: comments stay in memory */ }
  }, [comments, commentScope, loadedCommentScope]);
  const fileRefs = useRef(new Map<string, HTMLElement>());
  const scopeRef = useRef<HTMLDivElement>(null);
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

  const files = useMemo(
    () => aggregateChangesFiles(entries, scope), [entries, scope]);
  const visibleFiles = useMemo(
    () => files.filter((file) => fileMatchesQuery(file, query)),
    [files, query]);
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

  const scrollToFile = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
    requestAnimationFrame(() => {
      fileRefs.current.get(path)?.scrollIntoView({ block: 'start' });
    });
  };

  const menuItems: PaneMenuItem[] = [
    {
      id: 'go-to-file', label: t('chat.changes.menu_go_to_file'),
      onSelect: () => setGoToOpen(true),
    },
    {
      id: 'show-file-list', label: t('chat.changes.menu_show_file_list'),
      checked: showList, onSelect: () => setShowList((value) => !value),
    },
    {
      id: 'file-list-position',
      label: t('chat.changes.menu_file_list_position'),
      children: [
        {
          id: 'file-list-top', label: t('chat.changes.menu_file_list_top'),
          checked: listPosition === 'top',
          onSelect: () => { setListPosition('top'); setShowList(true); },
        },
        {
          id: 'file-list-left',
          label: t('chat.changes.menu_file_list_left'),
          checked: listPosition === 'left',
          onSelect: () => { setListPosition('left'); setShowList(true); },
        },
      ],
    },
    {
      id: 'find', label: t('chat.changes.menu_find'), separatorBefore: true,
      checked: findOpen,
      onSelect: () => { setFindOpen((value) => !value); setQuery(''); },
    },
    {
      id: 'collapse-all', label: t('chat.changes.menu_collapse_all'),
      onSelect: () => setCollapsed(new Set(files.map((file) => file.path))),
    },
    {
      id: 'expand-all', label: t('chat.changes.menu_expand_all'),
      onSelect: () => setCollapsed(new Set()),
    },
    {
      id: 'side-by-side', label: t('chat.changes.menu_side_by_side'),
      separatorBefore: true, checked: sideBySide,
      onSelect: () => setSideBySide((value) => !value),
    },
    {
      id: 'word-wrap', label: t('chat.changes.menu_word_wrap'),
      checked: wrap, onSelect: () => setWrap((value) => !value),
    },
    {
      id: 'hide-whitespace', label: t('chat.changes.menu_hide_whitespace'),
      checked: hideWhitespace,
      onSelect: () => setHideWhitespace((value) => !value),
    },
    {
      id: 'reload', label: t('chat.changes.menu_reload'),
      separatorBefore: true, disabled: true,
      reason: t('chat.changes.reload_unavailable'),
    },
  ];

  if (entries.length === 0) {
    return (
      <div data-changes-pane className="text-xs text-muted-foreground">
        <p>{t('chat.local.panes.empty_diff')}</p>
        <p className="mt-1">{t('chat.changes.working_tree_unavailable')}</p>
      </div>
    );
  }

  const fileList = showList && (
    <ul data-changes-file-list
      className={cn('shrink-0 space-y-0.5 overflow-auto',
        listPosition === 'left' ? 'w-36 border-r border-border/60 pr-2' : 'max-h-44')}>
      {visibleFiles.map((file) => (
        <li key={file.key}>
          <button type="button" data-changes-file-entry={file.path}
            onClick={() => scrollToFile(file.path)}
            className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-foreground/5">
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
      ))}
    </ul>
  );

  return (
    <div data-changes-pane className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[46px] shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
        {/* Compare range is a button + menu (preview form), never a
            native select. */}
        <div ref={scopeRef} className="relative min-w-0 flex-1">
          <button type="button" data-changes-scope
            aria-haspopup="menu" aria-expanded={scopeOpen}
            aria-label={t('chat.changes.scope')}
            onClick={() => setScopeOpen((value) => !value)}
            className="flex max-w-full items-center gap-1 rounded-full bg-muted px-3 py-1.5 text-xs font-medium text-foreground hover:bg-foreground/5">
            <span className="min-w-0 truncate">
              {scope === 'all'
                ? t('chat.changes.scope_all')
                : changesScopeLabel(
                  entries.find((entry) => entry.id === scope)
                    ?? entries[0],
                  Math.max(0, entries.findIndex(
                    (entry) => entry.id === scope)))}
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
          {scopeOpen && (
            <div role="menu" data-changes-scope-menu
              className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
                'absolute left-0 top-full mt-1 w-72 border p-1.5')}>
              {[
                { id: 'all', label: t('chat.changes.scope_all') },
                ...entries.map((entry, index) => ({
                  id: entry.id,
                  label: changesScopeLabel(entry, index),
                })),
              ].map((option) => (
                <button key={option.id} type="button"
                  role="menuitemcheckbox"
                  aria-checked={scope === option.id}
                  data-changes-scope-option={option.id}
                  onClick={() => {
                    setScope(option.id); setScopeOpen(false);
                  }}
                  className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                    'flex w-full items-center text-left text-foreground')}>
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    {scope === option.id && <Check className="size-3.5" />}
                  </span>
                  <span className="min-w-0 truncate">{option.label}</span>
                </button>
              ))}
              <button type="button" role="menuitemcheckbox"
                aria-checked={false} disabled
                data-changes-scope-option="working-tree"
                className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                  'flex w-full items-center text-left text-foreground disabled:cursor-not-allowed disabled:opacity-50')}>
                <span className="size-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate">
                    {t('chat.changes.scope_working_tree')}
                  </span>
                  <span className="block text-[11px] leading-snug text-muted-foreground">
                    {t('chat.changes.working_tree_unavailable')}
                  </span>
                </span>
              </button>
            </div>
          )}
        </div>
        <span className="shrink-0 font-mono text-[11px] tabular-nums">
          <span className="text-status-success">+{totals.additions}</span>{' '}
          <span className="text-status-danger">−{totals.deletions}</span>
        </span>
        <PaneMenu label={t('chat.changes.menu')} items={menuItems}
          dataAttr="data-changes-menu" />
      </div>
      <p className="shrink-0 px-3 pt-1.5 text-[11px] text-muted-foreground">
        {t('chat.changes.working_tree_unavailable')}
      </p>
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
                    onClick={() => { setGoToOpen(false); scrollToFile(file.path); }}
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
        listPosition === 'left' ? 'flex-row' : 'flex-col')}>
        {fileList}
        <div className="min-h-0 min-w-0 flex-1 space-y-2 overflow-auto">
          {visibleFiles.map((file) => (
            <ChangesFileSection
              key={file.key}
              entry={file}
              expanded={!collapsed.has(file.path)}
              viewed={viewed.has(file.path)}
              sideBySide={sideBySide}
              wrap={wrap}
              hideWhitespace={hideWhitespace}
              query={query}
              visibleLimit={visibleByPath[file.path] ?? DIFF_CARD_FILE_LINE_LIMIT}
              comments={comments}
              setComments={setComments}
              onSendComment={onSendComment}
              relativePath={workspaceRelativePath(file.path, workspacePath)}
              onOpenFile={onOpenFile}
              permissionMode={permissionMode}
              onGitAction={onGitAction}
              gitUnavailableReason={gitUnavailableReason}
              rewindAvailable={rewindAvailable}
              onRewind={onRewind}
              sectionRef={(node) => {
                if (node) fileRefs.current.set(file.path, node);
                else fileRefs.current.delete(file.path);
              }}
              onToggle={() => setCollapsed((prev) => toggleIn(prev, file.path))}
              onToggleViewed={() => setViewed((prev) => toggleIn(prev, file.path))}
              onLoadMore={() => setVisibleByPath((prev) => ({
                ...prev,
                [file.path]: (prev[file.path] ?? DIFF_CARD_FILE_LINE_LIMIT)
                  + DIFF_CARD_FILE_LINE_LIMIT,
              }))}
              t={t}
            />
          ))}
          {visibleFiles.length === 0 && (
            <p className="text-xs text-muted-foreground">
              {t('chat.changes.find_none')}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function ChangesFileSection({
  entry, expanded, viewed, sideBySide, wrap, hideWhitespace, query,
  visibleLimit, comments, setComments, onSendComment, relativePath,
  onOpenFile, permissionMode, onGitAction, gitUnavailableReason,
  rewindAvailable, onRewind, sectionRef, onToggle,
  onToggleViewed, onLoadMore, t,
}: {
  entry: ChangesFileEntry;
  expanded: boolean;
  viewed: boolean;
  sideBySide: boolean;
  wrap: boolean;
  hideWhitespace: boolean;
  query: string;
  visibleLimit: number;
  comments: CommentState;
  setComments: React.Dispatch<React.SetStateAction<CommentState>>;
  onSendComment?: (text: string) => void;
  relativePath: string | null;
  onOpenFile?: (relativePath: string) => void;
  permissionMode: 'manual' | 'auto' | 'bypass';
  onGitAction?: ChangesPaneProps['onGitAction'];
  gitUnavailableReason?: string;
  rewindAvailable?: boolean;
  onRewind?: (checkpointId: string) => void;
  sectionRef: (node: HTMLElement | null) => void;
  onToggle: () => void;
  onToggleViewed: () => void;
  onLoadMore: () => void;
  t: Translate;
}) {
  const highlight = useLineHighlighter(diffLanguageForPath(entry.path));
  const allLines = useMemo(() => {
    const numbered = numberDiffLines(entry.file);
    return hideWhitespace ? hideWhitespaceOnlyLines(numbered) : numbered;
  }, [entry.file, hideWhitespace]);
  const lines = allLines.slice(0, visibleLimit);
  const remaining = allLines.length - lines.length;
  const statsOnly = entry.binary
    || (entry.truncated && entry.file.hunks.length === 0);
  const [pendingGitAction, setPendingGitAction] = useState<
    'stage' | 'unstage' | 'discard' | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  const [gitNotice, setGitNotice] = useState<string | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  const gitReason = !onGitAction
    ? gitUnavailableReason ?? t('chat.changes.git_unavailable')
    : !relativePath
      ? t('chat.changes.open_in_files_unavailable')
      : undefined;
  const runGitAction = async (
    action: 'stage' | 'unstage' | 'discard',
  ) => {
    if (!relativePath || !onGitAction || gitBusy) return;
    setPendingGitAction(null);
    setGitBusy(true);
    setGitNotice(null);
    setGitError(null);
    try {
      const result = await onGitAction({
        action, path: relativePath, confirmed: true,
      });
      setGitNotice([
        t('chat.changes.git_done', {
          action: t(`chat.changes.git_${action}`), path: relativePath,
        }),
        result.status ? `(${result.status})` : '',
        t('chat.changes.git_refresh_note'),
      ].filter(Boolean).join(' '));
    } catch (err) {
      setGitError(t('chat.changes.git_failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setGitBusy(false);
    }
  };
  const requestGitAction = (
    action: 'stage' | 'unstage' | 'discard',
  ) => {
    // Discard is destructive (always confirmed); the manual tier
    // confirms every git action. Other tiers run directly.
    if (action === 'discard' || permissionMode === 'manual') {
      setPendingGitAction(action);
      setGitNotice(null);
      setGitError(null);
    } else {
      void runGitAction(action);
    }
  };

  const lineKey = (numbered: NumberedDiffLine, index: number) =>
    `${entry.path}|${numbered.oldLine ?? ''}|${numbered.newLine ?? ''}|${index}`;

  const commentBlock = (key: string, numbered: NumberedDiffLine) => {
    const existing = comments.byLine[key] ?? [];
    const drafting = comments.draftKey === key;
    if (existing.length === 0 && !drafting) return null;
    const location = `${entry.path}:${numbered.newLine ?? numbered.oldLine ?? ''}`;
    return (
      <div className="border-y border-border/60 bg-muted/50 px-3 py-2 font-sans text-xs">
        <p className="text-[11px] text-muted-foreground">
          {t('chat.changes.comment_local_note')}
        </p>
        {existing.map((text, index) => (
          <div key={index} className="mt-1.5 flex items-start gap-2">
            <p className="min-w-0 flex-1 whitespace-pre-wrap">{text}</p>
            {onSendComment && (
              <button type="button"
                onClick={() => onSendComment(`${location}\n${text}`)}
                className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[11px] hover:bg-foreground/5">
                {t('chat.changes.comment_send')}
              </button>
            )}
            <button type="button" aria-label={t('chat.changes.comment_delete')}
              onClick={() => setComments((prev) => ({
                ...prev,
                byLine: {
                  ...prev.byLine,
                  [key]: (prev.byLine[key] ?? []).filter((_, i) => i !== index),
                },
              }))}
              className="shrink-0 rounded-md p-0.5 text-muted-foreground hover:bg-foreground/5">
              <X className="size-3.5" />
            </button>
          </div>
        ))}
        {drafting && (
          <div className="mt-1.5">
            <textarea autoFocus value={comments.draft} rows={2}
              onChange={(event) => setComments((prev) => ({
                ...prev, draft: event.target.value,
              }))}
              placeholder={t('chat.changes.comment_placeholder')}
              aria-label={t('chat.changes.comment_add')}
              className="w-full rounded-md border border-border bg-background p-2 text-xs" />
            <div className="mt-1 flex gap-1">
              <button type="button" disabled={!comments.draft.trim()}
                onClick={() => setComments((prev) => ({
                  byLine: {
                    ...prev.byLine,
                    [key]: [...(prev.byLine[key] ?? []), prev.draft.trim()],
                  },
                  draftKey: null, draft: '',
                }))}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-foreground/5 disabled:opacity-50">
                {t('chat.changes.comment_add')}
              </button>
              <button type="button"
                onClick={() => setComments((prev) => ({
                  ...prev, draftKey: null, draft: '',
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

  const addCommentButton = (key: string) => (
    <button type="button" aria-label={t('chat.changes.comment_add')}
      title={t('chat.changes.comment_add')}
      onClick={() => setComments((prev) => ({
        ...prev, draftKey: key, draft: '',
      }))}
      className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 hover:bg-foreground/5 hover:text-foreground focus:opacity-100 group-hover:opacity-100">
      <MessageSquarePlus className="size-3.5" />
    </button>
  );

  const unifiedRow = (numbered: NumberedDiffLine, index: number) => {
    const key = lineKey(numbered, index);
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
          <LineCode content={line.content} highlight={highlight} wrap={wrap}
            matched={lineMatchesQuery(line, query)} />
          {addCommentButton(key)}
        </div>
        {commentBlock(key, numbered)}
      </React.Fragment>
    );
  };

  const sideCell = (numbered: NumberedDiffLine | null, side: 'left' | 'right') => {
    if (!numbered) return <div className="min-w-0 flex-1 bg-muted/40" />;
    const { line } = numbered;
    return (
      <div className={cn('flex min-w-0 flex-1 items-stretch',
        line.type === 'addition' && 'bg-status-success/10',
        line.type === 'deletion' && 'bg-status-danger/10')}>
        <span className="w-9 shrink-0 select-none pr-1 text-right tabular-nums text-muted-foreground/70">
          {(side === 'left' ? numbered.oldLine : numbered.newLine) ?? ''}
        </span>
        <LineCode content={line.content} highlight={highlight} wrap={wrap}
          matched={lineMatchesQuery(line, query)} />
      </div>
    );
  };

  return (
    <section ref={sectionRef} data-changes-file={entry.path}
      className={cn('overflow-hidden rounded-xl border border-border bg-card',
        viewed && 'opacity-70')}>
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <button type="button" aria-expanded={expanded}
          aria-label={t(expanded ? 'chat.diff_card.collapse' : 'chat.diff_card.expand')}
          onClick={onToggle}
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
                ← {entry.previousPath}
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
        {(['stage', 'unstage', 'discard'] as const).map((action) => (
          <button key={action} type="button"
            data-changes-git-action={action}
            disabled={Boolean(gitReason) || gitBusy}
            title={gitReason ?? t(`chat.changes.git_${action}`)}
            aria-label={t(`chat.changes.git_${action}`)}
            onClick={() => requestGitAction(action)}
            className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40">
            {t(`chat.changes.git_${action}`)}
          </button>
        ))}
        <button type="button" disabled
          title={t('chat.changes.external_open_unavailable')}
          aria-label={t('chat.changes.external_open')}
          className="shrink-0 cursor-not-allowed rounded-md p-1 text-muted-foreground opacity-40">
          <ExternalLink className="size-3.5" />
        </button>
        <button type="button" aria-pressed={viewed}
          title={t('chat.changes.viewed')}
          aria-label={t('chat.changes.viewed')}
          data-changes-viewed={viewed || undefined}
          onClick={onToggleViewed}
          className={cn('flex size-5 shrink-0 items-center justify-center rounded-full border',
            viewed
              ? 'border-status-success bg-status-success text-white'
              : 'border-border text-transparent hover:border-muted-foreground')}>
          {viewed ? <Check className="size-3" /> : <Circle className="size-3" />}
        </button>
      </div>
      {pendingGitAction && relativePath && (
        <div role="alert" data-changes-git-confirm
          className="flex flex-wrap items-center gap-1.5 border-t border-border/60 bg-muted/50 px-3 py-1.5 text-xs">
          <span>
            {pendingGitAction === 'discard'
              ? t('chat.changes.git_discard_confirm', { path: relativePath })
              : t('chat.changes.git_manual_confirm')}
            {pendingGitAction === 'discard'
              && permissionMode === 'manual'
              ? ` ${t('chat.changes.git_manual_confirm')}` : ''}
          </span>
          <button type="button" disabled={gitBusy}
            onClick={() => void runGitAction(pendingGitAction)}
            className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-foreground/5 disabled:opacity-50">
            {t('chat.changes.git_confirm')}
          </button>
          <button type="button" onClick={() => setPendingGitAction(null)}
            className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-foreground/5">
            {t('chat.changes.git_cancel')}
          </button>
        </div>
      )}
      {gitNotice && (
        <p role="status" data-changes-git-notice
          className="border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          {gitNotice}
        </p>
      )}
      {gitError && (
        <p role="alert" data-changes-git-error
          className="border-t border-border/60 px-3 py-1.5 text-[11px] text-status-warning">
          {gitError}
        </p>
      )}
      {expanded && (
        statsOnly ? (
          <p className="border-t border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
            {entry.binary
              ? t('chat.diff_card.binary')
              : t('chat.diff_card.truncated_file')}
          </p>
        ) : (
          <div className="overflow-x-auto border-t border-border/60 py-1 font-mono text-[11px] leading-5">
            {sideBySide
              ? sideBySideRows(lines).map((row, index) => (
                <div key={index} className="flex items-stretch">
                  {sideCell(row.left, 'left')}
                  <div className="w-px shrink-0 bg-border/60" />
                  {sideCell(row.right, 'right')}
                </div>
              ))
              : lines.map(unifiedRow)}
            {remaining > 0 && (
              <button type="button" onClick={onLoadMore}
                className="m-2 rounded-md border border-border px-3 py-1.5 font-sans text-xs hover:bg-foreground/5">
                {t('chat.diff_card.load_more', { remaining })}
              </button>
            )}
          </div>
        )
      )}
    </section>
  );
}
