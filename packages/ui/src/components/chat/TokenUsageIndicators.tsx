import { useEffect, useId, useRef, useState } from 'react';
import { CircleGauge, Database } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { CHAT_OVERLAY_SURFACE, OVERLAY_TITLE } from '../ui/overlay-styles';
import { UI_LAYER } from '../ui/layers';
import { cn } from '../../lib/utils';

export interface SessionTokenUsage {
  context: {
    promptTokens: number;
    estimatedTokens: number;
    contextWindow: number | null;
    breakdown?: { systemTokens: number; toolTokens: number; messageTokens: number };
  } | null;
  totals: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheTrackedInputTokens: number;
    unknownCalls: number;
    measuredCalls: number;
    estimatedCostUsd?: number;
    unknownCostCalls?: number;
  };
}

export function TokenUsageIndicators({ usage, t }: {
  usage: SessionTokenUsage | null;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  const [open, setOpen] = useState<'context' | 'total'>();
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(undefined);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const context = usage?.context;
  const totals = usage?.totals;
  const format = (tokens: number) => tokens.toLocaleString();
  const compact = (tokens: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(tokens);
  const percent = (ratio: number) => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 }).format(ratio);
  const ratio = context?.contextWindow ? context.estimatedTokens / context.contextWindow : undefined;
  const hasUsage = !!totals && totals.measuredCalls > 0;
  const total = totals ? totals.inputTokens + totals.outputTokens : 0;
  const hasCache = hasUsage && totals.cacheTrackedInputTokens === totals.inputTokens;
  const rate = hasCache && totals.inputTokens > 0 ? percent(totals.cacheReadTokens / totals.inputTokens) : '—';
  // Small session costs need more digits; unknown-cost calls are flagged,
  // never silently folded into the estimate.
  const cost = hasUsage && typeof totals.estimatedCostUsd === 'number'
    ? `$${totals.estimatedCostUsd < 0.01 ? totals.estimatedCostUsd.toFixed(6) : totals.estimatedCostUsd.toFixed(4)}`
      + ((totals.unknownCostCalls ?? 0) > 0 ? ` (${t('chat.meta.cost_partial')})` : '')
    : '—';
  const details = context?.breakdown && [
    ['system_tokens', context.breakdown.systemTokens],
    ['tool_tokens', context.breakdown.toolTokens],
    ['message_tokens', context.breakdown.messageTokens],
  ] as const;
  const rows = open === 'context'
    ? details?.map(([key, value]) => [key, `~${format(value)}`])
    : [
        ['cache_hit', rate],
        ['uncached_input', hasCache ? format(totals.inputTokens - totals.cacheReadTokens) : '—'],
        ['cache_read', hasCache ? format(totals.cacheReadTokens) : '—'],
        ['output_tokens', hasUsage ? format(totals.outputTokens) : '—'],
        ['estimated_cost', cost],
      ];

  return (
    <div ref={root} className="relative mt-2 flex flex-wrap items-center gap-2 px-2 text-xs text-muted-foreground">
      {(['total', 'context'] as const).map((kind) => {
        const Icon = kind === 'context' ? CircleGauge : Database;
        const label = t(kind === 'context' ? 'chat.meta.context_usage' : 'chat.meta.session_usage');
        const value = kind === 'context'
          ? ratio !== undefined ? percent(ratio) : context ? `~${compact(context.estimatedTokens)} tok` : '—'
          : hasUsage ? `${compact(total)} tok` : '—';

        return (
          <div key={kind} className="relative">
            <Tooltip delayDuration={250}>
              <TooltipTrigger asChild>
                <button type="button" aria-expanded={open === kind} aria-controls={open === kind ? id : undefined}
                  onClick={() => setOpen(open === kind ? undefined : kind)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-background px-2 py-1 hover:bg-muted focus-visible:outline focus-visible:outline-primary">
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  <span className="sr-only">{label}</span>
                  <span className="tabular-nums">{value}</span>
                </button>
              </TooltipTrigger>
              {open !== kind && (
                <TooltipContent side="top" variant="inverse">
                  {t(kind === 'context' ? 'chat.meta.show_context_usage' : 'chat.meta.show_session_usage')}
                </TooltipContent>
              )}
            </Tooltip>
            {open === kind && (
              <section id={id} aria-label={label} className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE, "absolute bottom-full left-0 mb-2 w-80 max-w-[calc(100vw-5rem)] border p-4 text-sm text-foreground")}>
                <div className={cn(OVERLAY_TITLE, "flex items-center justify-between gap-3 leading-5")}>
                  <span>{label}</span>
                  <span className="shrink-0 tabular-nums">{kind === 'context'
                    ? context ? `~${compact(context.estimatedTokens)}${context.contextWindow ? ` / ${compact(context.contextWindow)}` : ''}` : '—'
                    : hasUsage ? `${format(total)} tok` : '—'}</span>
                </div>
                {kind === 'context' && ratio !== undefined && (
                  <progress aria-label={label} max={1} value={Math.max(0, Math.min(1, ratio))}
                    className="mt-3 block h-2 w-full appearance-none overflow-hidden rounded-full border-0 bg-muted [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-primary" />
                )}
                {rows ? (
                  <dl className="mt-3 space-y-1 border-t border-border pt-2">
                    {rows.map(([key, value]) => (
                      <div key={key} className="flex min-h-7 items-center justify-between gap-3">
                        <dt className="text-muted-foreground">{t(`chat.meta.${key}`)}</dt>
                        <dd className="shrink-0 font-medium tabular-nums">{value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-2 text-muted-foreground">{t('chat.meta.breakdown_unavailable')}</p>
                )}
                {kind === 'total' && !!totals?.unknownCalls && (
                  <p className="mt-2 text-muted-foreground">{t('chat.meta.unknown_calls', { count: totals.unknownCalls })}</p>
                )}
              </section>
            )}
          </div>
        );
      })}
    </div>
  );
}
