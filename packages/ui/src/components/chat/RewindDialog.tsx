'use client';

import React from 'react';
import { History } from 'lucide-react';
import type { LocalRewindList, LocalRewindPreview } from '../../lib/local-session';
import { ConfirmDialog } from '../ui/confirm-dialog';

type Translate = (key: string, options?: Record<string, unknown>) => string;

function FileList({ label, files }: { label: string; files: string[] }) {
  if (files.length === 0) return null;
  return (
    <div>
      <p className="font-medium text-foreground">
        {label} ({files.length})
      </p>
      <ul className="mt-1 max-h-32 overflow-y-auto font-mono text-xs">
        {files.map((file) => (
          <li key={file} className="truncate" title={file}>{file}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Rewind confirmation (#5): lists exactly what will be restored and
 * deleted before anything is touched. Files outside the snapshots are
 * never deleted and that is stated, as are the snapshot limits and,
 * for a turn rewind, the conversation truncation at the fork point.
 * Conflicts disable confirmation instead of overwriting external edits.
 */
/** Dialog body: restore/remove/conflict lists plus the kept-outside
 * and limits statements. Pure so it can be rendered in tests. */
export function RewindPreviewBody({ t, preview, limits, turnIndex }: {
  t: Translate;
  preview: LocalRewindPreview | null;
  limits?: LocalRewindList['limits'];
  turnIndex?: number;
}) {
  const conflicts = preview?.conflicts ?? [];
  const nothing = preview !== null
    && preview.restore.length === 0 && preview.remove.length === 0
    && conflicts.length === 0;
  return (
    <span className="block space-y-3">
      <span className="block">
        {turnIndex === undefined
          ? t('chat.rewind.desc_checkpoint')
          : t('chat.rewind.desc_turn')}
      </span>
      {preview === null && (
        <span className="block">{t('chat.rewind.loading')}</span>
      )}
      {preview !== null && (
        <>
          <FileList label={t('chat.rewind.restore')} files={preview.restore} />
          <FileList label={t('chat.rewind.remove')} files={preview.remove} />
          <FileList label={t('chat.rewind.conflicts')} files={conflicts} />
          {nothing && (
            <span className="block">{t('chat.rewind.nothing')}</span>
          )}
          {conflicts.length > 0 && (
            <span className="block text-status-warning">
              {t('chat.rewind.conflict_hint')}
            </span>
          )}
        </>
      )}
      <span className="block">{t('chat.rewind.outside_kept')}</span>
      {limits && (
        <span className="block">
          {t('chat.rewind.limits', {
            fileMb: Math.round(limits.maxFileBytes / 1024 / 1024),
            files: limits.maxFilesPerChange,
            turns: limits.maxTurnsRetained,
          })}
        </span>
      )}
    </span>
  );
}

export function RewindDialog({ open, onOpenChange, t, preview, limits,
  turnIndex, busy, error, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: Translate;
  preview: LocalRewindPreview | null;
  limits?: LocalRewindList['limits'];
  /** Present for a turn rewind; absent for a single diff-card revert. */
  turnIndex?: number;
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
}) {
  const conflicts = preview?.conflicts ?? [];
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={(
        <span className="inline-flex items-center gap-2">
          <History className="size-4" />
          {turnIndex === undefined
            ? t('chat.rewind.title_checkpoint')
            : t('chat.rewind.title_turn', { turn: turnIndex + 1 })}
        </span>
      )}
      description={(
        <RewindPreviewBody
          t={t} preview={preview} limits={limits} turnIndex={turnIndex} />
      )}
      cancelLabel={t('common.cancel')}
      confirmLabel={busy ? t('chat.rewind.applying') : t('chat.rewind.confirm')}
      onConfirm={preview !== null && conflicts.length === 0 ? onConfirm : undefined}
      busy={busy}
      error={error}
    />
  );
}
