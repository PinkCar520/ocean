import { useState } from 'react';
import { ChevronRight, FileDiff } from 'lucide-react';
import { cn } from '../../lib/utils';
import { summarizeTurnChanges } from '../../lib/change-summary';
import { baseName } from '../../lib/approval-presentation';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';

/** Rows shown before the list asks to grow. */
const VISIBLE_FILES = 3;

/**
 * One card at the end of a turn: what the turn changed, at a glance. The
 * per-call diff cards stay folded inside the tool rows, so this is the only
 * place the whole turn's files are read together.
 */
export function ChangeSummaryCard({
  parts, t, onOpenChanges,
}: { parts: any[]; t: any; onOpenChanges?: () => void }) {
  const [open, setOpen] = useState(false);
  const summary = summarizeTurnChanges(parts);
  if (summary.files.length === 0) return null;
  const shown = open ? summary.files : summary.files.slice(0, VISIBLE_FILES);
  const hidden = summary.files.length - shown.length;

  return (
    <div data-change-summary className="mt-3 overflow-hidden rounded-xl border border-border bg-card text-sm">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <FileDiff className="size-4 shrink-0 text-muted-foreground" />
        <span className="font-semibold">
          {t('chat.change_summary.changed', { count: summary.files.length })}
        </span>
        <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums">
          <span className="text-status-success">+{summary.totalAdditions}</span>
          {' '}
          <span className="text-status-danger">−{summary.totalDeletions}</span>
        </span>
      </div>
      <div className="divide-y divide-border/60 border-t border-border/60">
        {shown.map((file) => {
          const delta = (
            <span className="shrink-0 font-mono text-[11px] tabular-nums">
              <span className="text-status-success">+{file.additions}</span>
              {' '}
              <span className="text-status-danger">−{file.deletions}</span>
            </span>
          );
          if (!onOpenChanges) {
            return (
              <div key={file.path} className="flex items-center gap-2 px-3 py-2 font-mono text-[11px]">
                <span className="min-w-0 flex-1 truncate">{baseName(file.path)}</span>
                {delta}
              </div>
            );
          }
          return (
            <Tooltip key={file.path} delayDuration={300}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onOpenChanges}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left font-mono text-[11px] transition-colors hover:bg-muted/60"
                >
                  <span className="min-w-0 flex-1 truncate">{baseName(file.path)}</span>
                  {delta}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse" className="max-w-[360px]">
                <div className="truncate font-mono text-[11px]">{file.path}</div>
                <div className="text-[11px] text-white/60">
                  {t('chat.change_summary.open_hint')}
                </div>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      {summary.files.length > VISIBLE_FILES && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(value => !value)}
          className="flex w-full items-center gap-1 border-t border-border/60 px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
          {open
            ? t('chat.change_summary.less')
            : t('chat.change_summary.more', { count: hidden })}
        </button>
      )}
    </div>
  );
}
