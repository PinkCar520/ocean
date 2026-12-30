import React, { useMemo } from 'react';
import { FilePane, type FilePaneLoader } from './FilePane';
import type {
  LocalWorkspaceDirListing, LocalWorkspaceFileContent,
} from '../../lib/local-session';

type Translate = (key: string, options?: any) => string;

interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: { code?: string; message?: string } | string;
}

export interface CloudFilePaneProps {
  /** Started session bound to a cloud repository. */
  sessionId?: string;
  /** Draft pick before the session exists: read the repository
   *  (and the branch picked with it) directly, still read-only. */
  repositoryId?: string;
  branch?: string;
  apiGet: <T>(url: string) => Promise<T>;
  onAskModify?: (path: string) => void;
  openRequest?: { path: string; nonce: number } | null;
  t: Translate;
}

/**
 * Read-only file tree for a cloud repository — bound to this
 * session, or picked in the draft before the session exists: same
 * FilePane as Desktop local, loader backed by the Gateway
 * bound-workspace reader. No write face either way.
 */
export function CloudFilePane({ sessionId, repositoryId, branch, apiGet, onAskModify, openRequest, t }: CloudFilePaneProps) {
  const loader = useMemo<FilePaneLoader>(() => {
    const unwrap = async <T,>(url: string): Promise<T> => {
      const payload = await apiGet<ApiEnvelope<T>>(url);
      if (!payload?.success || payload.data === undefined) {
        const error = payload?.error;
        throw new Error(
          typeof error === 'string' ? error
            : error?.message ?? t('chat.local.panes.cloud_files_unavailable'),
        );
      }
      return payload.data;
    };
    const base = sessionId
      ? `/api/code/sessions/${encodeURIComponent(sessionId)}`
      : `/api/code/repositories/${encodeURIComponent(repositoryId ?? '')}`;
    const branchQuery = !sessionId && branch
      ? `&branch=${encodeURIComponent(branch)}` : '';
    return {
      list: (path) => unwrap<LocalWorkspaceDirListing>(
        `${base}/files?path=${encodeURIComponent(path)}${branchQuery}`),
      read: (path) => unwrap<LocalWorkspaceFileContent>(
        `${base}/file?path=${encodeURIComponent(path)}${branchQuery}`),
    };
  }, [sessionId, repositoryId, branch, apiGet, t]);

  return (
    <section data-cloud-file-pane className="h-full min-h-0">
      <FilePane loader={loader} onAskModify={onAskModify}
        openRequest={openRequest} t={t} />
    </section>
  );
}
