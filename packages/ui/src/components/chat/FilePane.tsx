'use client';

import React, {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import {
  ChevronDown, ChevronRight, Database, File,
  FileArchive, FileAudio, FileCode2, FileCog, FileImage,
  FileLock2, FileSpreadsheet, FileSymlink, FileTerminal, FileText,
  FileVideo, Folder, FolderGit2, FolderOpen, KeyRound, LoaderCircle,
  Package, Palette, Presentation, Search, X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { baseName } from '../../lib/changes-pane';
import {
  ancestorDirs, classifyFilesError, DEFAULT_FILE_TREE_POSITION,
  entryIconKind, FILE_TREE_POSITIONS, fileIconKind,
  fileLanguage, filePreviewKind, filterTreePaths, firstTreeFilterMatch,
  hasVisibleTreeChild,
  isDotEntryName, isPackageDirName,
  neighborAfterClose, tabTitle, visibleEntries,
  type FileIconKind, type FilesEmptyReason, type FileTreePosition,
} from '../../lib/files-pane';
import type {
  LocalWorkspaceDirListing, LocalWorkspaceEntry, LocalWorkspaceFileContent,
} from '../../lib/local-session';
import { useShiki } from '../../lib/shiki';
import { ChatMarkdown } from './ChatMarkdown';
import { PaneMenu, type PaneMenuItem } from './PaneMenu';
import {
  SkillPreviewPanel, type SkillPreviewAttachment,
} from './SkillPreviewPanel';

type Translate = (key: string, options?: any) => string;

export interface FilePaneLoader {
  list: (path: string) => Promise<LocalWorkspaceDirListing>;
  read: (path: string) => Promise<LocalWorkspaceFileContent>;
  /** Absent = read-only surface (cloud bound workspace). */
  write?: (request: {
    path: string; content: string; confirmed?: boolean; expectedMtimeMs?: number;
  }) => Promise<{ path: string; sizeBytes: number; mtimeMs: number }>;
}

export interface FilePaneProps {
  loader?: FilePaneLoader;
  /** Workspace identity; changing it resets tree/tabs so files from
   *  the previous workspace never leak into the new one. */
  loaderKey?: string;
  /** Local and cloud render the identical pane; only the loader and
   *  the read-only/unbound wording differ by surface. */
  surface?: 'local' | 'cloud';
  /** Why there is no loader (unbound folder/repository). */
  emptyReason?: FilesEmptyReason;
  permissionMode?: 'manual' | 'auto' | 'bypass';
  onAskModify?: (path: string) => void;
  /** External open request (Changes tab Go to file); nonce refocuses. */
  openRequest?: { path: string; nonce: number } | null;
  /**
   * Attachment/skill preview hosted as a file tab inside this pane.
   * Opening, switching to, or closing it never unmounts the pane, so
   * tree expansion, open file tabs, drafts and scroll survive.
   */
  attachment?: SkillPreviewAttachment | null;
  onCloseAttachment?: () => void;
  onSaveSkill?: (content: string) => Promise<{ name: string }>;
  t: Translate;
}

interface OpenFileTab {
  file: LocalWorkspaceFileContent;
  draft: string;
  saved: boolean;
  mode: 'preview' | 'source';
}

const ATTACHMENT_TAB_ID = '__attachment__';
/** Tree filter loads unloaded directories up to this cap; beyond it
 *  the pane states the filter may be incomplete instead of silently
 *  presenting a partial tree as the whole workspace. */
const FILTER_MAX_DIRS = 400;
const FILTER_DEBOUNCE_MS = 200;
const PREVIEW_MAX_LINES = 2000;
const HIGHLIGHT_MAX_CHARS = 100_000;
const HIGHLIGHT_MAX_LINES = 600;

const ICONS: Record<FileIconKind, React.ComponentType<{ className?: string }>> = {
  folder: Folder,
  'folder-open': FolderOpen,
  package: Package,
  symlink: FileSymlink,
  markdown: FileText,
  image: FileImage,
  code: FileCode2,
  config: FileCog,
  text: FileText,
  archive: FileArchive,
  audio: FileAudio,
  video: FileVideo,
  pdf: FileText,
  spreadsheet: FileSpreadsheet,
  presentation: Presentation,
  database: Database,
  lockfile: FileLock2,
  secret: KeyRound,
  git: FolderGit2,
  shell: FileTerminal,
  style: Palette,
  generic: File,
};

export function FileKindIcon({ kind, className }: {
  kind: FileIconKind; className?: string;
}) {
  const Icon = ICONS[kind] ?? File;
  return <Icon className={cn('size-3.5 shrink-0', className)} aria-hidden />;
}

/** Read-only code/text preview with line numbers and syntax highlight. */
function CodePreview({ content, path, wrap, tabSize, t }: {
  content: string;
  path: string;
  wrap: boolean;
  tabSize: number;
  t: Translate;
}) {
  const { highlighter, isReady } = useShiki();
  const language = fileLanguage(path);
  const lines = useMemo(() => content.split('\n'), [content]);
  const shown = lines.slice(0, PREVIEW_MAX_LINES);
  const highlight = useCallback((line: string): string | null => {
    if (!isReady || !highlighter || !line
      || content.length > HIGHLIGHT_MAX_CHARS
      || lines.length > HIGHLIGHT_MAX_LINES) return null;
    try {
      const langs = highlighter.getLoadedLanguages();
      const lang = langs.includes(language as never) ? language : 'text';
      if (lang === 'text') return null;
      const html = highlighter.codeToHtml(line, {
        lang, theme: 'github-light',
      });
      const match = /<code[^>]*>([\s\S]*)<\/code>/.exec(html);
      return match ? match[1].replace(/\n$/, '') : null;
    } catch {
      return null;
    }
  }, [highlighter, isReady, language, content.length, lines.length]);

  return (
    <div data-file-code-preview className="py-1 font-mono text-xs leading-5">
      {shown.map((line, index) => {
        const html = highlight(line);
        return (
          <div key={index} className="flex">
            <span aria-hidden
              className="w-10 shrink-0 select-none pr-3 text-right text-muted-foreground/60 tabular-nums">
              {index + 1}
            </span>
            {html ? (
              <span style={{ tabSize }}
                className={cn('min-w-0 flex-1',
                  wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre')}
                dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <span style={{ tabSize }}
                className={cn('min-w-0 flex-1',
                  wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre')}>
                {line || ' '}
              </span>
            )}
          </div>
        );
      })}
      {lines.length > PREVIEW_MAX_LINES && (
        <p className="px-3 py-1 text-[11px] text-muted-foreground">
          {t('chat.files.preview_lines_truncated', { count: PREVIEW_MAX_LINES })}
        </p>
      )}
    </div>
  );
}

/**
 * Workspace file tree + file tabs (DESIGN.md §5.2 Files). Local
 * sessions edit and save in place; the cloud bound workspace reuses
 * the identical pane read-only. Attachment/skill preview is a tab in
 * the same strip, never a whole-pane replacement.
 */
export function FilePane({
  loader, loaderKey, surface = 'local', emptyReason, permissionMode = 'auto',
  onAskModify, openRequest, attachment, onCloseAttachment, onSaveSkill, t,
}: FilePaneProps) {
  const [dirs, setDirs] = useState<Record<string, LocalWorkspaceEntry[]>>({});
  const [truncatedDirs, setTruncatedDirs] = useState<Record<string, boolean>>({});
  const [dirErrors, setDirErrors] = useState<Record<string, string>>({});
  const [rootError, setRootError] = useState<{
    reason: FilesEmptyReason; message: string;
  } | null>(null);
  const [rootLoaded, setRootLoaded] = useState(false);
  // Default expansion: root level only. Opening a file expands just
  // its ancestor chain; nothing deep is unfolded by default.
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']));
  const [tabs, setTabs] = useState<OpenFileTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [confirmingSavePath, setConfirmingSavePath] = useState<string | null>(null);
  const [confirmClosePath, setConfirmClosePath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showTree, setShowTree] = useState(true);
  // Tree sits left or right of the preview, left by default; there
  // is no top position. Switching only flips flex order, so open
  // tabs, drafts, preview mode and scroll survive untouched.
  const [treePosition, setTreePosition] = useState<FileTreePosition>(
    DEFAULT_FILE_TREE_POSITION,
  );
  const [showDotFiles, setShowDotFiles] = useState(true);
  const [wrap, setWrap] = useState(true);
  const [autoSave, setAutoSave] = useState(false);
  const [tabSize, setTabSize] = useState(2);
  // Tree name filter (search box above the tree). Filtering never
  // mutates `expanded` or the open tabs: clearing the query restores
  // the full tree with the expansion state from before the search.
  const [treeFilterQuery, setTreeFilterQuery] = useState('');
  const [filterLoading, setFilterLoading] = useState(false);
  const [filterIncomplete, setFilterIncomplete] = useState(false);
  const [filterCollapsed, setFilterCollapsed] = useState<Set<string>>(
    new Set(),
  );
  const [dismissedAttachmentKey, setDismissedAttachmentKey] = useState<string | null>(null);
  const handledNonceRef = useRef<number | null>(null);
  const previousFileIdRef = useRef<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const treeFilterInputRef = useRef<HTMLInputElement>(null);
  const pendingFilterFocusRef = useRef(false);
  const filterLoadTokenRef = useRef(0);
  const dirsRef = useRef(dirs);
  dirsRef.current = dirs;
  const panelRefs = useRef(new Map<string, HTMLDivElement>());
  const scrollMemoryRef = useRef(new Map<string, number>());
  const revealPathRef = useRef<string | null>(null);

  const attachmentKey = attachment
    ? `${attachment.name ?? ''}\n${attachment.url}` : null;
  const showAttachment = Boolean(attachment)
    && attachmentKey !== dismissedAttachmentKey;

  const loadDir = useCallback(async (
    path: string,
  ): Promise<LocalWorkspaceEntry[] | null> => {
    if (!loader) return null;
    try {
      const listing = await loader.list(path);
      setDirs((prev) => ({ ...prev, [path]: listing.entries }));
      setTruncatedDirs((prev) => ({ ...prev, [path]: listing.truncated }));
      setDirErrors((prev) => {
        if (!(path in prev)) return prev;
        const next = { ...prev };
        delete next[path];
        return next;
      });
      if (path === '') {
        setRootLoaded(true);
        setRootError(null);
      }
      return listing.entries;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (path === '') {
        setRootLoaded(true);
        setRootError({ reason: classifyFilesError(err), message });
      } else {
        setDirErrors((prev) => ({ ...prev, [path]: message }));
      }
      return null;
    }
  }, [loader]);

  useEffect(() => {
    if (loader) void loadDir('');
  }, [loadDir, loader]);

  // A new attachment preview opens as the active file tab; the file
  // tab it displaced is remembered and restored on close.
  const lastAttachmentRef = useRef<SkillPreviewAttachment | null>(null);
  useEffect(() => {
    if (attachment && attachment !== lastAttachmentRef.current) {
      lastAttachmentRef.current = attachment;
      setDismissedAttachmentKey(null);
      setActiveId((current) => {
        if (current && current !== ATTACHMENT_TAB_ID) {
          previousFileIdRef.current = current;
        }
        return ATTACHMENT_TAB_ID;
      });
    }
    if (!attachment) {
      lastAttachmentRef.current = null;
      setActiveId((current) => (current === ATTACHMENT_TAB_ID
        ? previousFileIdRef.current : current));
    }
  }, [attachment]);

  // Workspace switch: drop the previous workspace's tree and tabs
  // (the attachment tab is session-scoped and survives).
  const lastLoaderKeyRef = useRef(loaderKey);
  useEffect(() => {
    if (lastLoaderKeyRef.current === loaderKey) return;
    lastLoaderKeyRef.current = loaderKey;
    setDirs({});
    setTruncatedDirs({});
    setDirErrors({});
    setRootError(null);
    setRootLoaded(false);
    setExpanded(new Set(['']));
    setTabs([]);
    setConfirmClosePath(null);
    setConfirmingSavePath(null);
    filterLoadTokenRef.current += 1;
    setTreeFilterQuery('');
    setFilterLoading(false);
    setFilterIncomplete(false);
    setFilterCollapsed(new Set());
    previousFileIdRef.current = null;
    scrollMemoryRef.current.clear();
    panelRefs.current.clear();
    setActiveId((current) => (current === ATTACHMENT_TAB_ID
      ? current : null));
  }, [loaderKey]);

  // Restore the active panel's scroll position after a tab switch
  // (hidden panels keep their DOM, this covers display:none resets).
  useEffect(() => {
    if (!activeId) return;
    const panel = panelRefs.current.get(activeId);
    const remembered = scrollMemoryRef.current.get(activeId);
    if (panel && remembered !== undefined) panel.scrollTop = remembered;
  }, [activeId]);

  // Reveal an externally opened file in the tree once its rows render.
  useEffect(() => {
    const path = revealPathRef.current;
    if (!path || !treeRef.current) return;
    const row = treeRef.current.querySelector(
      `[data-file-entry="${CSS.escape(path)}"]`,
    );
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      revealPathRef.current = null;
    }
  }, [dirs, expanded, activeId]);

  // Filter result over the directories loaded so far; the effect
  // below loads the rest of the workspace so a match in a directory
  // nobody expanded yet still surfaces with its ancestor chain.
  const treeFilter = useMemo(
    () => filterTreePaths(dirs, treeFilterQuery, { showDotFiles }),
    [dirs, treeFilterQuery, showDotFiles],
  );
  const filtering = treeFilter !== null;

  useEffect(() => {
    if (!loader || !treeFilterQuery.trim()) {
      filterLoadTokenRef.current += 1;
      setFilterLoading(false);
      setFilterIncomplete(false);
      return;
    }
    const token = filterLoadTokenRef.current + 1;
    filterLoadTokenRef.current = token;
    setFilterCollapsed(new Set());
    const timer = setTimeout(() => {
      void (async () => {
        setFilterLoading(true);
        let incomplete = false;
        const queue = [''];
        const queued = new Set(queue);
        let visited = 0;
        while (queue.length > 0) {
          if (filterLoadTokenRef.current !== token) return;
          if (visited >= FILTER_MAX_DIRS) {
            incomplete = true;
            break;
          }
          const dir = queue.shift()!;
          visited += 1;
          const raw = dirsRef.current[dir] ?? await loadDir(dir);
          if (raw === null) {
            // A directory that fails to load may hide matches; say
            // the filter is incomplete rather than claim no match.
            incomplete = true;
            continue;
          }
          for (const entry of visibleEntries(raw, { showDotFiles })) {
            if (entry.kind === 'directory'
              && !isPackageDirName(entry.name)
              && !queued.has(entry.path)) {
              queued.add(entry.path);
              queue.push(entry.path);
            }
          }
        }
        if (filterLoadTokenRef.current !== token) return;
        setFilterIncomplete(incomplete);
        setFilterLoading(false);
      })();
    }, FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [loader, treeFilterQuery, showDotFiles, loadDir]);

  // "Go to file or search" reveals the tree and focuses its filter
  // box; the input may mount only after the tree becomes visible.
  useEffect(() => {
    if (showTree && pendingFilterFocusRef.current) {
      pendingFilterFocusRef.current = false;
      treeFilterInputRef.current?.focus();
      treeFilterInputRef.current?.select();
    }
  }, [showTree]);

  const clearTreeFilter = useCallback(() => {
    setTreeFilterQuery('');
    setFilterCollapsed(new Set());
  }, []);

  const toggleDir = useCallback((path: string) => {
    if (filtering) {
      // Collapse/expand inside the filter is filter-local; the
      // pre-search expansion state stays untouched for clearing.
      setFilterCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
      return;
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else {
        next.add(path);
        if (!dirs[path]) void loadDir(path);
      }
      return next;
    });
  }, [dirs, loadDir, filtering]);

  const revealAncestors = useCallback(async (path: string) => {
    const ancestors = ancestorDirs(path);
    if (ancestors.length === 0) return;
    setExpanded((prev) => new Set([...prev, '', ...ancestors]));
    await Promise.all(
      ancestors.filter((dir) => !dirs[dir]).map((dir) => loadDir(dir)),
    );
  }, [dirs, loadDir]);

  const openFile = useCallback(async (path: string, reveal = false) => {
    if (!loader) return;
    setError(null);
    setNotice(null);
    if (reveal) revealPathRef.current = path;
    void revealAncestors(path);
    if (tabs.some((tab) => tab.file.path === path)) {
      setActiveId(path);
      return;
    }
    try {
      const file = await loader.read(path);
      const previewKind = filePreviewKind(path, file.binary);
      setTabs((prev) => prev.some((tab) => tab.file.path === path)
        ? prev
        : [...prev, {
            file, draft: file.content, saved: false,
            mode: previewKind === 'markdown' || previewKind === 'image'
              ? 'preview' : 'source',
          }]);
      setActiveId(path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [loader, tabs, revealAncestors]);

  useEffect(() => {
    if (!openRequest || handledNonceRef.current === openRequest.nonce) return;
    handledNonceRef.current = openRequest.nonce;
    void openFile(openRequest.path, true);
  }, [openRequest, openFile]);

  const activeTab = tabs.find((tab) => tab.file.path === activeId) ?? null;
  const isDirty = useCallback((tab: OpenFileTab) => (
    !tab.file.binary && tab.draft !== tab.file.content
  ), []);

  const saveTab = useCallback(async (path: string, confirmed: boolean) => {
    if (!loader?.write) return false;
    const tab = tabs.find((item) => item.file.path === path);
    if (!tab) return false;
    setConfirmingSavePath(null);
    setError(null);
    try {
      const result = await loader.write({
        path: tab.file.path, content: tab.draft, confirmed,
        expectedMtimeMs: tab.file.mtimeMs || undefined,
      });
      setTabs((prev) => prev.map((item) => item.file.path === path
        ? {
            ...item, saved: true,
            file: {
              ...item.file, content: item.draft,
              mtimeMs: result.mtimeMs, sizeBytes: result.sizeBytes,
            },
          }
        : item));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [loader, tabs]);

  // Auto save: debounced write of every dirty tab. Manual tier
  // confirms each save, so auto save is unavailable there.
  const autoSaveAvailable = Boolean(loader?.write) && permissionMode !== 'manual';
  const dirtyPaths = tabs.filter(isDirty).map((tab) => tab.file.path);
  const dirtyKey = dirtyPaths.join('\n');
  const draftKey = tabs.map((tab) => tab.draft).join('\0');
  useEffect(() => {
    if (!autoSave || !autoSaveAvailable || dirtyPaths.length === 0) return;
    const timer = setTimeout(() => {
      void (async () => {
        for (const path of dirtyPaths) await saveTab(path, false);
      })();
    }, 800);
    return () => clearTimeout(timer);
    // draftKey re-arms the debounce while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSave, autoSaveAvailable, dirtyKey, draftKey, saveTab]);

  const closeTabNow = useCallback((path: string) => {
    setConfirmClosePath(null);
    setTabs((prev) => {
      const next = prev.filter((tab) => tab.file.path !== path);
      setActiveId((active) => {
        if (active !== path) return active;
        return neighborAfterClose(
          prev.map((tab) => tab.file.path), path,
        ) ?? (showAttachment ? ATTACHMENT_TAB_ID : null);
      });
      return next;
    });
    scrollMemoryRef.current.delete(path);
    panelRefs.current.delete(path);
  }, [showAttachment]);

  const requestCloseTab = useCallback((path: string) => {
    const tab = tabs.find((item) => item.file.path === path);
    // A dirty tab never closes silently: the confirm bar offers
    // save-and-close or discard, so a draft cannot vanish by misclick.
    if (tab && isDirty(tab) && loader?.write) {
      setConfirmClosePath(path);
      setActiveId(path);
      return;
    }
    closeTabNow(path);
  }, [tabs, isDirty, loader, closeTabNow]);

  const closeAttachmentTab = useCallback(() => {
    if (attachmentKey) setDismissedAttachmentKey(attachmentKey);
    onCloseAttachment?.();
    setActiveId((current) => (current === ATTACHMENT_TAB_ID
      ? previousFileIdRef.current
        ?? tabs[tabs.length - 1]?.file.path ?? null
      : current));
  }, [attachmentKey, onCloseAttachment, tabs]);

  const menuItems: PaneMenuItem[] = [
    {
      id: 'go-to-or-search', label: t('chat.files.menu_go_to_or_search'),
      onSelect: () => {
        pendingFilterFocusRef.current = true;
        setShowTree(true);
        // Tree already visible: focus now; the effect covers the
        // reveal case where the input mounts after this handler.
        treeFilterInputRef.current?.focus();
        treeFilterInputRef.current?.select();
      },
    },
    {
      id: 'show-tree', label: t('chat.files.menu_show_tree'),
      checked: showTree, onSelect: () => setShowTree((value) => !value),
    },
    {
      id: 'tree-position', label: t('chat.files.menu_tree_position'),
      children: FILE_TREE_POSITIONS.map((position): PaneMenuItem => ({
        id: `tree-${position}`,
        label: t(`chat.files.menu_tree_${position}`),
        checked: treePosition === position,
        onSelect: () => { setTreePosition(position); setShowTree(true); },
      })),
    },
    {
      id: 'collapse-folders', label: t('chat.files.menu_collapse_folders'),
      onSelect: () => {
        if (treeFilter) {
          setFilterCollapsed(new Set(treeFilter.visible));
        } else {
          setExpanded(new Set(['']));
        }
      },
    },
    {
      id: 'show-dot-files', label: t('chat.files.menu_show_dot_files'),
      checked: showDotFiles,
      onSelect: () => setShowDotFiles((value) => !value),
    },
    {
      id: 'word-wrap', label: t('chat.files.menu_word_wrap'),
      separatorBefore: true, checked: wrap,
      onSelect: () => setWrap((value) => !value),
    },
    {
      id: 'auto-save', label: t('chat.files.menu_auto_save'),
      checked: autoSave, disabled: !autoSaveAvailable,
      reason: !loader?.write
        ? t('chat.files.auto_save_readonly')
        : t('chat.files.auto_save_manual'),
      onSelect: () => setAutoSave((value) => !value),
    },
    ...[2, 4, 8].map((size): PaneMenuItem => ({
      id: `tab-size-${size}`,
      label: t('chat.files.menu_tab_size', { size }),
      separatorBefore: size === 2,
      checked: tabSize === size,
      onSelect: () => setTabSize(size),
    })),
  ];

  const emptyReasonText = (reason: FilesEmptyReason): string => {
    switch (reason) {
      case 'unbound-local': return t('chat.files.empty_unbound_local');
      case 'unbound-cloud': return t('chat.files.empty_unbound_cloud');
      case 'empty-directory': return t('chat.files.empty_directory_root');
      case 'no-permission': return t('chat.files.empty_no_permission');
      case 'not-found': return t('chat.files.empty_not_found');
      default: return t('chat.files.empty_load_failed');
    }
  };

  const renderEntries = (path: string, depth: number): React.ReactNode => {
    const raw = dirs[path];
    if (!raw) {
      return dirErrors[path] ? (
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-status-warning"
          style={{ paddingLeft: depth * 14 + 8 }}>
          <span className="min-w-0 truncate">{dirErrors[path]}</span>
          <button type="button" onClick={() => void loadDir(path)}
            className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted">
            {t('chat.files.retry')}
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground"
          style={{ paddingLeft: depth * 14 + 8 }}>
          <LoaderCircle className="size-3 animate-spin" />
          {t('chat.files.loading')}
        </div>
      );
    }
    const allEntries = visibleEntries(raw, { showDotFiles });
    const entries = treeFilter
      ? allEntries.filter((entry) => treeFilter.visible.has(entry.path))
      : allEntries;
    if (entries.length === 0) {
      return (
        <p className="px-2 py-1 text-xs italic text-muted-foreground"
          style={{ paddingLeft: depth * 14 + 8 }}>
          {raw.length > 0
            ? t('chat.files.empty_filtered')
            : t('chat.files.empty_directory')}
        </p>
      );
    }
    return (
      <ul role={depth === 0 ? 'tree' : 'group'}
        aria-label={depth === 0 ? t('chat.files.tree_label') : undefined}
        className="space-y-px">
        {entries.map((entry) => {
          const isDir = entry.kind === 'directory';
          const isPackage = isDir && isPackageDirName(entry.name);
          // Filtering auto-expands the ancestor chain of every
          // match (path context); a filter-local collapse wins.
          const isExpanded = treeFilter
            ? !filterCollapsed.has(entry.path)
              && hasVisibleTreeChild(
                dirs, treeFilter.visible, entry.path, { showDotFiles },
              )
            : expanded.has(entry.path);
          const isActive = activeId === entry.path;
          const dot = isDotEntryName(entry.name);
          return (
            <li key={entry.path} role="treeitem"
              aria-expanded={isDir && !isPackage ? isExpanded : undefined}
              aria-selected={isActive}>
              <button type="button"
                data-file-entry={entry.path}
                data-entry-kind={entry.kind}
                disabled={entry.kind === 'other'}
                title={isPackage
                  ? `${entry.path} · ${t('chat.files.package_dir')}`
                  : entry.kind === 'symlink'
                    ? `${entry.path} · ${t('chat.files.symlink')}`
                    : entry.path}
                onClick={() => {
                  if (isPackage) {
                    setNotice(`${entry.name} · ${t('chat.files.package_dir')}`);
                  } else if (isDir) {
                    toggleDir(entry.path);
                  } else {
                    void openFile(entry.path);
                  }
                }}
                style={{ paddingLeft: depth * 14 + 4 }}
                className={cn(
                  'flex w-full items-center gap-1 rounded-md py-1 pr-2 text-left text-[13px] leading-5',
                  'hover:bg-muted/70 disabled:opacity-50',
                  isActive && 'bg-muted font-medium text-foreground',
                  !isActive && 'text-foreground/85',
                  dot && 'opacity-70',
                )}>
                {isDir && !isPackage ? (
                  isExpanded
                    ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <span className="size-3.5 shrink-0" aria-hidden />
                )}
                <FileKindIcon
                  kind={entryIconKind(entry, isExpanded)}
                  className={isDir && !isPackage
                    ? 'text-muted-foreground' : 'text-muted-foreground/80'} />
                <span className="min-w-0 truncate">{entry.name}</span>
              </button>
              {isDir && !isPackage && isExpanded
                && renderEntries(entry.path, depth + 1)}
            </li>
          );
        })}
        {truncatedDirs[path] && (
          <li className="px-2 py-1 text-[11px] text-muted-foreground"
            style={{ paddingLeft: depth * 14 + 8 }}>
            {t('chat.files.truncated_listing', { count: allEntries.length })}
          </li>
        )}
      </ul>
    );
  };

  const rootEntries = dirs['']
    ? visibleEntries(dirs[''], { showDotFiles }) : null;

  const tree = showTree && (
    <div data-file-tree-column data-tree-position={treePosition}
      className={cn(
        'flex w-52 max-w-[55%] shrink-0 flex-col',
        treePosition === 'left'
          ? 'order-1 border-r border-border/60 pr-2'
          : 'order-2 border-l border-border/60 pl-2',
      )}>
      {loader && (
        <div data-file-tree-search
          className="mb-1.5 flex shrink-0 items-center gap-1 rounded-lg border border-border px-1.5 py-1">
          <Search className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden />
          <input ref={treeFilterInputRef} value={treeFilterQuery}
            autoComplete="off" spellCheck={false}
            onChange={(event) => setTreeFilterQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && treeFilterQuery) {
                event.preventDefault();
                clearTreeFilter();
              } else if (event.key === 'Enter') {
                const target = firstTreeFilterMatch(
                  dirs, treeFilterQuery, { showDotFiles },
                );
                if (target) void openFile(target, true);
              }
            }}
            placeholder={t('chat.files.tree_filter_placeholder')}
            aria-label={t('chat.files.tree_filter_label')}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground" />
          {filterLoading && (
            <LoaderCircle
              className="size-3.5 shrink-0 animate-spin text-muted-foreground"
              aria-label={t('chat.files.tree_filter_searching')} />
          )}
          {treeFilterQuery && (
            <button type="button"
              aria-label={t('chat.files.tree_filter_clear')}
              title={t('chat.files.tree_filter_clear')}
              onClick={() => {
                clearTreeFilter();
                treeFilterInputRef.current?.focus();
              }}
              className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground">
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}
      <div ref={treeRef} data-file-tree
        className="min-h-0 flex-1 overflow-auto">
        {!loader ? (
          <div data-files-empty
            className="flex flex-col items-start gap-1 px-2 py-3 text-xs text-muted-foreground">
            <FolderOpen className="size-4" aria-hidden />
            <p>{emptyReasonText(emptyReason
              ?? (surface === 'cloud' ? 'unbound-cloud' : 'unbound-local'))}</p>
          </div>
        ) : rootError ? (
          <div data-files-empty role="alert"
            className="flex flex-col items-start gap-1.5 px-2 py-3 text-xs">
            <p className="text-foreground">{emptyReasonText(rootError.reason)}</p>
            <p className="break-all text-muted-foreground">{rootError.message}</p>
            <button type="button" onClick={() => void loadDir('')}
              className="rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-muted">
              {t('chat.files.retry')}
            </button>
          </div>
        ) : !rootLoaded || !rootEntries ? (
          <div className="flex items-center gap-1.5 px-2 py-3 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            {t('chat.files.loading')}
          </div>
        ) : rootEntries.length === 0 ? (
          <div data-files-empty
            className="flex flex-col items-start gap-1 px-2 py-3 text-xs text-muted-foreground">
            <FolderOpen className="size-4" aria-hidden />
            <p>{dirs[''].length > 0
              ? t('chat.files.empty_filtered')
              : t('chat.files.empty_directory_root')}</p>
          </div>
        ) : treeFilter && treeFilter.matchCount === 0 ? (
          filterLoading ? (
            <div className="flex items-center gap-1.5 px-2 py-3 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              {t('chat.files.tree_filter_searching')}
            </div>
          ) : (
            <div data-file-tree-filter-empty
              className="flex flex-col items-start gap-1.5 px-2 py-3 text-xs text-muted-foreground">
              <p>{t('chat.files.tree_filter_none', {
                query: treeFilterQuery.trim(),
              })}</p>
              {filterIncomplete && (
                <p>{t('chat.files.tree_filter_incomplete')}</p>
              )}
              <button type="button" onClick={clearTreeFilter}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-muted">
                {t('chat.files.tree_filter_clear')}
              </button>
            </div>
          )
        ) : (
          <>
            {treeFilter && filterIncomplete && !filterLoading && (
              <p data-file-tree-filter-incomplete
                className="px-2 py-1 text-[11px] text-muted-foreground">
                {t('chat.files.tree_filter_incomplete')}
              </p>
            )}
            {renderEntries('', 0)}
          </>
        )}
      </div>
    </div>
  );

  const setTabPatch = (path: string, patch: Partial<OpenFileTab>) => {
    setTabs((prev) => prev.map((tab) => tab.file.path === path
      ? { ...tab, ...patch } : tab));
  };

  const renderTabPanel = (tab: OpenFileTab) => {
    const { file } = tab;
    const previewKind = filePreviewKind(file.path, file.binary);
    const dirty = isDirty(tab);
    const isSvg = /\.svg$/i.test(file.path);
    const prettyJson = (() => {
      if (!/\.jsonc?$/i.test(file.path)) return null;
      try {
        return JSON.stringify(JSON.parse(tab.draft), null, tabSize);
      } catch {
        return null;
      }
    })();
    const previewContent = prettyJson ?? tab.draft;

    return (
      <div key={file.path} role="tabpanel"
        data-file-panel={file.path}
        hidden={activeId !== file.path}
        className={cn('min-h-0 flex-1 flex-col',
          activeId === file.path ? 'flex' : 'hidden')}>
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 pb-1.5 text-xs">
          <span className="flex min-w-0 items-center gap-1 font-mono font-medium"
            title={file.path}>
            <FileKindIcon kind={fileIconKind(baseName(file.path))} />
            <span className="truncate">{file.path}</span>
          </span>
          {!loader?.write && (
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {t('chat.local.panes.file_readonly')}
            </span>
          )}
          {dirty && (
            <span className="text-[11px] text-status-warning">
              {t('chat.files.dirty')}
            </span>
          )}
          {file.truncated && (
            <span className="text-[11px] text-status-warning">
              {t('chat.local.panes.file_truncated')}
            </span>
          )}
          {tab.saved && !dirty && (
            <span className="text-[11px] text-muted-foreground">
              {t('chat.local.panes.file_saved')}
            </span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {dirty && loader?.write
              && !(autoSave && autoSaveAvailable) && (
              <button type="button"
                onClick={() => (permissionMode === 'manual'
                  ? setConfirmingSavePath(file.path)
                  : void saveTab(file.path, false))}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-muted">
                {t('chat.local.panes.file_save')}
              </button>
            )}
            {!loader?.write && onAskModify && !file.binary && (
              <button type="button" onClick={() => onAskModify(file.path)}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-muted">
                {t('chat.cloud.ask_modify')}
              </button>
            )}
            {previewKind !== 'binary' && (
              <span className="flex overflow-hidden rounded-full border border-border"
                role="group" aria-label={t('chat.files.tabs_label')}>
                {(['preview', 'source'] as const).map((mode) => (
                  <button key={mode} type="button"
                    aria-pressed={tab.mode === mode}
                    data-file-mode={mode}
                    onClick={() => setTabPatch(file.path, { mode })}
                    className={cn('px-2 py-0.5 text-[11px]',
                      tab.mode === mode
                        ? 'bg-muted font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-muted/60')}>
                    {t(`chat.files.mode_${mode}`)}
                  </button>
                ))}
              </span>
            )}
          </span>
        </div>

        {confirmingSavePath === file.path && (
          <div className="mb-1.5 flex shrink-0 flex-wrap items-center gap-1.5 text-xs">
            <span>{t('chat.local.panes.file_save_confirm', { path: file.path })}</span>
            <button type="button"
              onClick={() => void saveTab(file.path, true)}
              className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
              {t('chat.local.panes.confirm')}
            </button>
            <button type="button" onClick={() => setConfirmingSavePath(null)}
              className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
              {t('chat.local.panes.cancel')}
            </button>
          </div>
        )}
        {confirmClosePath === file.path && (
          <div role="alert"
            className="mb-1.5 flex shrink-0 flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/50 px-2 py-1.5 text-xs">
            <span>{t('chat.files.close_dirty_confirm', { name: baseName(file.path) })}</span>
            <button type="button"
              onClick={() => void saveTab(file.path, true).then((ok) => {
                if (ok) closeTabNow(file.path);
              })}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-muted">
              {t('chat.files.close_save')}
            </button>
            <button type="button" onClick={() => closeTabNow(file.path)}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-muted">
              {t('chat.files.close_discard')}
            </button>
            <button type="button" onClick={() => setConfirmClosePath(null)}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-muted">
              {t('chat.local.panes.cancel')}
            </button>
          </div>
        )}

        <div
          ref={(el) => {
            if (el) panelRefs.current.set(file.path, el);
          }}
          onScroll={(event) => {
            scrollMemoryRef.current.set(
              file.path, event.currentTarget.scrollTop,
            );
          }}
          className="min-h-0 flex-1 overflow-auto">
          {previewKind === 'binary' ? (
            <p className="py-2 text-xs text-muted-foreground">
              {t('chat.files.binary_no_preview', { size: file.sizeBytes })}
            </p>
          ) : previewKind === 'image' && tab.mode === 'preview' ? (
            file.dataUrl || isSvg ? (
              <div data-file-image-preview
                className="flex min-h-full items-start justify-center p-3">
                <img src={isSvg && tab.draft
                  ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(tab.draft)}`
                  : file.dataUrl}
                  alt={t('chat.files.image_preview_alt', { name: baseName(file.path) })}
                  className="max-h-full max-w-full rounded-lg border border-border object-contain" />
              </div>
            ) : (
              <p className="py-2 text-xs text-muted-foreground">
                {t('chat.files.image_no_preview')}
                {' · '}
                {t('chat.files.file_size', { size: file.sizeBytes })}
              </p>
            )
          ) : tab.mode === 'preview' ? (
            previewKind === 'markdown' ? (
              <div data-file-markdown-preview
                className="prose prose-sm max-w-none px-1 py-1 text-sm">
                <ChatMarkdown text={tab.draft} readOnly />
              </div>
            ) : (
              <div data-file-preview className="rounded-lg bg-muted/50">
                <CodePreview content={previewContent} path={file.path}
                  wrap={wrap} tabSize={tabSize} t={t} />
              </div>
            )
          ) : previewKind === 'image' && !isSvg ? (
            <div className="space-y-1 py-2 text-xs text-muted-foreground">
              <p>{t('chat.files.source_unavailable_image')}</p>
              <p className="font-mono">
                {file.path} · {file.mediaType ?? ''}
                {' · '}{t('chat.files.file_size', { size: file.sizeBytes })}
              </p>
            </div>
          ) : loader?.write && !file.truncated ? (
            <textarea value={tab.draft}
              onChange={(event) => setTabPatch(file.path, {
                draft: event.target.value, saved: false,
              })}
              onKeyDown={(event) => {
                if (event.key !== 'Tab') return;
                event.preventDefault();
                const target = event.currentTarget;
                const { selectionStart, selectionEnd } = target;
                const next = tab.draft.slice(0, selectionStart)
                  + ' '.repeat(tabSize)
                  + tab.draft.slice(selectionEnd);
                setTabPatch(file.path, { draft: next, saved: false });
                requestAnimationFrame(() => {
                  target.selectionStart = selectionStart + tabSize;
                  target.selectionEnd = selectionStart + tabSize;
                });
              }}
              aria-label={file.path} spellCheck={false}
              style={{ tabSize }}
              className={cn(
                'h-full min-h-40 w-full resize-none rounded-lg border border-border bg-background p-2 font-mono text-xs leading-5 outline-none focus:ring-1 focus:ring-ring',
                wrap ? 'whitespace-pre-wrap' : 'whitespace-pre',
              )} />
          ) : (
            <div data-file-source className="rounded-lg bg-muted/50">
              <CodePreview content={tab.draft} path={file.path}
                wrap={wrap} tabSize={tabSize} t={t} />
            </div>
          )}
        </div>
      </div>
    );
  };

  const tabPaths = tabs.map((tab) => tab.file.path);
  const hasAnyTab = tabs.length > 0 || showAttachment;

  return (
    <div data-file-pane className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[46px] shrink-0 items-center gap-1 border-b border-border/60 px-3 py-2">
        <div role="tablist" aria-label={t('chat.files.tabs_label')}
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.file.path === activeId;
            const dirty = isDirty(tab);
            const title = tabTitle(tab.file.path, tabPaths);
            return (
              <div key={tab.file.path}
                className={cn(
                  'group flex shrink-0 items-center gap-1 rounded-full py-1 pl-2 pr-1 text-xs',
                  isActive
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-muted/60',
                )}>
                <FileKindIcon kind={fileIconKind(title.name)} />
                <button type="button" role="tab" aria-selected={isActive}
                  data-file-tab={tab.file.path} title={tab.file.path}
                  onClick={() => setActiveId(tab.file.path)}
                  onMouseDown={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                      requestCloseTab(tab.file.path);
                    }
                  }}
                  className="max-w-36 truncate text-left">
                  {title.name}
                  {title.parent && (
                    <span className="text-muted-foreground"> · {title.parent}</span>
                  )}
                </button>
                {dirty && (
                  <span role="img" aria-label={t('chat.files.dirty')}
                    title={t('chat.files.dirty')}
                    className="size-1.5 shrink-0 rounded-full bg-status-warning" />
                )}
                <button type="button"
                  aria-label={t('chat.files.close_tab', { name: title.name })}
                  onClick={() => requestCloseTab(tab.file.path)}
                  className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground">
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
          {showAttachment && attachment && (
            <div className={cn(
              'group flex shrink-0 items-center gap-1 rounded-full py-1 pl-2 pr-1 text-xs',
              activeId === ATTACHMENT_TAB_ID
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:bg-muted/60',
            )}>
              <FileKindIcon kind={attachment.contentType?.startsWith('image/')
                ? 'image'
                : fileIconKind(attachment.name ?? '')} />
              <button type="button" role="tab"
                aria-selected={activeId === ATTACHMENT_TAB_ID}
                data-file-tab="attachment"
                title={attachment.name ?? t('chat.files.attachment_tab')}
                onClick={() => setActiveId(ATTACHMENT_TAB_ID)}
                className="max-w-36 truncate text-left">
                {attachment.name || t('chat.files.attachment_tab')}
              </button>
              <button type="button"
                aria-label={t('chat.files.close_tab', {
                  name: attachment.name || t('chat.files.attachment_tab'),
                })}
                onClick={closeAttachmentTab}
                className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground">
                <X className="size-3" />
              </button>
            </div>
          )}
          {!hasAnyTab && (
            <span className="text-xs text-muted-foreground">
              {t('chat.files.no_open_file')}
            </span>
          )}
        </div>
        <PaneMenu label={t('chat.files.menu')} items={menuItems}
          dataAttr="data-files-menu" />
      </div>

      {surface === 'cloud' && loader && !loader.write && (
        <p className="shrink-0 px-3 pt-1.5 text-[11px] text-muted-foreground">
          {t('chat.files.readonly_cloud')}
        </p>
      )}
      {notice && (
        <div className="mx-3 mt-1.5 flex shrink-0 items-center gap-2 rounded-lg bg-muted/60 px-2 py-1 text-[11px] text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">{notice}</span>
          <button type="button" aria-label={t('chat.changes.close')}
            onClick={() => setNotice(null)}
            className="rounded p-0.5 hover:bg-muted">
            <X className="size-3" />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-row gap-2 px-3 pb-3 pt-2">
        {tree}
        <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col',
          treePosition === 'left' ? 'order-2' : 'order-1')}>
          {tabs.map(renderTabPanel)}
          {showAttachment && attachment && (
            <div role="tabpanel" data-attachment-preview
              hidden={activeId !== ATTACHMENT_TAB_ID}
              className={cn('min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border/60',
                activeId === ATTACHMENT_TAB_ID ? 'flex' : 'hidden')}>
              <SkillPreviewPanel attachment={attachment} embedded
                onClose={closeAttachmentTab} onSaveSkill={onSaveSkill} t={t} />
            </div>
          )}
          {!activeTab && activeId !== ATTACHMENT_TAB_ID && (
            <div data-files-no-open
              className="flex min-h-0 flex-1 flex-col items-start justify-center gap-1 px-2 text-xs text-muted-foreground">
              <p className="text-sm text-foreground">
                {t('chat.files.no_open_file')}
              </p>
              <p>{!loader
                ? emptyReasonText(emptyReason
                    ?? (surface === 'cloud' ? 'unbound-cloud' : 'unbound-local'))
                : rootError
                  ? emptyReasonText(rootError.reason)
                  : rootEntries && rootEntries.length === 0 && rootLoaded
                    ? t('chat.files.empty_directory_root')
                    : t('chat.files.no_open_hint')}</p>
            </div>
          )}
        </div>
      </div>
      {error && (
        <div role="alert"
          className="shrink-0 px-3 pb-2 text-xs text-status-warning">
          {error}
        </div>
      )}
    </div>
  );
}

// Referenced for icon-map completeness checks in tests.
export const FILE_ICON_KINDS = Object.keys(ICONS) as FileIconKind[];
