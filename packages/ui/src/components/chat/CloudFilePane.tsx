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
  sessionId: string;
  apiGet: <T>(url: string) => Promise<T>;
  onAskModify?: (path: string) => void;
  openRequest?: { path: string; nonce: number } | null;
  t: Translate;
}

/**
 * Read-only file tree for the cloud repository bound to this session
 * (A7 Web): same FilePane as Desktop local, loader backed by the
 * Gateway bound-workspace reader (code.read binding resolution).
 */
export function CloudFilePane({ sessionId, apiGet, onAskModify, openRequest, t }: CloudFilePaneProps) {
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
    const base = `/api/code/sessions/${encodeURIComponent(sessionId)}`;
    return {
      list: (path) => unwrap<LocalWorkspaceDirListing>(
        `${base}/files?path=${encodeURIComponent(path)}`),
      read: (path) => unwrap<LocalWorkspaceFileContent>(
        `${base}/file?path=${encodeURIComponent(path)}`),
    };
  }, [sessionId, apiGet, t]);

  return (
    <section data-cloud-file-pane className="h-full min-h-0">
      <FilePane loader={loader} onAskModify={onAskModify}
        openRequest={openRequest} t={t} />
    </section>
  );
}
