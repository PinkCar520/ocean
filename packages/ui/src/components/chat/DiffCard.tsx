'use client';

import React, { useCallback, useState } from 'react';
import {
  AlertTriangle, Check, ChevronDown, ChevronRight, FileDiff,
  FileMinus2, FilePlus2, FilePenLine, Files, Loader2, X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import type { api } from '../../lib/api-client';
import { DiffViewer } from '../DiffViewer';
import { globalToast } from '../GlobalToast';
import {
  canReviewDiff, diffFileLineCount, diffLanguageForPath, diffReviewPath,
  flattenDiffHunks, isDiffCardTruncated, isStatsOnlyFile, visibleDiffHunks,
  DIFF_CARD_FILE_LINE_LIMIT,
  type DiffCardData, type DiffFile, type DiffReviewDecision,
} from '../../lib/diff-card';

type Translate = (key: string, options?: Record<string, unknown>) => string;

export type DiffReviewState = 'idle' | 'submitting' | DiffReviewDecision;

const STATUS_ICON = {
  added: FilePlus2,
  modified: FilePenLine,
  deleted: FileMinus2,
  renamed: Files,
} as const;

function FileRow({ file, expanded, visibleLines, t, onToggle, onLoadMore, onRevert }: {
  file: DiffFile;
  expanded: boolean;
  visibleLines: number;
  t: Translate;
  onToggle: () => void;
  onLoadMore: () => void;
  onRevert?: (path: string) => void;
}) {
  const StatusIcon = STATUS_ICON[file.status];
  const statsOnly = isStatsOnlyFile(file);
  const expandable = !statsOnly && diffFileLineCount(file) > 0;
  const { hunks, remaining } = visibleDiffHunks(file, visibleLines);
  return (
    <div className="border-t border-border/60 first:border-t-0">
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          disabled={!expandable}
          aria-expanded={expandable ? expanded : undefined}
          aria-label={t(expanded ? 'chat.diff_card.collapse' : 'chat.diff_card.expand')}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
        >
          {expandable
            ? (expanded
              ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />)
            : <span className="size-3.5 shrink-0" />}
          <StatusIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate font-mono text-xs">
            {file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {t(`chat.diff_card.status.${file.status}`)}
          </span>
          {file.binary && (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {t('chat.diff_card.binary')}
            </span>
          )}
          {file.truncated && (
            <span className="shrink-0 text-[11px] text-status-warning">
              {t('chat.diff_card.truncated_file')}
            </span>
          )}
        </button>
        <span className="shrink-0 font-mono text-[11px] tabular-nums">
          <span className="text-status-success">+{file.additions}</span>
          {' '}
          <span className="text-status-danger">−{file.deletions}</span>
        </span>
        {onRevert && (
          <button
            type="button"
            onClick={() => onRevert(file.path)}
            className="shrink-0 rounded-md border border-border px-2 py-1 text-[11px] hover:bg-muted"
          >
            {t('chat.diff_card.revert')}
          </button>
        )}
      </div>
      {expanded && expandable && (
        <div className="px-3 pb-3">
          <DiffViewer
            fileName={file.path}
            language={diffLanguageForPath(file.path)}
            draft={false}
            diff={flattenDiffHunks(hunks)}
          />
          {remaining > 0 && (
            <button
              type="button"
              onClick={onLoadMore}
              className="mt-2 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
            >
              {t('chat.diff_card.load_more', { remaining })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Pure card face; the container below owns expansion and review state. */
export function DiffCardView({ card, t, expandedPaths, visibleLinesByPath,
  reviewState, onToggleFile, onLoadMore, onReview, onRevert,
  revertUnavailable }: {
  card: DiffCardData;
  t: Translate;
  expandedPaths: ReadonlySet<string>;
  visibleLinesByPath: Readonly<Record<string, number>>;
  reviewState: DiffReviewState;
  onToggleFile: (path: string) => void;
  onLoadMore: (path: string) => void;
  onReview?: (decision: DiffReviewDecision) => void;
  onRevert?: (path: string) => void;
  /** Cloud session: no local file surface, say so instead of faking it. */
  revertUnavailable?: boolean;
}) {
  const reviewable = canReviewDiff(card) && onReview !== undefined;
  const decided = reviewState === 'approved' || reviewState === 'rejected';
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-border bg-card text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <FileDiff className="size-4 text-muted-foreground" />
          {card.repositoryLabel ?? t('chat.diff_card.title')}
        </span>
        {card.baseRef && card.headRef && (
          <span className="font-mono text-[11px] text-muted-foreground">
            {card.baseRef} → {card.headRef}
          </span>
        )}
        <span className="text-[11px] text-muted-foreground">
          {t('chat.diff_card.files_changed', { count: card.files.length })}
        </span>
        <span className="ml-auto font-mono text-[11px] tabular-nums">
          <span className="text-status-success">+{card.totalAdditions}</span>
          {' '}
          <span className="text-status-danger">−{card.totalDeletions}</span>
        </span>
      </div>
      {card.proposal && (
        <p className="border-t border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
          {t('chat.cloud.proposal_note')}
        </p>
      )}
      {isDiffCardTruncated(card) && (
        <p className="flex items-center gap-1.5 border-t border-border/60 px-3 py-2 text-[11px] text-status-warning">
          <AlertTriangle className="size-3.5 shrink-0" />
          {t('chat.diff_card.truncated')}
        </p>
      )}
      <div>
        {card.files.map((file) => (
          <FileRow
            key={`${file.previousPath ?? ''}:${file.path}`}
            file={file}
            t={t}
            expanded={expandedPaths.has(file.path)}
            visibleLines={visibleLinesByPath[file.path] ?? DIFF_CARD_FILE_LINE_LIMIT}
            onToggle={() => onToggleFile(file.path)}
            onLoadMore={() => onLoadMore(file.path)}
            onRevert={onRevert}
          />
        ))}
      </div>
      {revertUnavailable && !onRevert && (
        <p className="border-t border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
          {t('chat.diff_card.revert_cloud_unavailable')}
        </p>
      )}
      {reviewable && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border/60 px-3 py-2.5">
          <button
            type="button"
            disabled={reviewState === 'submitting'}
            onClick={() => onReview('approved')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50',
              reviewState === 'approved'
                ? 'bg-primary text-primary-foreground'
                : 'border border-border hover:bg-muted',
            )}
          >
            {reviewState === 'submitting'
              ? <Loader2 className="size-3.5 animate-spin" />
              : <Check className="size-3.5" />}
            {reviewState === 'approved'
              ? t('chat.diff_card.approved')
              : t('chat.diff_card.approve')}
          </button>
          <button
            type="button"
            disabled={reviewState === 'submitting'}
            onClick={() => onReview('rejected')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50',
              reviewState === 'rejected'
                ? 'bg-primary text-primary-foreground'
                : 'border border-border hover:bg-muted',
            )}
          >
            <X className="size-3.5" />
            {reviewState === 'rejected'
              ? t('chat.diff_card.rejected')
              : t('chat.diff_card.reject')}
          </button>
          <span className="text-[11px] text-muted-foreground">
            {decided
              ? t('chat.diff_card.review_recorded')
              : t('chat.diff_card.review_hint')}
          </span>
        </div>
      )}
    </div>
  );
}

export interface DiffCardProps {
  card: DiffCardData;
  t: Translate;
  /** Transport for the review record; without it the card is display-only. */
  client?: typeof api;
  /** Local checkpoint revert (#5); opens the rewind confirm dialog. */
  onRevert?: (path: string) => void;
  revertUnavailable?: boolean;
}

/**
 * Diff 卡片：渲染一次工具调用的改动。批准/驳回是执行后的审阅记录
 * （写 CodeReview），不是工具权限，不阻塞 run；无 diffId 时只展示。
 */
export function DiffCard({ card, t, client, onRevert, revertUnavailable }: DiffCardProps) {
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(new Set());
  const [visibleLinesByPath, setVisibleLinesByPath] =
    useState<Readonly<Record<string, number>>>({});
  const [reviewState, setReviewState] = useState<DiffReviewState>('idle');

  const toggleFile = useCallback((path: string) => {
    setExpandedPaths((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const loadMore = useCallback((path: string) => {
    setVisibleLinesByPath((previous) => ({
      ...previous,
      [path]: (previous[path] ?? DIFF_CARD_FILE_LINE_LIMIT) + DIFF_CARD_FILE_LINE_LIMIT,
    }));
  }, []);

  const review = useCallback(async (decision: DiffReviewDecision) => {
    if (!client || !card.diffId) return;
    setReviewState('submitting');
    try {
      await client.post<unknown>(diffReviewPath(card.diffId), { status: decision });
      setReviewState(decision);
    } catch {
      setReviewState('idle');
      globalToast(t('chat.diff_card.review_failed'), 'error');
    }
  }, [client, card.diffId, t]);

  return (
    <DiffCardView
      card={card}
      t={t}
      expandedPaths={expandedPaths}
      visibleLinesByPath={visibleLinesByPath}
      reviewState={reviewState}
      onToggleFile={toggleFile}
      onLoadMore={loadMore}
      onReview={client && card.diffId ? (decision) => void review(decision) : undefined}
      onRevert={onRevert}
      revertUnavailable={revertUnavailable}
    />
  );
}
