import { useState } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { cn } from '../../lib/utils';

/** The wait before anything is visible: one line, gone as soon as the model
 *  writes text, runs a tool or starts reasoning. */
export function ThinkingIndicator({ t }: { t: any }) {
  return (
    <div data-thinking className="my-1 flex items-center gap-1.5 text-[13px] text-muted-foreground">
      <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
      <span className="truncate">{t('chat.thinking')}</span>
    </div>
  );
}

/**
 * Whether the reasoning part at `index` is the segment still being
 * written. A turn streaming as a whole does not make every reasoning
 * stretch in it current: once text, a tool call or a later reasoning
 * stretch follows, this segment has ended and reads as finished
 * thinking (docs/specs/composer-message-flow.md §8).
 */
export function isActiveReasoningPart(
  parts: readonly any[], index: number, turnStreaming: boolean,
): boolean {
  if (!turnStreaming) return false;
  const part = parts[index];
  if (!part || part.type !== 'reasoning') return false;
  if (part.state === 'done') return false;
  if (part.state === 'streaming') return true;
  return !parts.slice(index + 1).some((later) => {
    if (!later) return false;
    if (later.type === 'text' || later.type === 'reasoning') {
      return Boolean(String(later.text ?? '').trim());
    }
    return true;
  });
}

/**
 * One folded line for the model's reasoning: the transcript keeps the fact
 * that the model thought (and in what order) without spending the answer's
 * space on the text. The full reasoning is one click away, verbatim — it is
 * never split into pseudo-steps or cut mid-line.
 */
export function ReasoningBlock({
  text, isStreaming, t,
}: { text: string; isStreaming: boolean; t: any }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-reasoning className="my-1 w-full">
      <button
        type="button"
        aria-expanded={open}
        aria-label={t(open ? 'chat.tool_activity.collapse' : 'chat.tool_activity.expand')}
        onClick={() => setOpen(value => !value)}
        className="flex max-w-full items-center gap-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="truncate">
          {t(isStreaming && !open ? 'chat.thinking' : 'chat.reasoning')}
        </span>
        <ChevronRight className={cn(
          'size-3 shrink-0 text-muted-foreground/60 transition-transform',
          open && 'rotate-90',
        )} />
      </button>
      {open && (
        // Weaker than the answer on purpose: smaller, lighter, tighter
        // leading — reading the thinking should never be confusable with
        // reading the reply.
        <div className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-6 text-muted-foreground/80">
          {text}
        </div>
      )}
    </div>
  );
}
