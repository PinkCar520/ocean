'use client';

import React, {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import {
  ChevronDown, ChevronRight, Database, File,
  FileArchive, FileAudio, FileCode2, FileCog, FileImage,
  FileLock2, FileSpreadsheet, FileSymlink, FileTerminal, FileText,
  FileVideo, Folder, FolderGit2, FolderOpen, FolderTree, GitCompareArrows,
  Code, Eye, KeyRound, LoaderCircle,
  Package, Palette, Plus, Presentation, RotateCw, Search, X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  baseName, numberDiffLines, type ChangesFileEntry,
} from '../../lib/changes-pane';
import {
  ancestorDirs, breadcrumbSegments, classifyFilesError,
  compactDiffLines, DEFAULT_FILE_TREE_POSITION, draftDiffLines,
  entryIconKind, FILE_TREE_POSITIONS, fileIconColor, fileIconKind,
  fileLanguage, filePreviewKind, filterTreePaths, firstTreeFilterMatch,
  hasVisibleTreeChild, joinWorkspacePath, lineReference,
  isDotEntryName, isPackageDirName, normalizeLineRange,
  neighborAfterClose, tabTitle, visibleEntries,
  type DraftDiffLine, type FileIconKind, type FilesEmptyReason,
  type FileTreePosition,
} from '../../lib/files-pane';
import type {
  LocalWorkspaceDirListing, LocalWorkspaceEntry, LocalWorkspaceFileContent,
  LocalExternalEditor, LocalExternalEditorId,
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
  /** Create/rename/delete inside the bound workspace. Absent = the
   *  surface is read-only or the host has no management channel;
   *  the menu stays visible, disabled with that reason. */
  manage?: (request: {
    action: 'create-file' | 'create-folder' | 'rename' | 'delete';
    path: string; nextPath?: string; confirmed?: boolean;
  }) => Promise<{ action: string; path: string; nextPath?: string }>;
}

export interface FilePaneProps {
  loader?: FilePaneLoader;
  /** Workspace identity; changing it resets tree/tabs so files from
   *  the previous workspace never leak into the new one. */
  loaderKey?: string;
  /** Conversation scope for open-file/draft persistence on this
   *  device: switching sessions or reloading restores this
   *  conversation's file tabs and unsaved drafts. */
  draftScope?: string;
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
  /**
   * One tab layer (DESIGN.md §5.2): the host renders open files as
   * workspace tabs and this pane drops its inner tab strip. The pane
   * reports its tabs up and takes activate/close/reorder commands
   * back; drafts, dirty-close confirmation and scroll stay here.
   */
  embeddedTabs?: boolean;
  onTabsChange?: (tabs: FileTabSummary[], activeId: string | null) => void;
  tabCommand?: {
    type: 'activate' | 'close' | 'reorder';
    path: string;
    targetPath?: string;
    nonce: number;
  } | null;
  /** Session changes per file (same aggregation as the Changes tab);
   *  backs the per-file "show changes" toggle. Local and cloud share
   *  the source, so the toggle behaves identically on both. */
  fileChanges?: ChangesFileEntry[];
  /** Local workspace absolute path: copy-path gives the absolute
   *  path locally; cloud has none and copies the relative path. */
  workspacePath?: string;
  /** External open / reveal in the OS file manager. Absent = the
   *  surface has no local capability (cloud, Web): the menu items
   *  stay visible, disabled with the reason stated. */
  onOpenExternal?: (path: string) => Promise<void>;
  externalEditors?: LocalExternalEditor[];
  onOpenEditor?: (path: string, editor: LocalExternalEditorId) => Promise<void>;
  onRevealInFolder?: (path: string) => Promise<void>;
  /** Line-range reference into the conversation composer. The text
   *  lands in the input and is sent with the message. */
  onReferenceLines?: (reference: string) => void;
  t: Translate;
}

/** Open-file summary the host renders as a workspace tab. */
export interface FileTabSummary {
  id: string;
  label: string;
  parent: string | null;
  title: string;
  dirty: boolean;
  iconName: string;
}

interface OpenFileTab {
  file: LocalWorkspaceFileContent;
  draft: string;
  saved: boolean;
  mode: 'preview' | 'source';
  showChanges: boolean;
}

interface FilePaneSnapshot {
  version: 1;
  tabs: Array<{
    path: string;
    /** Present only for unsaved drafts; clean tabs re-read disk. */
    draft?: string;
    mode: 'preview' | 'source';
    showChanges: boolean;
  }>;
  activeId: string | null;
  expanded: string[];
  selectedDir: string | null;
  lineSelections: Record<string, LineSelection>;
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

const ICONS: Record<FileIconKind, React.ComponentType<{
  className?: string;
  style?: React.CSSProperties;
  'aria-hidden'?: boolean;
}>> = {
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

export function FileKindIcon({ kind, name, className }: {
  kind: FileIconKind; name?: string; className?: string;
}) {
  const Icon = ICONS[kind] ?? File;
  return (
    <Icon aria-hidden
      style={{ color: fileIconColor(name ?? '', kind) }}
      className={cn('size-3.5 shrink-0', className)} />
  );
}

/** Line-number selection shared by the read-only preview and the
 *  editable source gutter: click picks one line, Shift+click extends
 *  from the anchor, dragging across numbers sweeps a range. */
export interface LineSelection {
  anchor: number;
  focus: number;
}

function LineNumberButton({ line, selected, onPick, onDragTo, label }: {
  line: number;
  selected: boolean;
  onPick: (line: number, extend: boolean) => void;
  onDragTo: (line: number) => void;
  label: string;
}) {
  return (
    <button type="button" data-line-number={line}
      aria-label={label} aria-pressed={selected}
      onMouseDown={(event) => {
        event.preventDefault();
        onPick(line, event.shiftKey);
      }}
      onMouseEnter={(event) => {
        if (event.buttons === 1) onDragTo(line);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onPick(line, event.shiftKey);
        }
      }}
      className={cn(
        'w-10 shrink-0 cursor-pointer select-none pr-3 text-right tabular-nums',
        selected
          ? 'bg-primary/20 font-semibold text-foreground'
          : 'text-muted-foreground/60 hover:text-foreground',
      )}>
      {line}
    </button>
  );
}

/** Read-only code/text preview with line numbers and syntax highlight. */
function CodePreview({
  content, path, wrap, tabSize, selection, onPickLine, onDragLine, t,
}: {
  content: string;
  path: string;
  wrap: boolean;
  tabSize: number;
  selection?: LineSelection | null;
  onPickLine?: (line: number, extend: boolean) => void;
  onDragLine?: (line: number) => void;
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
        const lineNo = index + 1;
        const range = selection
          ? normalizeLineRange(selection.anchor, selection.focus) : null;
        const selected = Boolean(range
          && lineNo >= range.start && lineNo <= range.end);
        return (
          <div key={index}
            data-code-line={lineNo}
            className={cn('flex', selected && 'bg-primary/10')}>
            {onPickLine && onDragLine ? (
              <LineNumberButton line={lineNo} selected={selected}
                onPick={onPickLine} onDragTo={onDragLine}
                label={t('chat.files.line_select', { line: lineNo })} />
            ) : (
              <span aria-hidden
                className="w-10 shrink-0 select-none pr-3 text-right text-muted-foreground/60 tabular-nums">
                {lineNo}
              </span>
            )}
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
 * "Show changes" face of one file (DESIGN.md §5.2 Files): unsaved
 * draft diff first, then this session's recorded change for the file
 * (same aggregation as the Changes tab, local and cloud alike), else
 * an explicit no-changes state naming the scope. Never a blank pane
 * pretending to be a diff.
 */
function FileChangesView({
  tab, dirty, sessionChange, wrap, onBack, t,
}: {
  tab: OpenFileTab;
  dirty: boolean;
  sessionChange: ChangesFileEntry | null;
  wrap: boolean;
  onBack: () => void;
  t: Translate;
}) {
  const renderLines = (lines: DraftDiffLine[]) => (
    <div data-file-changes-diff
      className="rounded-lg bg-muted/50 py-1 font-mono text-xs leading-5">
      {lines.map((line, index) => (
        <div key={index} className={cn('flex',
          line.type === 'addition' && 'bg-status-success/10',
          line.type === 'deletion' && 'bg-status-danger/10')}>
          <span aria-hidden
            className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground/60 tabular-nums">
            {line.oldLineNumber ?? ''}
          </span>
          <span aria-hidden
            className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground/60 tabular-nums">
            {line.newLineNumber ?? ''}
          </span>
          <span aria-hidden className={cn('w-4 shrink-0 select-none',
            line.type === 'addition' && 'text-status-success',
            line.type === 'deletion' && 'text-status-danger')}>
            {line.type === 'addition' ? '+'
              : line.type === 'deletion' ? '−' : ' '}
          </span>
          <span className={cn('min-w-0 flex-1',
            wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre')}>
            {line.content || ' '}
          </span>
        </div>
      ))}
    </div>
  );

  if (tab.file.binary) {
    return (
      <div data-file-changes className="space-y-2 py-2 text-xs">
        <p className="text-muted-foreground">
          {sessionChange
            ? t('chat.files.changes_binary')
            : t('chat.files.changes_none')}
        </p>
        <button type="button" onClick={onBack}
          className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
          {t('chat.files.changes_back')}
        </button>
      </div>
    );
  }
  if (dirty) {
    const diff = draftDiffLines(tab.file.content, tab.draft);
    return (
      <div data-file-changes className="space-y-1.5">
        <p className="text-[11px] text-status-warning">
          {t('chat.files.changes_unsaved')}
        </p>
        {diff.truncated ? (
          <p className="text-xs text-muted-foreground">
            {t('chat.files.changes_too_large')}
          </p>
        ) : renderLines(compactDiffLines(diff.lines))}
      </div>
    );
  }
  if (sessionChange) {
    const lines: DraftDiffLine[] = numberDiffLines(sessionChange.file)
      .map(({ line, oldLine, newLine }) => ({
        type: line.type,
        content: line.content,
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      }));
    return (
      <div data-file-changes className="space-y-1.5">
        <p className="text-[11px] text-muted-foreground">
          {t('chat.files.changes_session', {
            additions: sessionChange.additions,
            deletions: sessionChange.deletions,
            occurrences: sessionChange.occurrences,
          })}
          {sessionChange.truncated
            && ` ${t('chat.files.changes_truncated')}`}
        </p>
        {sessionChange.binary ? (
          <p className="text-xs text-muted-foreground">
            {t('chat.files.changes_binary')}
          </p>
        ) : renderLines(lines)}
      </div>
    );
  }
  return (
    <div data-file-changes data-file-changes-none
      className="flex flex-col items-start gap-1.5 py-3 text-xs">
      <p className="text-sm text-foreground">
        {t('chat.files.changes_none_title')}
      </p>
      <p className="text-muted-foreground">
        {t('chat.files.changes_none')}
      </p>
      <button type="button" onClick={onBack}
        className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
        {t('chat.files.changes_back')}
      </button>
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
  loader, loaderKey, draftScope, surface = 'local', emptyReason, permissionMode = 'auto',
  onAskModify, openRequest, attachment, onCloseAttachment, onSaveSkill,
  embeddedTabs = false, onTabsChange, tabCommand, fileChanges,
  workspacePath, onOpenExternal, externalEditors = [], onOpenEditor, onRevealInFolder, onReferenceLines, t,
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
  // Code does not wrap by default; the … menu toggle opts in.
  const [wrap, setWrap] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshAnimation, setRefreshAnimation] = useState(0);
  // Directory picked from the breadcrumb: highlighted in the tree
  // until another row is chosen. Not a filter; the tree stays whole.
  const [selectedDir, setSelectedDir] = useState<string | null>(null);
  const [manageRequest, setManageRequest] = useState<{
    action: 'create-file' | 'create-folder' | 'rename' | 'delete';
    /** Create: parent directory. Rename/delete: the target path. */
    path: string;
  } | null>(null);
  const [manageName, setManageName] = useState('');
  const [manageBusy, setManageBusy] = useState(false);
  /** Open files whose disk copy moved under an unsaved draft. */
  const [externalConflicts, setExternalConflicts] = useState<
    ReadonlySet<string>>(new Set());
  // Per-file line selection for referencing into the composer.
  const [lineSelections, setLineSelections] = useState<
    Record<string, LineSelection>>({});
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
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const externalCheckRef = useRef(false);
  const draftStorageKey = draftScope
    ? `ocean.file-drafts:${draftScope}:${surface}:${loaderKey ?? workspacePath ?? ''}`
    : null;
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  const panelRefs = useRef(new Map<string, HTMLDivElement>());
  const gutterRefs = useRef(new Map<string, HTMLDivElement>());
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
    setSelectedDir(null);
    setManageRequest(null);
    setExternalConflicts(new Set());
    setLineSelections({});
    previousFileIdRef.current = null;
    scrollMemoryRef.current.clear();
    panelRefs.current.clear();
    setActiveId((current) => (current === ATTACHMENT_TAB_ID
      ? current : null));
  }, [loaderKey]);

  // Restore this conversation's file tabs/drafts (stored only on
  // this device). Current tabs win over the snapshot so an external
  // open request racing the restore is never overwritten.
  useEffect(() => {
    if (!loader || !draftStorageKey
        || loadedDraftKey === draftStorageKey) return;
    let live = true;
    void (async () => {
      let snapshot: FilePaneSnapshot | null = null;
      try {
        const raw = window.localStorage.getItem(draftStorageKey);
        const parsed = raw ? JSON.parse(raw) as FilePaneSnapshot : null;
        if (parsed?.version === 1 && Array.isArray(parsed.tabs)) {
          snapshot = parsed;
        }
      } catch { /* corrupt storage restores nothing */ }
      if (!snapshot) {
        if (live) setLoadedDraftKey(draftStorageKey);
        return;
      }
      const restored: OpenFileTab[] = [];
      const conflicts = new Set<string>();
      for (const entry of snapshot.tabs) {
        if (!entry || typeof entry.path !== 'string' || !entry.path) continue;
        try {
          const file = await loader.read(entry.path);
          restored.push({
            file,
            draft: typeof entry.draft === 'string'
              ? entry.draft : file.content,
            saved: false,
            mode: entry.mode === 'preview' ? 'preview' : 'source',
            showChanges: Boolean(entry.showChanges),
          });
        } catch {
          if (typeof entry.draft === 'string') {
            // Disk copy is gone but the draft is not: keep it as a
            // conflicted tab instead of silently dropping it.
            restored.push({
              file: {
                path: entry.path, content: '', binary: false,
                sizeBytes: 0, mtimeMs: 0, truncated: false,
              },
              draft: entry.draft, saved: false,
              mode: 'source', showChanges: false,
            });
            conflicts.add(entry.path);
          }
        }
      }
      if (!live) return;
      setTabs((prev) => {
        const current = new Set(prev.map((tab) => tab.file.path));
        return [...prev, ...restored.filter(
          (tab) => !current.has(tab.file.path))];
      });
      setActiveId((current) => {
        if (current && current !== ATTACHMENT_TAB_ID) return current;
        if (snapshot.activeId
            && restored.some((tab) => tab.file.path === snapshot.activeId)) {
          return snapshot.activeId;
        }
        return current ?? restored[0]?.file.path ?? null;
      });
      if (Array.isArray(snapshot.expanded)) {
        setExpanded(new Set(['', ...snapshot.expanded.filter(
          (dir): dir is string => typeof dir === 'string')]));
        for (const dir of snapshot.expanded) {
          if (typeof dir === 'string' && dir && !dirsRef.current[dir]) {
            void loadDir(dir);
          }
        }
      }
      setSelectedDir(typeof snapshot.selectedDir === 'string'
        ? snapshot.selectedDir : null);
      if (snapshot.lineSelections
          && typeof snapshot.lineSelections === 'object') {
        setLineSelections(snapshot.lineSelections);
      }
      if (conflicts.size) {
        setExternalConflicts((prev) => new Set([...prev, ...conflicts]));
      }
      setLoadedDraftKey(draftStorageKey);
    })();
    return () => { live = false; };
    // loader identity changes with permission mode; the storage key
    // is the restore identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStorageKey, loadedDraftKey, Boolean(loader)]);
  useEffect(() => {
    if (!draftStorageKey || loadedDraftKey !== draftStorageKey) return;
    try {
      const snapshot: FilePaneSnapshot = {
        version: 1,
        tabs: tabs.map((tab) => ({
          path: tab.file.path,
          ...(isDirty(tab) ? { draft: tab.draft } : {}),
          mode: tab.mode,
          showChanges: tab.showChanges,
        })),
        activeId: activeId && activeId !== ATTACHMENT_TAB_ID
          ? activeId : null,
        expanded: [...expanded],
        selectedDir,
        lineSelections,
      };
      const empty = snapshot.tabs.length === 0
        && !snapshot.activeId && !snapshot.selectedDir
        && Object.keys(snapshot.lineSelections).length === 0
        && snapshot.expanded.every((dir) => dir === '');
      if (empty) {
        window.localStorage.removeItem(draftStorageKey);
        return;
      }
      const serialized = JSON.stringify(snapshot);
      try {
        window.localStorage.setItem(draftStorageKey, serialized);
      } catch {
        // Quota: keep only the unsaved drafts, drop clean tabs.
        const dirtyOnly: FilePaneSnapshot = {
          ...snapshot,
          tabs: snapshot.tabs.filter((tab) => tab.draft !== undefined),
        };
        window.localStorage.setItem(
          draftStorageKey, JSON.stringify(dirtyOnly));
      }
    } catch { /* storage unavailable: drafts stay in memory */ }
    // isDirty is a stable predicate over tab fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStorageKey, loadedDraftKey, tabs, activeId, expanded,
    selectedDir, lineSelections]);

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
            showChanges: false,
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

  // One tab layer: report open files (and the attachment tab) to the
  // host, which renders them as workspace tabs. Reporting is pure
  // state mirroring; activation/close come back as tabCommand.
  const tabPathsForSummary = tabs.map((tab) => tab.file.path);
  const tabSummaries: FileTabSummary[] = [
    ...tabs.map((tab) => {
      const title = tabTitle(tab.file.path, tabPathsForSummary);
      return {
        id: tab.file.path,
        label: title.name,
        parent: title.parent,
        title: tab.file.path,
        dirty: isDirty(tab),
        iconName: title.name,
      };
    }),
    ...(showAttachment && attachment ? [{
      id: ATTACHMENT_TAB_ID,
      label: attachment.name || t('chat.files.attachment_tab'),
      parent: null,
      title: attachment.name ?? t('chat.files.attachment_tab'),
      dirty: false,
      iconName: attachment.name ?? '',
    }] : []),
  ];
  const tabSummariesKey = JSON.stringify(tabSummaries);
  const onTabsChangeRef = useRef(onTabsChange);
  onTabsChangeRef.current = onTabsChange;
  useEffect(() => {
    onTabsChangeRef.current?.(
      JSON.parse(tabSummariesKey) as FileTabSummary[], activeId,
    );
  }, [tabSummariesKey, activeId]);

  const handledTabCommandRef = useRef<number | null>(null);
  useEffect(() => {
    if (!tabCommand
      || handledTabCommandRef.current === tabCommand.nonce) return;
    handledTabCommandRef.current = tabCommand.nonce;
    if (tabCommand.type === 'activate') {
      setActiveId(tabCommand.path);
      if (tabCommand.path !== ATTACHMENT_TAB_ID) {
        // Tab ↔ tree linkage: switching to a file tab reveals and
        // highlights its tree row.
        revealPathRef.current = tabCommand.path;
        setSelectedDir(null);
        void revealAncestors(tabCommand.path);
      }
    } else if (tabCommand.type === 'close') {
      if (tabCommand.path === ATTACHMENT_TAB_ID) closeAttachmentTab();
      else requestCloseTab(tabCommand.path);
    } else if (tabCommand.type === 'reorder' && tabCommand.targetPath) {
      setTabs((prev) => {
        const from = prev.findIndex(
          (tab) => tab.file.path === tabCommand.path);
        const to = prev.findIndex(
          (tab) => tab.file.path === tabCommand.targetPath);
        if (from < 0 || to < 0 || from === to) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        return next;
      });
    }
  }, [tabCommand, closeAttachmentTab, requestCloseTab, revealAncestors]);

  // Tree-top refresh: reload every loaded directory and re-read open
  // files that have no unsaved draft. Dirty drafts are never
  // clobbered; the notice says which file was kept.
  const refreshTree = useCallback(async () => {
    if (!loader || refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      const loaded = Object.keys(dirsRef.current);
      await Promise.all(loaded.map((dir) => loadDir(dir)));
      if (!loaded.includes('')) await loadDir('');
      for (const tab of tabs) {
        try {
          const file = await loader.read(tab.file.path);
          const changed = file.mtimeMs !== tab.file.mtimeMs
            || file.content !== tab.file.content
            || file.sizeBytes !== tab.file.sizeBytes;
          if (!changed) continue;
          if (isDirty(tab)) {
            // Draft kept; the conflict is stated in the panel and
            // saving still refuses on the mtime check.
            setExternalConflicts((prev) => new Set(prev).add(tab.file.path));
            continue;
          }
          setTabs((prev) => prev.map((item) => (
            item.file.path === tab.file.path && !isDirty(item)
              ? { ...item, file, draft: file.content, saved: false }
              : item)));
          setNotice(t('chat.files.external_changed', {
            path: tab.file.path,
          }));
        } catch {
          if (isDirty(tab)) {
            setExternalConflicts((prev) => new Set(prev).add(tab.file.path));
          }
          /* Keep the existing file when a reread fails. */
        }
      }
    } finally {
      setRefreshing(false);
    }
  }, [loader, refreshing, loadDir, tabs, isDirty, t]);

  // External changes: window focus and a periodic check reload the
  // loaded directories and re-read open files. A clean tab follows
  // the disk and says so; a dirty draft is kept and the conflict is
  // stated — never silently overwritten either way.
  const checkExternalChanges = useCallback(async () => {
    if (!loader || externalCheckRef.current) return;
    externalCheckRef.current = true;
    try {
      const loaded = Object.keys(dirsRef.current);
      await Promise.all(loaded.map(async (dir) => {
        try {
          const listing = await loader.list(dir);
          setDirs((prev) => ({ ...prev, [dir]: listing.entries }));
          setTruncatedDirs((prev) => ({
            ...prev, [dir]: listing.truncated,
          }));
        } catch { /* A failed check keeps the current tree. */ }
      }));
      for (const tab of tabsRef.current) {
        let file: LocalWorkspaceFileContent;
        try {
          file = await loader.read(tab.file.path);
        } catch {
          const current = tabsRef.current.find(
            (item) => item.file.path === tab.file.path);
          if (current && isDirty(current)) {
            setExternalConflicts((prev) =>
              new Set(prev).add(tab.file.path));
          }
          continue;
        }
        const current = tabsRef.current.find(
          (item) => item.file.path === tab.file.path);
        if (!current) continue;
        const changed = file.mtimeMs !== current.file.mtimeMs
          || file.content !== current.file.content
          || file.sizeBytes !== current.file.sizeBytes;
        if (!changed) {
          setExternalConflicts((prev) => {
            if (!prev.has(tab.file.path)) return prev;
            const next = new Set(prev);
            next.delete(tab.file.path);
            return next;
          });
          continue;
        }
        if (isDirty(current)) {
          setExternalConflicts((prev) => new Set(prev).add(tab.file.path));
          continue;
        }
        setTabs((prev) => prev.map((item) => (
          item.file.path === tab.file.path && !isDirty(item)
            ? { ...item, file, draft: file.content, saved: false }
            : item)));
        setNotice(t('chat.files.external_changed', {
          path: tab.file.path,
        }));
      }
    } finally {
      externalCheckRef.current = false;
    }
  }, [loader, isDirty, t]);
  useEffect(() => {
    if (!loader) return;
    const onFocus = () => { void checkExternalChanges(); };
    const timer = setInterval(() => {
      if (!document.hidden) void checkExternalChanges();
    }, 5000);
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [loader, checkExternalChanges]);

  const parentDirOf = (path: string) => (
    path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  const manageTarget = selectedDir
    ? selectedDir
    : activeId && activeId !== ATTACHMENT_TAB_ID ? activeId : null;
  const manageCreateDir = selectedDir !== null
    ? selectedDir
    : activeTab ? parentDirOf(activeTab.file.path) : '';
  const manageReason = !loader
    ? t('chat.files.manage_unavailable')
    : !loader.manage
      ? t(surface === 'cloud'
        ? 'chat.files.manage_readonly'
        : 'chat.files.manage_unavailable')
      : undefined;
  const startManage = (
    action: 'create-file' | 'create-folder' | 'rename' | 'delete',
  ) => {
    if (action === 'create-file' || action === 'create-folder') {
      setManageRequest({ action, path: manageCreateDir });
      setManageName('');
    } else if (manageTarget) {
      setManageRequest({ action, path: manageTarget });
      setManageName(baseName(manageTarget));
    }
    setError(null);
  };
  const manageMenuItems: PaneMenuItem[] = [
    {
      id: 'new-file', label: t('chat.files.new_file'),
      disabled: Boolean(manageReason), reason: manageReason,
      onSelect: () => startManage('create-file'),
    },
    {
      id: 'new-folder', label: t('chat.files.new_folder'),
      disabled: Boolean(manageReason), reason: manageReason,
      onSelect: () => startManage('create-folder'),
    },
    {
      id: 'rename', label: t('chat.files.rename'), separatorBefore: true,
      disabled: Boolean(manageReason) || !manageTarget,
      reason: manageReason,
      onSelect: () => startManage('rename'),
    },
    {
      id: 'delete', label: t('chat.files.delete'), danger: true,
      disabled: Boolean(manageReason) || !manageTarget,
      reason: manageReason,
      onSelect: () => startManage('delete'),
    },
  ];
  const remapPath = (path: string, from: string, to: string) => (
    path === from ? to
      : path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}`
        : path);
  const confirmManage = async () => {
    if (!manageRequest || !loader?.manage || manageBusy) return;
    const { action, path } = manageRequest;
    const name = manageName.trim();
    const needsName = action !== 'delete';
    if (needsName && (!name || name === '.' || name === '..'
        || name.includes('/') || name.includes('\\')
        || name.includes('\0'))) {
      setError(t('chat.files.manage_failed', {
        message: name || t('chat.files.manage_name_placeholder'),
      }));
      return;
    }
    const targetPath = action === 'create-file' || action === 'create-folder'
      ? (path ? `${path}/${name}` : name)
      : path;
    const nextPath = action === 'rename'
      ? (parentDirOf(path) ? `${parentDirOf(path)}/${name}` : name)
      : undefined;
    if (action === 'delete') {
      const dirtyAffected = tabs.some((tab) => isDirty(tab)
        && (tab.file.path === path
          || tab.file.path.startsWith(`${path}/`)));
      if (dirtyAffected) {
        setError(t('chat.files.manage_dirty_blocked', { path }));
        return;
      }
    }
    setManageBusy(true);
    setError(null);
    try {
      // The inline confirmation the user just gave is the manual
      // tier confirmation; the host re-checks protected paths.
      await loader.manage({
        action, path: targetPath, nextPath, confirmed: true,
      });
      setManageRequest(null);
      setNotice(t('chat.files.manage_done', {
        path: nextPath ?? targetPath,
      }));
      if (action === 'create-file') {
        await loadDir(path);
        setSelectedDir(null);
        await openFile(targetPath, true);
      } else if (action === 'create-folder') {
        await loadDir(path);
        setExpanded((prev) => new Set([...prev, '', path, targetPath]
          .filter((dir, index, all) => all.indexOf(dir) === index)));
        await loadDir(targetPath);
        setSelectedDir(targetPath);
      } else if (action === 'rename' && nextPath) {
        setTabs((prev) => prev.map((tab) => ({
          ...tab,
          file: { ...tab.file, path: remapPath(tab.file.path, path, nextPath) },
        })));
        setActiveId((current) => (current && current !== ATTACHMENT_TAB_ID
          ? remapPath(current, path, nextPath) : current));
        setSelectedDir((current) => (current
          ? remapPath(current, path, nextPath) : current));
        setExpanded((prev) => new Set([...prev].map(
          (dir) => remapPath(dir, path, nextPath))));
        setDirs((prev) => Object.fromEntries(Object.entries(prev)
          .map(([dir, entries]) => [remapPath(dir, path, nextPath), entries])));
        setLineSelections((prev) => Object.fromEntries(
          Object.entries(prev).map(([key, value]) => [
            remapPath(key, path, nextPath), value,
          ])));
        setExternalConflicts((prev) => new Set([...prev].map(
          (entry) => remapPath(entry, path, nextPath))));
        await loadDir(parentDirOf(path));
        if (parentDirOf(nextPath) !== parentDirOf(path)) {
          await loadDir(parentDirOf(nextPath));
        }
      } else if (action === 'delete') {
        const affected = tabs.filter((tab) => tab.file.path === path
          || tab.file.path.startsWith(`${path}/`));
        for (const tab of affected) closeTabNow(tab.file.path);
        setDirs((prev) => Object.fromEntries(Object.entries(prev)
          .filter(([dir]) => dir !== path
            && !dir.startsWith(`${path}/`))));
        setExpanded((prev) => new Set([...prev].filter(
          (dir) => dir !== path && !dir.startsWith(`${path}/`))));
        setSelectedDir(parentDirOf(path));
        await loadDir(parentDirOf(path));
      }
    } catch (err) {
      setError(t('chat.files.manage_failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setManageBusy(false);
    }
  };

  // Breadcrumb level click: reveal that directory in the tree
  // (expand its chain, highlight the row, scroll it into view).
  const pickBreadcrumbDir = useCallback((dirPath: string) => {
    setShowTree(true);
    setSelectedDir(dirPath);
    if (dirPath === '') {
      setExpanded((prev) => new Set([...prev, '']));
      treeRef.current?.scrollTo({ top: 0 });
      return;
    }
    revealPathRef.current = dirPath;
    setExpanded((prev) => new Set([
      ...prev, '', ...ancestorDirs(`${dirPath}/x`), dirPath,
    ]));
    if (!dirsRef.current[dirPath]) void loadDir(dirPath);
    void revealAncestors(`${dirPath}/x`);
  }, [loadDir, revealAncestors]);

  const pickLine = useCallback((
    path: string, line: number, extend: boolean,
  ) => {
    setLineSelections((prev) => {
      const current = prev[path];
      return {
        ...prev,
        [path]: extend && current
          ? { anchor: current.anchor, focus: line }
          : { anchor: line, focus: line },
      };
    });
  }, []);
  const dragLine = useCallback((path: string, line: number) => {
    setLineSelections((prev) => {
      const current = prev[path];
      if (!current || current.focus === line) return prev;
      return { ...prev, [path]: { anchor: current.anchor, focus: line } };
    });
  }, []);

  const copyPath = useCallback(async (path: string) => {
    const text = workspacePath
      ? joinWorkspacePath(workspacePath, path) : path;
    try {
      await navigator.clipboard.writeText(text);
      setNotice(t(workspacePath
        ? 'chat.files.path_copied'
        : 'chat.files.path_copied_relative', { path: text }));
    } catch {
      setError(t('chat.files.path_copy_failed', { path: text }));
    }
  }, [workspacePath, t]);

  // "Open" dropdown: external editor / file manager need local
  // capability; without it the items stay, disabled with the reason.
  // Copy path works on both surfaces (absolute local, relative cloud).
  const openMenuItems = (path: string): PaneMenuItem[] => {
    const unavailableReason = surface === 'cloud'
      ? t('chat.files.open_unavailable_cloud')
      : t('chat.files.open_unavailable_local');
    return [
      ...externalEditors.map((editor): PaneMenuItem => ({
        id: `editor-${editor.id}`,
        label: editor.name,
        disabled: !onOpenEditor,
        onSelect: () => {
          void onOpenEditor?.(path, editor.id).catch((err: unknown) => {
            setError(err instanceof Error ? err.message : String(err));
          });
        },
      })),
      {
        id: 'open-external',
        label: t('chat.files.open_default'),
        separatorBefore: externalEditors.length > 0,
        disabled: !onOpenExternal,
        reason: unavailableReason,
        onSelect: () => {
          void onOpenExternal?.(path).catch((err: unknown) => {
            setError(err instanceof Error ? err.message : String(err));
          });
        },
      },
      {
        id: 'reveal-in-folder',
        label: t('chat.files.reveal_in_folder'),
        disabled: !onRevealInFolder,
        reason: unavailableReason,
        onSelect: () => {
          void onRevealInFolder?.(path).catch((err: unknown) => {
            setError(err instanceof Error ? err.message : String(err));
          });
        },
      },
      {
        id: 'copy-path',
        label: t(workspacePath
          ? 'chat.files.copy_path'
          : 'chat.files.copy_relative_path'),
        separatorBefore: true,
        onSelect: () => void copyPath(path),
      },
    ];
  };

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
            className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[11px] text-foreground hover:bg-foreground/5">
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
                    setSelectedDir(entry.path);
                    toggleDir(entry.path);
                  } else {
                    setSelectedDir(null);
                    void openFile(entry.path);
                  }
                }}
                style={{ paddingLeft: depth * 14 + 4 }}
                className={cn(
                  'flex w-full items-center gap-1 rounded-md py-1 pr-2 text-left text-[13px] leading-5',
                  'hover:bg-foreground/5 disabled:opacity-50',
                  // Selected row (the open file's row, or the
                  // breadcrumb-picked directory) is unmistakable.
                  isActive
                    && 'bg-foreground/10 font-medium text-foreground',
                  !isActive && selectedDir === entry.path
                    && 'bg-foreground/10 font-medium text-foreground',
                  !isActive && selectedDir !== entry.path
                    && 'text-foreground/85',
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
                  name={entry.name} />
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
  const rootLabel = workspacePath
    ? baseName(workspacePath)
    : t(surface === 'cloud'
      ? 'chat.files.root_label_cloud' : 'chat.files.root_label_local');
  const rootExpanded = expanded.has('');
  // Root node: the whole workspace collapses/expands from its row,
  // like any directory. Filtering keeps its own expansion caliber.
  const rootRow = loader && rootLoaded && !rootError && !treeFilter ? (
    <button type="button" data-file-tree-root
      aria-expanded={rootExpanded}
      aria-selected={selectedDir === ''}
      title={workspacePath ?? rootLabel}
      onClick={() => {
        setSelectedDir('');
        setExpanded((prev) => {
          const next = new Set(prev);
          if (next.has('')) next.delete('');
          else next.add('');
          return next;
        });
      }}
      className={cn(
        'flex w-full items-center gap-1 rounded-md py-1 pl-1 pr-2 text-left text-[13px] font-medium leading-5 hover:bg-muted/70',
        selectedDir === '' && 'bg-muted text-foreground',
      )}>
      {rootExpanded
        ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
      <FileKindIcon kind={rootExpanded ? 'folder-open' : 'folder'}
        name={rootLabel} />
      <span className="min-w-0 truncate">{rootLabel}</span>
    </button>
  ) : null;

  const tree = showTree && (
    <div data-file-tree-column data-tree-position={treePosition}
      className={cn(
        'flex w-52 max-w-[55%] shrink-0 flex-col',
        treePosition === 'left'
          ? 'order-1 border-r border-border/60 pr-2'
          : 'order-2 border-l border-border/60 pl-2',
      )}>
      {loader && (
        <div className="mb-1.5 flex shrink-0 items-center gap-1">
        <div data-file-tree-search
          className="flex min-w-0 flex-1 items-center gap-1 rounded-lg border border-border px-1.5 py-1">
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
              className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <PaneMenu label={t('chat.files.manage')} items={manageMenuItems}
          dataAttr="data-files-manage-menu" compact
          trigger={<Plus className="size-3.5" aria-hidden />}
          triggerClassName="shrink-0 rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" />
        <button type="button" data-file-tree-refresh
          aria-label={t('chat.files.refresh')}
          disabled={refreshing}
          onClick={() => { setRefreshAnimation(value => value + 1); void refreshTree(); }}
          className="shrink-0 rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50">
          <RotateCw key={refreshAnimation} className={cn('size-3.5', refreshAnimation > 0 && 'animate-[spin_450ms_ease-in-out_1]')} />
        </button>
        </div>
      )}
      {manageRequest && (
        <div role="alert" data-files-manage-confirm
          className="mb-1.5 shrink-0 rounded-lg border border-border bg-muted/50 p-2 text-xs">
          <p>
            {manageRequest.action === 'delete'
              ? t('chat.files.manage_delete_confirm', {
                  path: manageRequest.path,
                })
              : manageRequest.action === 'rename'
                ? t('chat.files.manage_rename_confirm', {
                    path: manageRequest.path,
                    next: manageName.trim() || '…',
                  })
                : t('chat.files.manage_create_confirm', {
                    path: manageRequest.path
                      ? `${manageRequest.path}/${manageName.trim() || '…'}`
                      : manageName.trim() || '…',
                  })}
            {permissionMode === 'manual'
              ? ` ${t('chat.files.manage_manual_confirm')}` : ''}
          </p>
          {manageRequest.action !== 'delete' && (
            <input autoFocus value={manageName}
              data-files-manage-name
              onChange={(event) => setManageName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void confirmManage();
                if (event.key === 'Escape') setManageRequest(null);
              }}
              placeholder={t('chat.files.manage_name_placeholder')}
              aria-label={t('chat.files.manage_name_placeholder')}
              className="mt-1.5 w-full rounded-md border border-border bg-background px-2 py-1 text-xs outline-none" />
          )}
          <div className="mt-1.5 flex gap-1">
            <button type="button" disabled={manageBusy}
              data-files-manage-submit
              onClick={() => void confirmManage()}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-foreground/5 disabled:opacity-50">
              {t('chat.files.manage_confirm')}
            </button>
            <button type="button" onClick={() => setManageRequest(null)}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-foreground/5">
              {t('chat.files.manage_cancel')}
            </button>
          </div>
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
              className="rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-foreground/5">
              {t('chat.files.retry')}
            </button>
          </div>
        ) : !rootLoaded || !rootEntries ? (
          <div className="flex items-center gap-1.5 px-2 py-3 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            {t('chat.files.loading')}
          </div>
        ) : rootEntries.length === 0 ? (
          <div>
            {rootRow}
            {rootExpanded && (
              <div data-files-empty
                className="flex flex-col items-start gap-1 px-2 py-3 text-xs text-muted-foreground">
                <FolderOpen className="size-4" aria-hidden />
                <p>{dirs[''].length > 0
                  ? t('chat.files.empty_filtered')
                  : t('chat.files.empty_directory_root')}</p>
              </div>
            )}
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
                className="rounded-md border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-foreground/5">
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
            {rootRow}
            {(treeFilter || rootExpanded) && (
              <div className={treeFilter ? undefined : 'pl-3.5'}>
                {renderEntries('', 0)}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );

  const setTabPatch = (path: string, patch: Partial<OpenFileTab>) => {
    setTabs((prev) => prev.map((tab) => tab.file.path === path
      ? { ...tab, ...patch } : tab));
  };

  const fileTreeButton = (
    <button type="button" data-file-tree-toggle aria-pressed={showTree}
      aria-label={t('chat.files.menu_show_tree')}
      title={t('chat.files.menu_show_tree')}
      onClick={() => setShowTree(value => !value)}
      className={cn('flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
        showTree && 'bg-card text-foreground')}>
      <FolderTree className="size-4" />
    </button>
  );
  const fileMenu = (
    <PaneMenu label={t('chat.files.menu')} items={menuItems}
      dataAttr="data-files-menu"
      triggerClassName="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/5 hover:text-foreground" />
  );

  const renderFileToolbar = (tab: OpenFileTab) => {
    const { file } = tab;
    const previewKind = filePreviewKind(file.path, file.binary);
    const dirty = isDirty(tab);
    return (
        <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {/* Breadcrumb pills: every level is clickable — a directory
              level reveals/highlights it in the tree, the file level
              is the current file. */}
          <nav aria-label={t('chat.files.breadcrumb_label')}
            data-file-breadcrumb
            className="flex min-w-0 flex-wrap items-center gap-0.5">
            {breadcrumbSegments(file.path, rootLabel).map((segment) => (
              <span key={segment.path || '__root__'}
                className="flex items-center gap-0.5">
                <button type="button"
                  data-breadcrumb={segment.path}
                  aria-current={segment.isFile ? 'page' : undefined}
                  title={segment.isFile
                    ? file.path
                    : segment.path || (workspacePath ?? rootLabel)}
                  onClick={() => {
                    if (segment.isFile) {
                      setSelectedDir(null);
                      revealPathRef.current = file.path;
                      void revealAncestors(file.path);
                    } else {
                      pickBreadcrumbDir(segment.path);
                    }
                  }}
                  className={cn(
                    'flex max-w-40 items-center gap-1 truncate rounded-full px-3 py-1.5',
                    segment.isFile
                      ? 'bg-muted font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                  )}>
                  {segment.isFile && (
                    <FileKindIcon
                      kind={fileIconKind(baseName(file.path))}
                      name={baseName(file.path)} />
                  )}
                  <span className="truncate">{segment.label}</span>
                </button>
                {!segment.isFile && (
                  <ChevronRight aria-hidden
                    className="size-3 shrink-0 text-muted-foreground/60" />
                )}
              </span>
            ))}
          </nav>
          {!loader?.write && (
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {t('chat.local.panes.file_readonly')}
            </span>
          )}
          {dirty && (
            <span className="text-xs text-status-warning">
              {t('chat.files.dirty')}
            </span>
          )}
          {file.truncated && (
            <span className="text-xs text-status-warning">
              {t('chat.local.panes.file_truncated')}
            </span>
          )}
          {tab.saved && !dirty && (
            <span className="text-xs text-muted-foreground">
              {t('chat.local.panes.file_saved')}
            </span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {fileTreeButton}
            {dirty && loader?.write
              && !(autoSave && autoSaveAvailable) && (
              <button type="button"
                onClick={() => (permissionMode === 'manual'
                  ? setConfirmingSavePath(file.path)
                  : void saveTab(file.path, false))}
                className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-foreground/5">
                {t('chat.local.panes.file_save')}
              </button>
            )}
            {!loader?.write && onAskModify && !file.binary && (
              <button type="button" onClick={() => onAskModify(file.path)}
                className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-foreground/5">
                {t('chat.cloud.ask_modify')}
              </button>
            )}
            <button type="button" data-file-show-changes
              aria-pressed={tab.showChanges}
              title={t('chat.files.show_changes_hint')}
              onClick={() => setTabPatch(file.path, {
                showChanges: !tab.showChanges,
              })}
              className={cn(
                'flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs',
                tab.showChanges
                  ? 'border-transparent bg-muted font-medium text-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}>
              <GitCompareArrows className="size-3.5" aria-hidden />
              {t('chat.files.show_changes')}
            </button>
            <PaneMenu label={t('chat.files.open_menu')}
              items={openMenuItems(file.path)}
              dataAttr="data-file-open-menu"
              trigger={(
                <span className="flex items-center gap-0.5">
                  {t('chat.files.open')}
                  <ChevronDown className="size-3" aria-hidden />
                </span>
              )}
              triggerClassName="flex items-center rounded-full border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground" />
            {previewKind !== 'binary' && !tab.showChanges && (
              <span className="flex overflow-hidden rounded-full border border-border"
                role="group" aria-label={t('chat.files.tabs_label')}>
                {(['preview', 'source'] as const).map((mode) => (
                  <button key={mode} type="button"
                    aria-pressed={tab.mode === mode}
                    aria-label={t(`chat.files.mode_${mode}`)}
                    title={t(`chat.files.mode_${mode}`)}
                    data-file-mode={mode}
                    onClick={() => setTabPatch(file.path, { mode })}
                    className={cn('flex items-center justify-center px-2.5 py-1.5',
                      tab.mode === mode
                        ? 'bg-card font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-foreground/5')}>
                    {mode === 'preview' ? <Eye className="size-3.5" /> : <Code className="size-3.5" />}
                  </button>
                ))}
              </span>
            )}
            {fileMenu}
          </span>
        </div>

    );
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
    const selection = lineSelections[file.path] ?? null;
    const selectionRange = selection
      ? normalizeLineRange(selection.anchor, selection.focus) : null;
    const sessionChange = (fileChanges ?? []).find(
      (entry) => entry.path === file.path
        || entry.previousPath === file.path,
    ) ?? null;

    return (
      <div key={file.path} role="tabpanel"
        data-file-panel={file.path}
        hidden={activeId !== file.path}
        className={cn('min-h-0 flex-1 flex-col',
          activeId === file.path ? 'flex' : 'hidden')}>

        {confirmingSavePath === file.path && (
          <div className="mb-1.5 flex shrink-0 flex-wrap items-center gap-1.5 text-xs">
            <span>{t('chat.local.panes.file_save_confirm', { path: file.path })}</span>
            <button type="button"
              onClick={() => void saveTab(file.path, true)}
              className="rounded-md border border-border px-2 py-0.5 hover:bg-foreground/5">
              {t('chat.local.panes.confirm')}
            </button>
            <button type="button" onClick={() => setConfirmingSavePath(null)}
              className="rounded-md border border-border px-2 py-0.5 hover:bg-foreground/5">
              {t('chat.local.panes.cancel')}
            </button>
          </div>
        )}
        {externalConflicts.has(file.path) && (
          <div role="alert" data-file-external-conflict
            className="mb-1.5 flex shrink-0 flex-wrap items-center gap-1.5 rounded-lg border border-status-warning/50 bg-status-warning/10 px-2 py-1.5 text-xs">
            <span>{t('chat.files.external_conflict', { path: file.path })}</span>
            <button type="button"
              onClick={() => {
                void (async () => {
                  if (!loader) return;
                  try {
                    const fresh = await loader.read(file.path);
                    setTabs((prev) => prev.map((item) => (
                      item.file.path === file.path
                        ? { ...item, file: fresh, draft: fresh.content,
                            saved: false }
                        : item)));
                    setExternalConflicts((prev) => {
                      const next = new Set(prev);
                      next.delete(file.path);
                      return next;
                    });
                  } catch (err) {
                    setError(err instanceof Error
                      ? err.message : String(err));
                  }
                })();
              }}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-foreground/5">
              {t('chat.files.external_reload')}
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
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-foreground/5">
              {t('chat.files.close_save')}
            </button>
            <button type="button" onClick={() => closeTabNow(file.path)}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-foreground/5">
              {t('chat.files.close_discard')}
            </button>
            <button type="button" onClick={() => setConfirmClosePath(null)}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-foreground/5">
              {t('chat.local.panes.cancel')}
            </button>
          </div>
        )}
        {selectionRange && !tab.showChanges && (
          <div data-line-selection-bar
            className="mb-1.5 flex shrink-0 flex-wrap items-center gap-1.5 rounded-lg bg-primary/10 px-2 py-1.5 text-xs">
            <span className="font-mono">
              {lineReference(
                file.path, selectionRange.start, selectionRange.end)}
            </span>
            <button type="button" data-reference-lines
              disabled={!onReferenceLines}
              title={onReferenceLines
                ? undefined : t('chat.files.reference_unavailable')}
              onClick={() => {
                onReferenceLines?.(lineReference(
                  file.path, selectionRange.start, selectionRange.end));
                setNotice(t('chat.files.reference_added', {
                  reference: lineReference(
                    file.path, selectionRange.start, selectionRange.end),
                }));
              }}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-muted disabled:opacity-50">
              {t('chat.files.reference_to_chat')}
            </button>
            {!onReferenceLines && (
              <span className="text-muted-foreground">
                {t('chat.files.reference_unavailable')}
              </span>
            )}
            <button type="button"
              onClick={() => setLineSelections((prev) => {
                const next = { ...prev };
                delete next[file.path];
                return next;
              })}
              className="rounded-md border border-border bg-background px-2 py-0.5 hover:bg-muted">
              {t('chat.files.line_selection_clear')}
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
          {tab.showChanges ? (
            <FileChangesView tab={tab} dirty={dirty}
              sessionChange={sessionChange} wrap={wrap}
              onBack={() => setTabPatch(file.path, { showChanges: false })}
              t={t} />
          ) : previewKind === 'binary' ? (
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
                  wrap={wrap} tabSize={tabSize} selection={selection}
                  onPickLine={(line, extend) => pickLine(file.path, line, extend)}
                  onDragLine={(line) => dragLine(file.path, line)}
                  t={t} />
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
            <div data-file-editor className="flex h-full min-h-40">
              {/* Line-number gutter for the editable source: same
                  pick/drag/Shift selection as the read-only preview,
                  scroll-synced with the textarea. */}
              <div ref={(el) => {
                  if (el) gutterRefs.current.set(file.path, el);
                }}
                aria-hidden={false}
                className="shrink-0 overflow-hidden rounded-l-lg border border-r-0 border-border bg-muted/50 py-2 font-mono text-xs leading-5">
                {tab.draft.split('\n').map((_, index) => {
                  const lineNo = index + 1;
                  const selected = Boolean(selectionRange
                    && lineNo >= selectionRange.start
                    && lineNo <= selectionRange.end);
                  return (
                    <div key={index} className={cn('flex',
                      selected && 'bg-primary/10')}>
                      <LineNumberButton line={lineNo} selected={selected}
                        onPick={(line, extend) => pickLine(
                          file.path, line, extend)}
                        onDragTo={(line) => dragLine(file.path, line)}
                        label={t('chat.files.line_select', {
                          line: lineNo,
                        })} />
                    </div>
                  );
                })}
              </div>
            <textarea value={tab.draft} data-file-editor-textarea
              onScroll={(event) => {
                const gutter = gutterRefs.current.get(file.path);
                if (gutter) gutter.scrollTop = event.currentTarget.scrollTop;
              }}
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
                'h-full min-h-40 min-w-0 flex-1 resize-none rounded-r-lg border border-border bg-background p-2 font-mono text-xs leading-5 outline-none focus:ring-1 focus:ring-ring',
                wrap ? 'whitespace-pre-wrap' : 'whitespace-pre',
              )} />
            </div>
          ) : (
            <div data-file-source className="rounded-lg bg-muted/50">
              <CodePreview content={tab.draft} path={file.path}
                wrap={wrap} tabSize={tabSize} selection={selection}
                onPickLine={(line, extend) => pickLine(file.path, line, extend)}
                onDragLine={(line) => dragLine(file.path, line)}
                t={t} />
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
      {/* One tab layer: embedded in the workspace tab bar, open files
          are workspace tabs and this inner strip does not render.
          Standalone use keeps the strip. */}
      {!embeddedTabs && (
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
                  'group flex shrink-0 items-center gap-1 rounded-full border py-1 pl-2 pr-1 text-xs',
                  isActive
                    ? 'border-border/50 bg-card text-foreground'
                    : 'border-transparent text-muted-foreground hover:bg-foreground/5',
                )}>
                <FileKindIcon kind={fileIconKind(title.name)} name={title.name} />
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
                  className="rounded-full p-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
          {showAttachment && attachment && (
            <div className={cn(
              'group flex shrink-0 items-center gap-1 rounded-full border py-1 pl-2 pr-1 text-xs',
              activeId === ATTACHMENT_TAB_ID
                ? 'border-border/50 bg-card text-foreground'
                : 'border-transparent text-muted-foreground hover:bg-foreground/5',
            )}>
              <FileKindIcon kind={attachment.contentType?.startsWith('image/')
                ? 'image'
                : fileIconKind(attachment.name ?? '')}
                name={attachment.name ?? ''} />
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
                className="rounded-full p-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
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
      </div>
      )}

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
            className="rounded p-0.5 hover:bg-foreground/5">
            <X className="size-3" />
          </button>
        </div>
      )}

      <div className="flex min-h-[46px] shrink-0 items-center border-b border-border/60 px-3 py-1">
        {activeTab ? renderFileToolbar(activeTab) : (
          <div className="flex w-full items-center justify-end gap-1.5">{fileTreeButton}{fileMenu}</div>
        )}
      </div>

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
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-2 text-center text-xs text-muted-foreground">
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
              {!showTree && loader && (
                <button type="button" onClick={() => setShowTree(true)}
                  className="mt-1 rounded-md border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-muted">
                  {t('chat.files.menu_show_tree')}
                </button>
              )}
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
