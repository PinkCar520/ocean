'use client';

import React, { useMemo } from 'react';
import {
  FilePane, type FilePaneLoader, type FileTabSummary,
} from './FilePane';
import type { ChangesFileEntry } from '../../lib/changes-pane';
import type {
  LocalWorkspaceDirListing, LocalWorkspaceFileContent,
  LocalWorkspaceSearchResult,
} from '../../lib/local-session';
import type { SkillPreviewAttachment } from './SkillPreviewPanel';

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
  apiGet: <T>(url: string, options?: RequestInit) => Promise<T>;
  onAskModify?: (path: string) => void;
  openRequest?: { path: string; nonce: number } | null;
  attachment?: SkillPreviewAttachment | null;
  onCloseAttachment?: () => void;
  onSaveSkill?: (content: string) => Promise<{ name: string }>;
  embeddedTabs?: boolean;
  onTabsChange?: (tabs: FileTabSummary[], activeId: string | null) => void;
  tabCommand?: {
    type: 'activate' | 'close' | 'reorder';
    path: string;
    targetPath?: string;
    nonce: number;
  } | null;
  fileChanges?: ChangesFileEntry[];
  onReferenceLines?: (reference: string) => void;
  t: Translate;
}

/**
 * Read-only file tree for a cloud repository — bound to this
 * session, or picked in the draft before the session exists: the
 * identical FilePane as Desktop local (same tabs, tree caliber,
 * preview/source facets and attachment tab), loader backed by the
 * Gateway bound-workspace reader. Only the write action is absent,
 * and that absence is stated in the pane.
 */
export function CloudFilePane({
  sessionId, repositoryId, branch, apiGet, onAskModify, openRequest,
  attachment, onCloseAttachment, onSaveSkill, embeddedTabs, onTabsChange,
  tabCommand, fileChanges, onReferenceLines, t,
}: CloudFilePaneProps) {
  const loader = useMemo<FilePaneLoader>(() => {
    const unwrap = async <T,>(
      url: string, options?: RequestInit,
    ): Promise<T> => {
      const payload = await apiGet<ApiEnvelope<T>>(url, options);
      if (!payload?.success || payload.data === undefined) {
        const error = payload?.error;
        const failure = new Error(
          typeof error === 'string' ? error
            : error?.message ?? t('chat.local.panes.cloud_files_unavailable'),
        ) as Error & { code?: string };
        // Preserve the structured code so the pane can state the real
        // empty/error reason (no permission vs not found vs unbound).
        if (typeof error === 'object' && error?.code) {
          failure.code = error.code;
        }
        throw failure;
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
      search: ({ query, respectIgnore, showDotFiles, signal }) =>
        unwrap<LocalWorkspaceSearchResult>(
          `${base}/files/search?q=${encodeURIComponent(query)}`
          + `&respectIgnore=${respectIgnore ? '1' : '0'}`
          + `&showDotFiles=${showDotFiles ? '1' : '0'}${branchQuery}`,
          { signal },
        ),
    };
  }, [sessionId, repositoryId, branch, apiGet, t]);

  return (
    <section data-cloud-file-pane className="h-full min-h-0">
      <FilePane loader={loader}
        loaderKey={sessionId ?? `${repositoryId ?? ''}@${branch ?? ''}`}
        surface="cloud"
        onAskModify={onAskModify} openRequest={openRequest}
        attachment={attachment} onCloseAttachment={onCloseAttachment}
        onSaveSkill={onSaveSkill} embeddedTabs={embeddedTabs}
        onTabsChange={onTabsChange} tabCommand={tabCommand}
        fileChanges={fileChanges} onReferenceLines={onReferenceLines}
        t={t} />
    </section>
  );
}
