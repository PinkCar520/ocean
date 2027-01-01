import React, { useState } from 'react';
import { AlertTriangle, ChevronRight, Loader2, ShieldAlert, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getFriendlyToolName } from '../../lib/chat-utils';
import {
  isApprovalRefusal, parseHardDenial, toolErrorKey,
} from '../../lib/approval-presentation';
import {
  describeToolPart, summarizeToolActivity, type ToolPartInfo,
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

  const segments: string[] = [];
  if (running) {
    const { kind, target } = running.presentation;
    if (kind === 'edit' && target) segments.push(t('chat.tool_activity.running_edit', { target }));
    else if (kind === 'write' && target) segments.push(t('chat.tool_activity.running_write', { target }));
    else if (kind === 'read' && target) segments.push(t('chat.tool_activity.running_read', { target }));
    else if (kind === 'command') {
      segments.push(running.presentation.description
        ?? t('chat.tool_activity.running_command'));
    }
    else segments.push(t('chat.tool_activity.running_generic'));
  }
  if (summary.editedFiles.length) {
    segments.push(t('chat.tool_activity.edited', { files: fileList(summary.editedFiles) }));
  }
  if (summary.writtenFiles.length) {
    segments.push(t('chat.tool_activity.written', { files: fileList(summary.writtenFiles) }));
  }
  if (summary.commandCount) {
    segments.push(t('chat.tool_activity.commands', { count: summary.commandCount }));
  }
  if (summary.readCount) {
    segments.push(t('chat.tool_activity.read', { count: summary.readCount }));
  }
  if (summary.searchCount) {
    segments.push(t('chat.tool_activity.searches', { count: summary.searchCount }));
  }
  if (summary.otherCount) {
    segments.push(t('chat.tool_activity.other', { count: summary.otherCount }));
  }
  if (mixed) {
    segments.push(t('chat.tool_activity.failed_count', { count: summary.failedCount }));
  }
  if (unfinished) {
    segments.push(t('chat.tool_activity.status_unfinished'));
  }
  if (segments.length === 0) {
    segments.push(failed
      ? t('chat.tool_activity.status_failed')
      : t('chat.tool_activity.status_done'));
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
        <span className={cn('truncate', failed && 'text-destructive',
          (mixed || unfinished) && 'text-status-warning')}>
          {segments.join('，')}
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
        ) : (
          <ChevronRight className={cn(
            'size-3.5 shrink-0 text-muted-foreground/50 transition-transform',
            expanded && 'rotate-90',
          )} />
        )}
      </button>

      {expanded && (
        <div className="ml-1 mt-2 flex flex-col gap-2 border-l-2 border-border/50 pl-3">
          {infos.map((info, index) => (
            <ToolActivityRow
              key={info.part.toolCallId ?? index}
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
          ))}
        </div>
      )}
    </div>
  );
}

function ToolActivityRow({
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
  const label = presentation.description
    ?? presentation.displayCommand ?? presentation.command
    ?? presentation.path ?? presentation.url ?? presentation.query
      ?? getFriendlyToolName(info.part, t, getLocalizedName);
  const commandLine = presentation.description
    ? presentation.displayCommand ?? presentation.command : undefined;
  const hardDenial = parseHardDenial(errorText);
  const errorKey = toolErrorKey(errorText);
  const skillContent = info.toolName === 'activate_skill'
    && info.result && typeof info.result === 'object'
    ? (info.result as { skill_content?: unknown }).skill_content : undefined;

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <span
          className={cn('min-w-0 flex-1 truncate text-xs text-foreground/90',
            !presentation.description && 'font-mono')}
          title={presentation.command ?? label}
        >
          {label}
          {commandLine && (
            <span className="ml-2 font-mono text-muted-foreground">{commandLine}</span>
          )}
          {presentation.foldedCwd && (
            <span className="ml-2 text-muted-foreground">
              {t('approval.working_directory')}: {presentation.foldedCwd}
            </span>
          )}
        </span>
        {/* Status is an icon at the row's end, not a word: the label leads and
            the state reads at a glance without adding another glyph column. */}
        {/* Done draws no mark at all: a finished row is the normal case, and a
            column of ticks competes with the tool names it sits beside. */}
        {status === 'running' ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
        ) : status === 'failed' ? (
          <X className="size-3.5 shrink-0 text-destructive" strokeWidth={3} />
        ) : null}
        {/* The word is gone from the row, so keep it for screen readers. */}
        <span className="sr-only">{t(`chat.tool_activity.status_${status}`)}</span>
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
      {status === 'failed' && (
        <div className="mt-1 space-y-1">
          <p className="flex items-start gap-1.5 text-xs text-destructive">
            {hardDenial && <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />}
            <span>
              {hardDenial?.ruleId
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
          {!hardDenial && isApprovalRefusal(errorText) && (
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
      {diffCardFromToolResult(info.toolName, info.result) && (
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
  );
}
