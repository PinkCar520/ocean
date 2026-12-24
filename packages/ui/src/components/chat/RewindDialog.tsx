'use client';

import React from 'react';
import { History } from 'lucide-react';
import type {
  LocalRewindList, LocalRewindMode, LocalRewindPreview,
} from '../../lib/local-session';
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
 * Rewind confirmation (issue 4, strict Anthropic scope): only
 * main-session file-tool edits are tracked; shell/external changes are
 * stated as not captured. Lists restore/remove/skipped/failed/conflicts
 * before anything is touched, with capture failures and expired
 * snapshots shown as explicit No-code-restore entries. Turn rewinds
 * offer code+conversation / code only / conversation only.
 */
export function RewindPreviewBody({ t, preview, limits, turnIndex, mode, onModeChange }: {
  t: Translate;
  preview: LocalRewindPreview | null;
  limits?: LocalRewindList['limits'];
  turnIndex?: number;
  mode?: LocalRewindMode;
  onModeChange?: (mode: LocalRewindMode) => void;
}) {
  const conflicts = preview?.conflicts ?? [];
  const failed = preview?.failed ?? [];
  const nothing = preview !== null
    && preview.restore.length === 0 && preview.remove.length === 0
    && conflicts.length === 0 && failed.length === 0;
  return (
    <span className="block space-y-3">
      <span className="block">
        {turnIndex === undefined
          ? t('chat.rewind.desc_checkpoint')
          : t('chat.rewind.desc_turn')}
      </span>
      {turnIndex !== undefined && onModeChange && (
        <span className="flex flex-wrap gap-3">
          {(['both', 'code', 'conversation'] as const).map((option) => (
            <label key={option} className="inline-flex items-center gap-1.5">
              <input
                type="radio"
                name="rewind-mode"
                checked={(mode ?? 'both') === option}
                onChange={() => onModeChange(option)}
              />
              {t(`chat.rewind.mode_${option}`)}
            </label>
          ))}
        </span>
      )}
      {preview === null && (
        <span className="block">{t('chat.rewind.loading')}</span>
      )}
      {preview !== null && (
        <>
          <FileList label={t('chat.rewind.restore')} files={preview.restore} />
          <FileList label={t('chat.rewind.remove')} files={preview.remove} />
          <FileList label={t('chat.rewind.skipped')} files={preview.skipped} />
          {failed.length > 0 && (
            <div>
              <p className="font-medium text-status-warning">
                {t('chat.rewind.failed_files')} ({failed.length})
              </p>
              <ul className="mt-1 max-h-32 overflow-y-auto text-xs">
                {failed.map((entry) => (
                  <li key={`${entry.file}:${entry.reason}`}>
                    <span className="font-mono">{entry.file}</span>
                    {' — '}{entry.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <FileList label={t('chat.rewind.conflicts')} files={conflicts} />
          {nothing && (
            <span className="block">{t('chat.rewind.nothing')}</span>
          )}
          {conflicts.length > 0 && (
            <span className="block text-status-warning">
              {t('chat.rewind.conflict_hint')}
            </span>
          )}
          {preview.warnings.map((warning) => (
            <span key={warning} className="block text-status-warning">
              {warning}
            </span>
          ))}
          <span className="block">
            {t('chat.rewind.counts', {
              restored: preview.counts.restored,
              skipped: preview.counts.skipped,
              failed: preview.counts.failed,
            })}
          </span>
        </>
      )}
      <span className="block">{t('chat.rewind.outside_kept')}</span>
      {limits && (
        <span className="block">
          {t('chat.rewind.limits', {
            fileMb: Math.round(limits.maxFileBytes / 1024 / 1024),
            files: limits.maxFilesPerChange,
            checkpoints: limits.maxCheckpointsRetained,
            days: limits.retentionDays,
          })}
        </span>
      )}
    </span>
  );
}

export function RewindDialog({ open, onOpenChange, t, preview, limits,
  turnIndex, mode, onModeChange, busy, error, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: Translate;
  preview: LocalRewindPreview | null;
  limits?: LocalRewindList['limits'];
  /** Present for a turn rewind; absent for a single diff-card revert. */
  turnIndex?: number;
  mode?: LocalRewindMode;
  onModeChange?: (mode: LocalRewindMode) => void;
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
}) {
  const conflicts = preview?.conflicts ?? [];
  // Conversation-only restore touches no files, so conflicts do not block it.
  const blocked = conflicts.length > 0 && mode !== 'conversation';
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
          t={t} preview={preview} limits={limits} turnIndex={turnIndex}
          mode={mode} onModeChange={onModeChange} />
      )}
      cancelLabel={t('common.cancel')}
      confirmLabel={busy ? t('chat.rewind.applying') : t('chat.rewind.confirm')}
      onConfirm={preview !== null && !blocked ? onConfirm : undefined}
      busy={busy}
      error={error}
    />
  );
}
