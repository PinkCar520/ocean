import {
  baseName, callLineDelta, isApprovalRefusal, parseHardDenial,
  presentToolCall, shellWrittenFiles, toolErrorKey,
  type ToolPresentation,
} from './approval-presentation';

export type ToolPartStatus = 'running' | 'done' | 'failed' | 'not-run';

export interface ToolPartInfo {
  part: any;
  toolName: string;
  presentation: ToolPresentation;
  status: ToolPartStatus;
  /** The tool finished but flagged its own result (shell stderr, exit 0):
   *  still done, never counted as failed. */
  warning?: boolean;
  /** The tool cut its result list short (search/glob limit). */
  truncated?: boolean;
  errorText?: string;
  result: unknown;
}

export function toolPartName(part: any): string {
  const inner = part?.toolInvocation || part?.invocation || part;
  return inner?.toolName || part?.toolName
    || part?.type?.replace(/^tool-/, '') || 'unknown';
}

export function toolPartArgs(part: any): Record<string, unknown> | undefined {
  const inner = part?.toolInvocation || part?.invocation || part;
  let args = inner?.input ?? inner?.args ?? part?.input ?? part?.args;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return undefined; }
  }
  return args && typeof args === 'object' && !Array.isArray(args)
    ? args as Record<string, unknown> : undefined;
}

export function toolPartError(part: any): string | undefined {
  const result = part?.output ?? part?.result;
  if (typeof part?.errorText === 'string' && part.errorText) return part.errorText;
  if (result && typeof result === 'object'
      && typeof (result as { error?: unknown }).error === 'string'
      && (result as { error: string }).error) {
    return (result as { error: string }).error;
  }
  if (typeof result === 'string' && part?.state === 'output-error') return result;
  return undefined;
}

export function describeToolPart(part: any): ToolPartInfo {
  const toolName = toolPartName(part);
  const result = part?.output ?? part?.result;
  const errorText = toolPartError(part);
  // Refused or never entered execution: not a failure and not a success
  // (docs/specs/composer-message-flow.md §8). Only a call that ran and
  // then errored counts as failed.
  const notRun = part?.state === 'output-denied'
    || part?.state === 'input-error'
    || isApprovalRefusal(errorText)
    || parseHardDenial(errorText) !== null
    || /rejected by user|user rejected/i.test(errorText ?? '');
  const failed = !notRun && (part?.state === 'output-error'
    || errorText !== undefined);
  const completed = notRun || failed || part?.state === 'output-available'
    || part?.output !== undefined || part?.result !== undefined;
  const presentation = presentToolCall(toolName, toolPartArgs(part));
  const marks = result && typeof result === 'object'
    ? result as { status?: unknown; truncated?: unknown } : undefined;
  return {
    part, toolName, result, errorText,
    // Search/glob also self-report 'warning' for zero matches; that is an
    // empty result, not a warning worth an icon. Only shell stderr is.
    ...(marks?.status === 'warning'
      && presentation.kind === 'command'
      ? { warning: true } : {}),
    ...(marks?.truncated === true ? { truncated: true } : {}),
    presentation,
    status: notRun ? 'not-run' : failed ? 'failed' : completed ? 'done' : 'running',
  };
}

/** Localized reason line for a failed or not-run call. A denied or
 *  invalid call may carry no error text; its state names the reason. */
export function toolPartReasonKey(info: ToolPartInfo): string {
  if (info.errorText) return toolErrorKey(info.errorText);
  if (info.part?.state === 'output-denied') {
    return 'chat.tool_activity.error_denied_by_user';
  }
  if (info.part?.state === 'input-error') {
    return 'chat.tool_activity.error_invalid';
  }
  return toolErrorKey(undefined);
}

/** Short form of the reason, for the folded summary line. */
export function toolPartShortReasonKey(info: ToolPartInfo): string {
  return toolPartReasonKey(info).replace('.error_', '.error_short_');
}

export interface ToolActivitySummary {
  editedFiles: string[];
  writtenFiles: string[];
  readCount: number;
  commandCount: number;
  searchCount: number;
  otherCount: number;
  additions: number;
  deletions: number;
  failedCount: number;
  doneCount: number;
  notRunCount: number;
  /** First failed call, for the folded summary's title and short reason. */
  firstFailed?: ToolPartInfo;
  /** done: no failure; failed: failures and no success; mixed: both;
   *  not-run: nothing ran. Not-run calls count in none of these. */
  outcome: 'done' | 'failed' | 'mixed' | 'not-run';
  running?: ToolPartInfo;
}

