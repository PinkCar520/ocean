'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { baseName } from '../../lib/changes-pane';
import type {
  LocalWorkspaceDirListing, LocalWorkspaceEntry, LocalWorkspaceFileContent,
} from '../../lib/local-session';
import { ChatMarkdown } from './ChatMarkdown';
import { PaneMenu, type PaneMenuItem } from './PaneMenu';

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
  permissionMode?: 'manual' | 'auto' | 'bypass';
  onAskModify?: (path: string) => void;
  /** External open request (Changes tab Go to file); nonce refocuses. */
  openRequest?: { path: string; nonce: number } | null;
  t: Translate;
}

interface OpenFileTab {
  file: LocalWorkspaceFileContent;
  draft: string;
  saved: boolean;
  mode: 'preview' | 'source';
}

const isMarkdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path);
const SEARCH_MAX_DIRS = 400;
const SEARCH_MAX_RESULTS = 50;

/**
 * Workspace file tree + file tabs. Local sessions edit and save in
 * place (main process confines paths to the workspace and checks the
 * mtime); the cloud bound workspace reuses the same pane read-only.
 */
export function FilePane({
  loader, permissionMode = 'auto', onAskModify, openRequest, t,
}: FilePaneProps) {
  const [dirs, setDirs] = useState<Record<string, LocalWorkspaceEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']));
  const [tabs, setTabs] = useState<OpenFileTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [confirmingSave, setConfirmingSave] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTree, setShowTree] = useState(true);
  const [treePosition, setTreePosition] = useState<'top' | 'left'>('top');
  const [wrap, setWrap] = useState(true);
  const [autoSave, setAutoSave] = useState(false);
  const [tabSize, setTabSize] = useState(2);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<string[] | null>(null);
  const [searching, setSearching] = useState(false);
  const handledNonceRef = useRef<number | null>(null);

  const loadDir = useCallback(async (path: string) => {
    if (!loader) return;
    try {
      const listing = await loader.list(path);
      setDirs((prev) => ({ ...prev, [path]: listing.entries }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [loader]);

  useEffect(() => { void loadDir(''); }, [loadDir]);

  const toggleDir = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else {
        next.add(path);
        if (!dirs[path]) void loadDir(path);
      }
      return next;
    });
  }, [dirs, loadDir]);

  const openFile = useCallback(async (path: string) => {
    if (!loader) return;
    setError(null);
    setConfirmingSave(false);
    if (tabs.some((tab) => tab.file.path === path)) {
      setActivePath(path);
      return;
    }
    try {
      const file = await loader.read(path);
      setTabs((prev) => prev.some((tab) => tab.file.path === path)
        ? prev
        : [...prev, {
          file, draft: file.content, saved: false,
          mode: isMarkdown(path) ? 'preview' : 'source',
        }]);
      setActivePath(path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [loader, tabs]);

  useEffect(() => {
    if (!openRequest || handledNonceRef.current === openRequest.nonce) return;
    handledNonceRef.current = openRequest.nonce;
    void openFile(openRequest.path);
  }, [openRequest, openFile]);

  const closeTab = useCallback((path: string) => {
    setTabs((prev) => {
      const next = prev.filter((tab) => tab.file.path !== path);
      setActivePath((active) => active === path
        ? next[next.length - 1]?.file.path ?? null
        : active);
      return next;
    });
  }, []);

  const active = tabs.find((tab) => tab.file.path === activePath) ?? null;
  const dirty = active !== null && !active.file.binary
    && active.draft !== active.file.content;

  const save = useCallback(async (confirmed: boolean) => {
    if (!loader?.write || !active) return;
    setConfirmingSave(false);
    setError(null);
    try {
      const result = await loader.write({
        path: active.file.path, content: active.draft, confirmed,
        expectedMtimeMs: active.file.mtimeMs || undefined,
      });
      setTabs((prev) => prev.map((tab) => tab.file.path === active.file.path
        ? {
          ...tab, saved: true,
          file: {
            ...tab.file, content: tab.draft,
            mtimeMs: result.mtimeMs, sizeBytes: result.sizeBytes,
          },
        }
        : tab));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [loader, active]);

  // Auto save: debounced write while editing. Manual tier confirms
  // each save, so auto save is unavailable there (menu says why).
  const autoSaveAvailable = Boolean(loader?.write) && permissionMode !== 'manual';
  useEffect(() => {
    if (!autoSave || !autoSaveAvailable || !dirty) return;
    const timer = setTimeout(() => { void save(false); }, 800);
    return () => clearTimeout(timer);
  }, [autoSave, autoSaveAvailable, dirty, active?.draft, save]);

  const runSearch = useCallback(async () => {
    if (!loader || !searchQuery.trim()) return;
    setSearching(true);
    setError(null);
    const needle = searchQuery.trim().toLowerCase();
    const results: string[] = [];
    const queue = [''];
    let visited = 0;
    try {
      while (queue.length > 0 && visited < SEARCH_MAX_DIRS
        && results.length < SEARCH_MAX_RESULTS) {
        const dir = queue.shift()!;
        visited += 1;
        const entries = dirs[dir] ?? (await loader.list(dir)).entries;
        for (const entry of entries) {
          if (entry.kind === 'directory') queue.push(entry.path);
          else if (entry.path.toLowerCase().includes(needle)) {
            results.push(entry.path);
            if (results.length >= SEARCH_MAX_RESULTS) break;
          }
        }
      }
      setSearchResults(results);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  }, [loader, searchQuery, dirs]);

  if (!loader) {
    return <div className="mt-1 text-xs text-muted-foreground">
      {t('chat.local.panes.empty_file')}
    </div>;
  }

  const menuItems: PaneMenuItem[] = [
    {
      id: 'go-to-or-search', label: t('chat.files.menu_go_to_or_search'),
      checked: searchOpen,
      onSelect: () => setSearchOpen((value) => !value),
    },
    {
      id: 'show-tree', label: t('chat.files.menu_show_tree'),
      checked: showTree, onSelect: () => setShowTree((value) => !value),
    },
    {
      id: 'tree-position', label: t('chat.files.menu_tree_position'),
      children: [
        {
          id: 'tree-top', label: t('chat.files.menu_tree_top'),
          checked: treePosition === 'top',
          onSelect: () => { setTreePosition('top'); setShowTree(true); },
        },
        {
          id: 'tree-left', label: t('chat.files.menu_tree_left'),
          checked: treePosition === 'left',
          onSelect: () => { setTreePosition('left'); setShowTree(true); },
        },
      ],
    },
    {
      id: 'collapse-folders', label: t('chat.files.menu_collapse_folders'),
      onSelect: () => setExpanded(new Set([''])),
    },
    {
      id: 'word-wrap', label: t('chat.files.menu_word_wrap'),
      separatorBefore: true, checked: wrap,
      onSelect: () => setWrap((value) => !value),
    },
    {
      id: 'auto-save', label: t('chat.files.menu_auto_save'),
      checked: autoSave, disabled: !autoSaveAvailable,
      reason: !loader.write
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

  const renderEntries = (path: string, depth: number): React.ReactNode => (
    <ul className="space-y-0.5">
      {(dirs[path] ?? []).map((entry) => (
        <li key={entry.path} style={{ paddingLeft: depth * 12 }}>
          {entry.kind === 'directory' ? (
            <>
              <button type="button" onClick={() => toggleDir(entry.path)}
                aria-expanded={expanded.has(entry.path)}
                className="flex items-center gap-0.5 font-mono text-xs hover:underline">
                {expanded.has(entry.path)
                  ? <ChevronDown className="size-3" />
                  : <ChevronRight className="size-3" />}
                {entry.name}/
              </button>
              {expanded.has(entry.path) && renderEntries(entry.path, depth + 1)}
            </>
          ) : (
            <button type="button" disabled={entry.kind !== 'file'}
              data-file-entry={entry.path}
              onClick={() => void openFile(entry.path)}
              className={cn('font-mono text-xs hover:underline disabled:opacity-50',
                activePath === entry.path && 'font-semibold')}>
              {entry.name}{entry.kind === 'symlink' ? ' →' : ''}
            </button>
          )}
        </li>
      ))}
    </ul>
  );

  const tree = showTree && (
    <div data-file-tree
      className={cn('shrink-0 overflow-auto',
        treePosition === 'left'
          ? 'w-36 border-r border-border/60 pr-2'
          : 'max-h-48')}>
      {renderEntries('', 0)}
    </div>
  );

  const setActiveTab = (patch: Partial<OpenFileTab>) => {
    if (!active) return;
    setTabs((prev) => prev.map((tab) => tab.file.path === active.file.path
      ? { ...tab, ...patch }
      : tab));
  };

  return (
    <div data-file-pane className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[46px] shrink-0 items-center gap-1 border-b border-border/60 px-3 py-2">
        <div role="tablist" aria-label={t('chat.files.tabs_label')}
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.file.path === activePath;
            const tabDirty = !tab.file.binary && tab.draft !== tab.file.content;
            return (
              <div key={tab.file.path}
                className={cn('group flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs',
                  isActive
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-muted/60')}>
                <button type="button" role="tab" aria-selected={isActive}
                  data-file-tab={tab.file.path} title={tab.file.path}
                  onClick={() => setActivePath(tab.file.path)}
                  className="max-w-28 truncate">
                  {baseName(tab.file.path)}{tabDirty ? ' •' : ''}
                </button>
                <button type="button"
                  aria-label={t('chat.files.close_tab', { name: baseName(tab.file.path) })}
                  onClick={() => closeTab(tab.file.path)}
                  className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground">
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
          {tabs.length === 0 && (
            <span className="text-xs text-muted-foreground">
              {t('chat.files.no_open_file')}
            </span>
          )}
        </div>
        <PaneMenu label={t('chat.files.menu')} items={menuItems}
          dataAttr="data-files-menu" />
      </div>
      {searchOpen && (
        <div className="mx-3 mt-2 shrink-0 rounded-lg border border-border p-2">
          <div className="flex items-center gap-1">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input autoFocus value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void runSearch();
              }}
              placeholder={t('chat.files.search_placeholder')}
              aria-label={t('chat.files.menu_go_to_or_search')}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none" />
            <button type="button" disabled={searching || !searchQuery.trim()}
              onClick={() => void runSearch()}
              className="shrink-0 rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-muted disabled:opacity-50">
              {searching ? t('chat.files.searching') : t('chat.files.search')}
            </button>
            <button type="button" aria-label={t('chat.changes.close')}
              onClick={() => { setSearchOpen(false); setSearchResults(null); }}
              className="rounded-md p-0.5 text-muted-foreground hover:bg-muted">
              <X className="size-3.5" />
            </button>
          </div>
          {searchResults !== null && (
            searchResults.length === 0 ? (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t('chat.files.search_none')}
              </p>
            ) : (
              <ul className="mt-1 max-h-36 overflow-auto">
                {searchResults.map((path) => (
                  <li key={path}>
                    <button type="button"
                      onClick={() => { setSearchOpen(false); void openFile(path); }}
                      className="w-full truncate rounded-md px-1.5 py-1 text-left font-mono text-xs hover:bg-muted">
                      {path}
                    </button>
                  </li>
                ))}
              </ul>
            )
          )}
        </div>
      )}
      <div className={cn('flex min-h-0 flex-1 gap-2 px-3 pb-3 pt-2',
        treePosition === 'left' ? 'flex-row' : 'flex-col')}>
        {tree}
        <div className="min-h-0 min-w-0 flex-1 overflow-auto">
          {active && (
            <div>
              <div className="flex flex-wrap items-center gap-1 text-xs">
                <span className="min-w-0 truncate font-mono font-medium">
                  {active.file.path}
                </span>
                {!loader.write && (
                  <span className="text-muted-foreground">{t('chat.local.panes.file_readonly')}</span>
                )}
                {active.file.truncated && (
                  <span className="text-status-warning">{t('chat.local.panes.file_truncated')}</span>
                )}
                {active.saved && !dirty && (
                  <span className="text-muted-foreground">{t('chat.local.panes.file_saved')}</span>
                )}
                {!active.file.binary && (
                  <span className="ml-auto flex shrink-0 overflow-hidden rounded-full border border-border">
                    {(['preview', 'source'] as const).map((mode) => (
                      <button key={mode} type="button"
                        aria-pressed={active.mode === mode}
                        data-file-mode={mode}
                        onClick={() => setActiveTab({ mode })}
                        className={cn('px-2 py-0.5 text-[11px]',
                          active.mode === mode
                            ? 'bg-muted font-medium text-foreground'
                            : 'text-muted-foreground hover:bg-muted/60')}>
                        {t(`chat.files.mode_${mode}`)}
                      </button>
                    ))}
                  </span>
                )}
                {!loader.write && onAskModify && !active.file.binary && (
                  <button type="button"
                    onClick={() => onAskModify(active.file.path)}
                    className="rounded-md border px-2 py-0.5 hover:bg-muted">
                    {t('chat.cloud.ask_modify')}
                  </button>
                )}
              </div>
              {!loader.write && onAskModify && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {t('chat.cloud.readonly_note')}
                </p>
              )}
              {active.file.binary ? (
                <div className="mt-1 text-xs text-muted-foreground">
                  {t('chat.local.panes.file_binary', { size: active.file.sizeBytes })}
                </div>
              ) : active.mode === 'preview' ? (
                isMarkdown(active.file.path) ? (
                  <div data-file-markdown-preview
                    className="prose prose-sm mt-2 max-w-none text-sm">
                    <ChatMarkdown text={active.draft} readOnly />
                  </div>
                ) : (
                  <pre data-file-preview
                    style={{ tabSize }}
                    className={cn('mt-1 overflow-auto rounded bg-muted p-2 font-mono text-xs',
                      wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre')}>
                    {active.draft}
                  </pre>
                )
              ) : loader.write && !active.file.truncated ? (
                <>
                  <textarea value={active.draft}
                    onChange={(event) => setActiveTab({
                      draft: event.target.value, saved: false,
                    })}
                    onKeyDown={(event) => {
                      if (event.key !== 'Tab') return;
                      event.preventDefault();
                      const target = event.currentTarget;
                      const { selectionStart, selectionEnd } = target;
                      const next = active.draft.slice(0, selectionStart)
                        + ' '.repeat(tabSize)
                        + active.draft.slice(selectionEnd);
                      setActiveTab({ draft: next, saved: false });
                      requestAnimationFrame(() => {
                        target.selectionStart = selectionStart + tabSize;
                        target.selectionEnd = selectionStart + tabSize;
                      });
                    }}
                    aria-label={active.file.path} spellCheck={false}
                    style={{ tabSize }}
                    className={cn('mt-1 h-64 w-full rounded-md border bg-background p-2 font-mono text-xs',
                      wrap ? 'whitespace-pre-wrap' : 'whitespace-pre')} />
                  {dirty && !confirmingSave && !(autoSave && autoSaveAvailable) && (
                    <button type="button"
                      onClick={() => (permissionMode === 'manual'
                        ? setConfirmingSave(true) : void save(false))}
                      className="mt-1 rounded-md border px-2 py-0.5 text-xs hover:bg-muted">
                      {t('chat.local.panes.file_save')}
                    </button>
                  )}
                  {confirmingSave && (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
                      <span>{t('chat.local.panes.file_save_confirm', { path: active.file.path })}</span>
                      <button type="button" onClick={() => void save(true)}
                        className="rounded-md border px-2 py-0.5 hover:bg-muted">
                        {t('chat.local.panes.confirm')}
                      </button>
                      <button type="button" onClick={() => setConfirmingSave(false)}
                        className="rounded-md border px-2 py-0.5 hover:bg-muted">
                        {t('chat.local.panes.cancel')}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <pre style={{ tabSize }}
                  className={cn('mt-1 overflow-auto rounded bg-muted p-2 font-mono text-xs',
                    wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre')}>
                  {active.file.content}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
      {error && <div className="mt-1 shrink-0 text-xs text-status-warning">{error}</div>}
    </div>
  );
}
