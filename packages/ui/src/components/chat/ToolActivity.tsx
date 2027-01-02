import React, { useState } from 'react';
import {
  AlertTriangle, BookOpen, Check, ChevronRight, CircleSlash, Copy, Eye, FilePlus, GitBranch,
  Globe, Loader2, Pencil, Search, ShieldAlert, Sparkles, SquareTerminal, Wrench, X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { getFriendlyToolName } from '../../lib/chat-utils';
import {
  isApprovalRefusal, parseHardDenial,
} from '../../lib/approval-presentation';
import {
  describeToolPart, summarizeToolActivity, toolPartReasonKey,
  toolPartShortReasonKey, type ToolPartInfo,
} from '../../lib/tool-activity';
import { ToolInvocationRenderer } from './ToolInvocationRenderer';
import { diffCardFromToolResult } from '../../lib/diff-card';
import type { api } from '../../lib/api-client';

interface ToolActivityProps {
  parts: any[];
  t: any;
  getLocalizedName: any;
  isStreaming?: boolean;
  onOpenSidebar?: (content: string, fileName: string) => void;
  client?: typeof api;
  sendMessage: (msg: any) => Promise<void>;
  setPreviewAttachment: (attachment: any) => void;
  onExtract?: (data: { title: string; content: string; language: string }) => void;
  onRevertCheckpoint?: (checkpointId: string) => void;
  revertUnavailable?: boolean;
}

function fileList(files: string[]): string {
  return files.length <= 3 ? files.join('、') : `${files.slice(0, 3).join('、')}…`;
}

/** Human title for the folded summary: the call's own description, else
 *  the localized tool name and its target — never the raw command. */
function toolPartTitle(info: ToolPartInfo, t: any, getLocalizedName: any): string {
  if (info.presentation.description) return info.presentation.description;
  const name = getFriendlyToolName(info.part, t, getLocalizedName);
  const target = info.presentation.target;
  return target && !name.includes(target) ? `${name} ${target}` : name;
}

export function ToolActivity({
  parts, t, getLocalizedName, isStreaming, onOpenSidebar, client,
  sendMessage, setPreviewAttachment, onExtract, onRevertCheckpoint,
  revertUnavailable,
}: ToolActivityProps) {
  const [expanded, setExpanded] = useState(false);
  const infos = parts.map(describeToolPart);
  const summary = summarizeToolActivity(infos);
  const running = isStreaming ? summary.running : undefined;
  // A stored call with no result is unfinished, never done
  // (docs/specs/session-reliability.md §5).
  const unfinished = !isStreaming
    && infos.some((info) => info.status === 'running');
  const failed = summary.outcome === 'failed' && !running && !unfinished;
  const mixed = summary.outcome === 'mixed' && !running;
  const notRunOnly = summary.outcome === 'not-run' && !running && !unfinished;

  // Only the failure count is red; titles, reasons and successes keep
  // the summary's normal tone (DESIGN.md §4.4).
  const segments: Array<{ text: string; tone?: 'danger' | 'warning' }> = [];
  const push = (text: string, tone?: 'danger' | 'warning') => {
    segments.push({ text, tone });
  };
  if (running) {
    const { kind, target } = running.presentation;
    if (kind === 'edit' && target) push(t('chat.tool_activity.running_edit', { target }));
    else if (kind === 'write' && target) push(t('chat.tool_activity.running_write', { target }));
    else if (kind === 'read' && target) push(t('chat.tool_activity.running_read', { target }));
    else if (kind === 'command') {
      push(running.presentation.description
        ?? t('chat.tool_activity.running_command'));
    }
    else push(t('chat.tool_activity.running_generic'));
  }
  if (summary.editedFiles.length) {
    push(t('chat.tool_activity.edited', { files: fileList(summary.editedFiles) }));
  }
  if (summary.writtenFiles.length) {
    push(t('chat.tool_activity.written', { files: fileList(summary.writtenFiles) }));
  }
  if (summary.commandCount) {
    push(t('chat.tool_activity.commands', { count: summary.commandCount }));
  }
  if (summary.readCount) {
    push(t('chat.tool_activity.read', { count: summary.readCount }));
  }
  if (summary.searchCount) {
    push(t('chat.tool_activity.searches', { count: summary.searchCount }));
  }
  if (summary.otherCount) {
    push(t('chat.tool_activity.other', { count: summary.otherCount }));
  }
  if (!running && summary.failedCount > 0) {
    push(t('chat.tool_activity.failed_count', { count: summary.failedCount }),
      'danger');
    if (summary.doneCount === 0 && summary.firstFailed) {
      push(`${toolPartTitle(summary.firstFailed, t, getLocalizedName)} · ${
        t(toolPartShortReasonKey(summary.firstFailed))}`);
      if (summary.failedCount > 1) {
        push(t('chat.tool_activity.failed_rest',
          { count: summary.failedCount - 1 }), 'danger');
      }
    }
  }
  if (!running && summary.notRunCount > 0) {
    push(t('chat.tool_activity.not_run_count', { count: summary.notRunCount }));
  }
  if (unfinished) {
    push(t('chat.tool_activity.status_unfinished'), 'warning');
  }
  if (segments.length === 0) {
    push(t('chat.tool_activity.status_done'));
  }
  const delta = summary.additions > 0 || summary.deletions > 0
    ? `+${summary.additions} −${summary.deletions}` : undefined;

  return (
    <div data-tool-activity className="my-2 w-full">
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={t(expanded
          ? 'chat.tool_activity.collapse' : 'chat.tool_activity.expand')}
        onClick={() => setExpanded(open => !open)}
        className="flex max-w-full items-center gap-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="truncate">
          {segments.map((segment, index) => (
            <React.Fragment key={index}>
              {index > 0 && '，'}
              <span className={cn(
                segment.tone === 'danger' && 'text-destructive',
                segment.tone === 'warning' && 'text-status-warning',
              )}>
                {segment.text}
              </span>
            </React.Fragment>
          ))}
        </span>
        {delta && (
          <span className="shrink-0 font-mono text-xs">
            <span className="text-status-success">+{summary.additions}</span>{' '}
            <span className="text-destructive">−{summary.deletions}</span>
          </span>
        )}
        {/* One mark per run, on the right: a finished run needs no icon (the
            chevron keeps the expand affordance), while running/failed/warning
            replace it so the state is never invisible. */}
        {running ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
        ) : failed ? (
          <X className="size-3.5 shrink-0 text-destructive" strokeWidth={3} />
        ) : mixed || unfinished ? (
          <AlertTriangle className="size-3.5 shrink-0 text-status-warning" />
        ) : notRunOnly ? (
          <CircleSlash className="size-3.5 shrink-0 text-muted-foreground/70" />
        ) : (
          <ChevronRight className={cn(
            'size-3.5 shrink-0 text-muted-foreground/50 transition-transform',
            expanded && 'rotate-90',
          )} />
        )}
      </button>

      {expanded && (
        <div className="mt-3 flex flex-col divide-y divide-border/40 border-l-2 border-border/40 pl-4">
          {infos.map((info, index) => (
            <div key={info.part.toolCallId ?? index} className="py-2 first:pt-0 last:pb-0">
              <ToolActivityRow
                info={info}
                t={t}
                getLocalizedName={getLocalizedName}
                onOpenSidebar={onOpenSidebar}
                client={client}
                sendMessage={sendMessage}
                setPreviewAttachment={setPreviewAttachment}
                onExtract={onExtract}
                onRevertCheckpoint={onRevertCheckpoint}
                revertUnavailable={revertUnavailable}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** One mark per tool family, left of the row title: the kind is readable at a
 *  glance, so the row does not have to be read word by word. */
const TOOL_KIND_ICONS = {
  command: SquareTerminal,
  edit: Pencil,
  write: FilePlus,
  read: BookOpen,
  search: Search,
  git: GitBranch,
  web: Globe,
  skill: Sparkles,
  preview: Eye,
  other: Wrench,
};

export function ToolActivityRow({
  info, t, getLocalizedName, onOpenSidebar, client, sendMessage,
  setPreviewAttachment, onExtract, onRevertCheckpoint, revertUnavailable,
}: {
  info: ToolPartInfo;
  t: any;
  getLocalizedName: any;
  onOpenSidebar?: (content: string, fileName: string) => void;
  client?: typeof api;
  sendMessage: (msg: any) => Promise<void>;
  setPreviewAttachment: (attachment: any) => void;
  onExtract?: (data: { title: string; content: string; language: string }) => void;
  onRevertCheckpoint?: (checkpointId: string) => void;
  revertUnavailable?: boolean;
}) {
  const { presentation, status, errorText } = info;
  const RowIcon = TOOL_KIND_ICONS[presentation.kind] ?? Wrench;
  const label = presentation.description
    ?? presentation.displayCommand ?? presentation.command
    ?? presentation.path ?? presentation.url ?? presentation.query
      ?? getFriendlyToolName(info.part, t, getLocalizedName);
  const hardDenial = parseHardDenial(errorText);
  const errorKey = toolPartReasonKey(info);
  const skillContent = info.toolName === 'activate_skill'
    && info.result && typeof info.result === 'object'
    ? (info.result as { skill_content?: unknown }).skill_content : undefined;
  // Only a real command line opens the `$` block. A path or a search pattern
  // is already the row title, and putting it here reads as if the path itself
  // had been executed.
  const detailCommand = presentation.command;
  const diffCard = diffCardFromToolResult(info.toolName, info.result);
  const outputText = (() => {
    const result = info.result;
    if (typeof result === 'string') return result;
    if (!result || typeof result !== 'object') return undefined;
    const record = result as Record<string, unknown>;
    // Host results arrive wrapped (`{ type: 'text', value }`) while cloud
    // parts carry the text inline, so both shapes have to be readable here.
    const value = record.value ?? record.content ?? record.output
      ?? record.text ?? record.stdout;
    if (typeof value === 'string' && value.trim()) return value;
    return undefined;
  })();
  const hasDetail = Boolean(detailCommand || outputText || info.truncated || diffCard);
  const [rowOpen, setRowOpen] = useState(false);
  const [copied, setCopied] = useState<'command' | 'output' | null>(null);
  const copyDetail = async (text: string, which: 'command' | 'output') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // No clipboard permission: the text stays selectable in the block.
    }
  };

  return (
    <div className="min-w-0">
      <div className="group/row flex items-center gap-2">
        <RowIcon className="size-3.5 shrink-0 text-muted-foreground/60" strokeWidth={1.8} aria-hidden="true" />
        <span
          className={cn('min-w-0 flex-1 truncate text-xs text-foreground/90',
            !presentation.description && 'font-mono')}
        >
          {hasDetail ? (
            <button
              type="button"
              aria-expanded={rowOpen}
              aria-label={t(rowOpen
                ? 'chat.tool_activity.collapse' : 'chat.tool_activity.expand')}
              onClick={() => setRowOpen(open => !open)}
              className="flex w-full items-center gap-1 text-left transition-colors hover:text-foreground"
            >
              <span className="min-w-0 truncate">{label}</span>
              {/* The chevron sits right after the title, not at the row's far
                  edge: it belongs to the sentence it opens. */}
              <ChevronRight className={cn(
                'size-3 shrink-0 text-muted-foreground/60 transition-all',
                rowOpen ? 'rotate-90 opacity-100' : 'opacity-0 group-hover/row:opacity-100',
              )} />
            </button>
          ) : label}
        </span>
        {/* Status is an icon at the row's end, not a word: the label leads and
            the state reads at a glance without adding another glyph column. */}
        {/* Done draws no mark at all: a finished row is the normal case, and a
            column of ticks competes with the tool names it sits beside. */}
        {status === 'running' ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
        ) : status === 'failed' ? (
          <X className="size-3.5 shrink-0 text-destructive" strokeWidth={3} />
        ) : status === 'not-run' ? (
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {t('chat.tool_activity.status_not_run')}
          </span>
        ) : info.warning ? (
          <AlertTriangle className="size-3.5 shrink-0 text-status-warning" />
        ) : null}
        {/* The word is gone from the row, so keep it for screen readers. */}
        <span className="sr-only">{t(info.warning && status === 'done'
          ? 'chat.tool_activity.status_warning'
          : status === 'not-run'
            ? 'chat.tool_activity.status_not_run'
            : `chat.tool_activity.status_${status}`)}</span>
        {typeof skillContent === 'string' && onOpenSidebar && (
          <button
            type="button"
            onClick={() => onOpenSidebar(
              skillContent,
              `${presentation.target ?? 'Skill'}.md`,
            )}
            className="shrink-0 text-xs text-primary hover:underline"
          >
            {t('chat.tool_activity.details')}
          </button>
        )}
      </div>
      {hasDetail && rowOpen && (
        <div className="mt-2.5 space-y-2.5">
          {detailCommand && (
            <div className="group/code relative rounded-md border border-border/60 bg-muted/40">
              {/* Wrapped, not scrolled: the whole command stays readable as a
                  block, and the indented continuation lines keep it obvious
                  where one flag ends and the next begins. */}
              <pre className="whitespace-pre-wrap break-words py-3 pl-3 pr-10 font-mono text-[11px] leading-6 text-foreground/85">
                <span className="select-none text-muted-foreground/60">$ </span>
                {detailCommand}
              </pre>
              <button
                type="button"
                onClick={() => copyDetail(detailCommand, 'command')}
                aria-label={t(copied === 'command'
                  ? 'chat.tool_activity.copied' : 'chat.tool_activity.copy_command')}
                className="absolute right-1.5 top-1.5 rounded p-1 text-muted-foreground/70 transition-colors hover:bg-foreground/5 hover:text-foreground"
              >
                {copied === 'command'
                  ? <Check className="size-3.5" strokeWidth={2.5} />
                  : <Copy className="size-3.5" />}
              </button>
            </div>
          )}
          {outputText && (
            // Output is supporting evidence: page background, no frame, one
            // step lighter than the command, fading out instead of being cut.
            <div className="group/out relative">
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words pr-8 font-mono text-[11px] leading-6 text-muted-foreground [mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]">
                {outputText}
              </pre>
              <button
                type="button"
                onClick={() => copyDetail(outputText, 'output')}
                aria-label={t(copied === 'output'
                  ? 'chat.tool_activity.copied' : 'chat.tool_activity.copy_command')}
                className="absolute right-0 top-0 rounded p-1 text-muted-foreground/70 opacity-0 transition-opacity hover:text-foreground group-hover/out:opacity-100"
              >
                {copied === 'output'
                  ? <Check className="size-3.5" strokeWidth={2.5} />
                  : <Copy className="size-3.5" />}
              </button>
            </div>
          )}
          {info.truncated && (
            <p className="text-[11px] text-muted-foreground/80">
              {t('chat.tool_activity.truncated')}
            </p>
          )}
          {/* The diff card is the row's detail, not a permanent block: folded
              runs stay one line per call, and the change opens on demand. */}
          {diffCard && (
            <ToolInvocationRenderer
              part={info.part}
              t={t}
              getLocalizedName={getLocalizedName}
              sendMessage={sendMessage}
              setPreviewAttachment={setPreviewAttachment}
              onExtract={onExtract}
              client={client}
              onRevertCheckpoint={onRevertCheckpoint}
              revertUnavailable={revertUnavailable}
            />
          )}
        </div>
      )}
      {(status === 'failed' || status === 'not-run') && (
        <div className="mt-1 space-y-1">
          <p className={cn('flex items-start gap-1.5 text-xs',
            status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
            {hardDenial && <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />}
            <span>
              {hardDenial?.ruleId
                  && (!hardDenial.notice || hardDenial.notice === 'rule-denied')
                ? t('chat.tool_activity.error_hard_denied_rule', { rule: hardDenial.ruleId })
                : t(errorKey)}
            </span>
          </p>
          {errorText && (
            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {t('chat.tool_activity.details')}
              </summary>
              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-[11px] text-muted-foreground">
                {errorText}
              </pre>
            </details>
          )}
          {!hardDenial && (isApprovalRefusal(errorText)
            || info.part?.state === 'output-denied') && (
            <button
              type="button"
              title={t('chat.tool_activity.reapprove_hint')}
              onClick={() => void sendMessage({
                content: t('chat.tool_activity.reapprove_message'),
                role: 'user',
              })}
              className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
            >
              {t('chat.tool_activity.reapprove')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