export function summarizeToolActivity(infos: ToolPartInfo[]): ToolActivitySummary {
  const edited = new Set<string>();
  const written = new Set<string>();
  const summary: ToolActivitySummary = {
    editedFiles: [], writtenFiles: [], readCount: 0, commandCount: 0,
    searchCount: 0, otherCount: 0, additions: 0, deletions: 0,
    failedCount: 0, doneCount: 0, notRunCount: 0, outcome: 'done',
  };
  for (const info of infos) {
    if (info.status === 'running') summary.running = info;
    if (info.status === 'failed') {
      summary.failedCount += 1;
      summary.firstFailed ??= info;
    }
    if (info.status === 'not-run') summary.notRunCount += 1;
    const { kind, path, target } = info.presentation;
    if (info.status === 'done') {
      summary.doneCount += 1;
      if (kind === 'edit' && (path || target)) edited.add(baseName(path ?? target!));
      else if (kind === 'write' && (path || target)) written.add(baseName(path ?? target!));
      else if (kind === 'read') summary.readCount += 1;
      else if (kind === 'command') {
        summary.commandCount += 1;
        for (const file of shellWrittenFiles(info.presentation.command)) {
          written.add(file);
        }
      }
      else if (kind === 'search') summary.searchCount += 1;
      else summary.otherCount += 1;
      const delta = callLineDelta(info.presentation, info.result);
      summary.additions += delta.additions;
      summary.deletions += delta.deletions;
    }
  }
  summary.editedFiles = [...edited];
  summary.writtenFiles = [...written];
  summary.outcome = summary.failedCount > 0 && summary.doneCount > 0
    ? 'mixed'
    : summary.failedCount > 0 ? 'failed'
    : summary.doneCount > 0 ? 'done'
    : summary.notRunCount > 0 ? 'not-run' : 'done';
  return summary;
}

/** Group consecutive tool parts; text/reasoning parts break a group. */
export function groupToolParts<T>(
  parts: T[],
  isTool: (part: T) => boolean,
): Array<{ kind: 'tools'; parts: T[]; start: number } | { kind: 'part'; part: T; start: number }> {
  const groups: Array<{ kind: 'tools'; parts: T[]; start: number } | { kind: 'part'; part: T; start: number }> = [];
  parts.forEach((part, index) => {
    const last = groups[groups.length - 1];
    if (isTool(part) && last?.kind === 'tools') last.parts.push(part);
    else if (isTool(part)) groups.push({ kind: 'tools', parts: [part], start: index });
    else groups.push({ kind: 'part', part, start: index });
  });
  return groups;
}

/**
 * Join tool runs that only a step with no output separates: reasoning (shown
 * once above the answer) and empty text never reach the transcript, so they
 * must not split a run into one summary line per step.
 */
export function mergeToolRuns<T>(
  groups: Array<{ kind: 'tools'; parts: T[]; start: number } | { kind: 'part'; part: T; start: number }>,
  isSilent: (part: T) => boolean,
): Array<{ kind: 'tools'; parts: T[]; start: number } | { kind: 'part'; part: T; start: number }> {
  const merged: typeof groups = [];
  for (const group of groups) {
    if (group.kind === 'part') {
      if (isSilent(group.part)) continue;
      merged.push(group);
      continue;
    }
    const last = merged[merged.length - 1];
    if (last?.kind === 'tools') last.parts.push(...group.parts);
    else merged.push({ ...group, parts: [...group.parts] });
  }
  return merged;
}

/**
 * Whether a turn already shows something of its own — reasoning, a tool
 * call (running or finished), text, or a card asking the user to decide.
 * The wait indicator only belongs to the gap before any of these; letting
 * it overlap them puts "thinking" above a question that is already on
 * screen.
 */
export function turnHasVisibleContent(
  parts: any[],
  options: { reasoning?: string; approvalPending?: boolean } = {},
): boolean {
  if (options.reasoning?.trim() || options.approvalPending) return true;
  return (parts ?? []).some((part: any) => (
    part?.type === 'tool-invocation' || part?.toolName
    || String(part?.type ?? '').startsWith('tool-')
    || (part?.type === 'text' && String(part?.text ?? '').trim())
  ));
}
