import React, { useCallback, useEffect, useState } from 'react';
import type {
  LocalWorkspaceDirListing, LocalWorkspaceEntry, LocalWorkspaceFileContent,
} from '../../lib/local-session';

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
  /** Manual tier confirms before save; read-only surfaces ignore it. */
  permissionMode?: 'manual' | 'auto' | 'bypass';
  /** Entry 7: read-only surface entry asking the agent to modify the
   *  open file (cloud bound workspace; result is a diff proposal). */
  onAskModify?: (path: string) => void;
  t: Translate;
}

/**
 * Workspace file tree + preview (A7). Local sessions edit and save in
 * place (main process confines paths to the workspace and checks the
 * mtime); the cloud bound workspace reuses the same pane read-only.
 */
export function FilePane({ loader, permissionMode = 'auto', onAskModify, t }: FilePaneProps) {
  const [dirs, setDirs] = useState<Record<string, LocalWorkspaceEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']));
  const [open, setOpen] = useState<LocalWorkspaceFileContent | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmingSave, setConfirmingSave] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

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
    setSaved(false);
    setConfirmingSave(false);
    try {
      const file = await loader.read(path);
      setOpen(file);
      setDraft(file.content);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [loader]);

  const save = useCallback(async (confirmed: boolean) => {
    if (!loader?.write || !open) return;
    setConfirmingSave(false);
    setError(null);
    try {
      const result = await loader.write({
        path: open.path, content: draft, confirmed,
        expectedMtimeMs: open.mtimeMs || undefined,
      });
      setOpen({ ...open, content: draft, mtimeMs: result.mtimeMs, sizeBytes: result.sizeBytes });
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [loader, open, draft]);

  if (!loader) {
    return <div className="mt-1 text-xs text-muted-foreground">
      {t('chat.local.panes.empty_file')}
    </div>;
  }

  const renderEntries = (path: string, depth: number): React.ReactNode => (
    <ul className="space-y-0.5">
      {(dirs[path] ?? []).map((entry) => (
        <li key={entry.path} style={{ paddingLeft: depth * 12 }}>
          {entry.kind === 'directory' ? (
            <>
              <button type="button" onClick={() => toggleDir(entry.path)}
                aria-expanded={expanded.has(entry.path)}
                className="font-mono text-xs hover:underline">
                {expanded.has(entry.path) ? '▾' : '▸'} {entry.name}/
              </button>
              {expanded.has(entry.path) && renderEntries(entry.path, depth + 1)}
            </>
          ) : (
            <button type="button" disabled={entry.kind !== 'file'}
              onClick={() => void openFile(entry.path)}
              className="font-mono text-xs hover:underline disabled:opacity-50">
              {entry.name}{entry.kind === 'symlink' ? ' →' : ''}
            </button>
          )}
        </li>
      ))}
    </ul>
  );

  const dirty = open !== null && !open.binary && draft !== open.content;

  return (
    <div className="mt-1">
      <div className="max-h-48 overflow-auto">{renderEntries('', 0)}</div>
      {open && (
        <div className="mt-2">
          <div className="flex flex-wrap items-center gap-1 text-xs">
            <span className="font-mono font-medium">{open.path}</span>
            {!loader.write && (
              <span className="text-muted-foreground">{t('chat.local.panes.file_readonly')}</span>
            )}
            {open.truncated && (
              <span className="text-status-warning">{t('chat.local.panes.file_truncated')}</span>
            )}
            {saved && !dirty && (
              <span className="text-muted-foreground">{t('chat.local.panes.file_saved')}</span>
            )}
            {!loader.write && onAskModify && !open.binary && (
              <button type="button"
                onClick={() => onAskModify(open.path)}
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
          {open.binary ? (
            <div className="mt-1 text-xs text-muted-foreground">
              {t('chat.local.panes.file_binary', { size: open.sizeBytes })}
            </div>
          ) : loader.write && !open.truncated ? (
            <>
              <textarea value={draft} onChange={(event) => setDraft(event.target.value)}
                aria-label={open.path} spellCheck={false}
                className="mt-1 h-48 w-full rounded-md border bg-background p-2 font-mono text-xs" />
              {dirty && !confirmingSave && (
                <button type="button"
                  onClick={() => (permissionMode === 'manual'
                    ? setConfirmingSave(true) : void save(false))}
                  className="mt-1 rounded-md border px-2 py-0.5 text-xs hover:bg-muted">
                  {t('chat.local.panes.file_save')}
                </button>
              )}
              {confirmingSave && (
                <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
                  <span>{t('chat.local.panes.file_save_confirm', { path: open.path })}</span>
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
            <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 font-mono text-xs">
              {open.content}
            </pre>
          )}
        </div>
      )}
      {error && <div className="mt-1 text-xs text-status-warning">{error}</div>}
    </div>
  );
}
