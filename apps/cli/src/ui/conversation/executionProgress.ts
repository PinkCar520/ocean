import type { ContentStreamEvent, StreamMode } from '../../llm/contentStream.js';
import { sanitizeTerminalText } from './ToolCallDisplay.js';
import { stringWidth } from '../markdown/format.js';

/** UI-only projection of the existing run, stream and task receipts. Never
 * persisted, never an execution authority, never contains hidden reasoning. */
export interface ExecutionProgress {
  startedAt: number;
  pausedAt?: number;
  pausedMs: number;
  lastActivityAt: number;
  requestChars: number;
  completedTokens: number;
  estimatedCompleted: boolean;
  thinkingSince?: number;
  thought?: { duration: number; endedAt: number };
  task?: string;
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const estimate = (chars: number) => Math.ceil(chars / 4);
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function currentExecutionTask(value: unknown): string | undefined {
  const plan = record(value);
  if (plan.error) return undefined;
  // Tool receipt: tasks[] view. Stored session state: todo.steps[].
  const items = Array.isArray(plan.tasks) ? plan.tasks.map(record)
    : Array.isArray(record(plan.todo).steps) ? (record(plan.todo).steps as unknown[]).map(record)
    : undefined;
  if (!items) return undefined;
  const task = items.find(item => item.status === 'doing' || item.status === 'in_progress');
  const title = task?.activeForm || task?.subject || task?.title;
  return typeof title === 'string' ? sanitizeTerminalText(title).replace(/[\r\n\t\u202a-\u202e\u2066-\u2069]/g, ' ').trim() || undefined : undefined;
}

export function startExecutionProgress(now: number, plan?: unknown): ExecutionProgress {
  return { startedAt: now, pausedMs: 0, lastActivityAt: 0, requestChars: 0, completedTokens: 0, estimatedCompleted: false, task: currentExecutionTask(plan) };
}

export function activeElapsed(progress: ExecutionProgress, now: number): number {
  return Math.max(0, (progress.pausedAt ?? now) - progress.startedAt - progress.pausedMs);
}

export function pauseExecutionProgress(progress: ExecutionProgress, paused: boolean, now: number): ExecutionProgress {
  if (paused) return progress.pausedAt === undefined ? { ...progress, pausedAt: now } : progress;
  if (progress.pausedAt === undefined) return progress;
  const next = { ...progress, pausedMs: progress.pausedMs + Math.max(0, now - progress.pausedAt), pausedAt: undefined };
  return { ...next, lastActivityAt: activeElapsed(next, now) };
}

export function markExecutionActivity(progress: ExecutionProgress | undefined, now: number): ExecutionProgress | undefined {
  return progress && { ...progress, lastActivityAt: activeElapsed(progress, now) };
}

function finishThinking(progress: ExecutionProgress, now: number): ExecutionProgress {
  if (progress.thinkingSince === undefined) return progress;
  const elapsed = activeElapsed(progress, now);
  return { ...progress, thinkingSince: undefined, thought: { duration: Math.max(0, elapsed - progress.thinkingSince), endedAt: elapsed } };
}

export function observeExecutionProgress(progress: ExecutionProgress | undefined, event: ContentStreamEvent, now: number): ExecutionProgress | undefined {
  if (!progress) return undefined;
  const elapsed = activeElapsed(progress, now);
  if (event.type === 'block-delta') {
    const length = count(event.length) ? event.length : event.kind === 'text' ? event.text?.length ?? 0 : 0;
    if (!length) return progress;
    return { ...progress, lastActivityAt: elapsed, requestChars: progress.requestChars + length };
  }
  let next = { ...progress, lastActivityAt: elapsed };
  if (event.type === 'request-start') {
    // A retry starts a new request, not a second copy of the previous estimate.
    next = { ...finishThinking(next, now), requestChars: 0 };
  } else if (event.type === 'block-start' && event.kind === 'thinking') {
    next = { ...next, thinkingSince: next.thinkingSince ?? elapsed, thought: undefined };
  } else if (event.type === 'block-stop' && event.kind === 'thinking') {
    next = finishThinking(next, now);
  } else if (event.type === 'request-end') {
    const reported = event.outputTokens;
    const exact = count(reported);
    const tokens = exact ? reported : estimate(next.requestChars);
    next = { ...finishThinking(next, now), completedTokens: next.completedTokens + tokens, requestChars: 0,
      estimatedCompleted: next.estimatedCompleted || (!exact && tokens > 0) };
  }
  return next;
}

export function observeExecutionToolResult(progress: ExecutionProgress | undefined, name: string, result: unknown, now: number): ExecutionProgress | undefined {
  const next = markExecutionActivity(progress, now);
  if (!next || name !== 'task_plan') return next;
  const plan = record(result);
  // Failed or malformed tool receipts cannot change the task projection.
  if (plan.error || !Array.isArray(plan.tasks)) return next;
  return { ...next, task: currentExecutionTask(plan) };
}

export function formatExecutionDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + 'm ' + seconds % 60 + 's';
  return Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm';
}

export function executionStatusDetails(progress: ExecutionProgress | undefined, mode: StreamMode | undefined, now: number, hasActiveTools: boolean, displayedRequestTokens?: number) {
  if (!progress) return { stalled: false, details: [] as string[] };
  const elapsed = activeElapsed(progress, now);
  const waiting = mode === 'requesting' || mode === 'thinking' || mode === 'responding' || mode === 'tool-input';
  // Reference uses a 3s no-progress threshold, excluding active tool work.
  // This is feedback about waiting, not an error or a timeout decision.
  const stalled = waiting && !hasActiveTools && progress.pausedAt === undefined && elapsed - progress.lastActivityAt > 3000;
  const details: string[] = [];
  if (mode === 'thinking' && progress.thinkingSince !== undefined) details.push(formatExecutionDuration(elapsed - progress.thinkingSince));
  else if (progress.thought && elapsed - progress.thought.endedAt < 2000) details.push('thought for ' + Math.max(1, Math.round(progress.thought.duration / 1000)) + 's');
  if (elapsed >= 30_000) {
    details.push(formatExecutionDuration(elapsed));
    const tokens = progress.completedTokens + Math.min(estimate(progress.requestChars), displayedRequestTokens ?? estimate(progress.requestChars));
    if (tokens > 0) details.push('↓ ' + (progress.estimatedCompleted || progress.requestChars > 0 ? '~' : '') + tokens.toLocaleString('en-US') + ' tokens');
  }
  if (stalled) details.push('waiting for model');
  return { stalled, details, task: progress.task };
}

function clipColumns(value: string, width: number): string {
  if (stringWidth(value) <= width) return value;
  if (width <= 1) return width === 1 ? '…' : '';
  let result = '';
  for (const point of value) {
    if (stringWidth(result + point) > width - 1) break;
    result += point;
  }
  return result + '…';
}

/** Keep the status on a single row. Prefer the original interrupt hint and
 * timing data, then fit the current actual task into the remaining columns. */
export function fitExecutionStatus(label: string, details: readonly string[], task: string | undefined, columns: number): { label: string; suffix: string } {
  const width = Math.max(1, columns - 2); // original one-cell spinner and space
  const base = clipColumns(label, width);
  let suffix = '';
  const append = (value: string) => {
    const candidate = ' · ' + value;
    if (stringWidth(base + suffix + candidate) <= width) suffix += candidate;
  };
  append('Esc to interrupt');
  for (const detail of details) append(detail);
  if (task) {
    const room = width - stringWidth(base + suffix + ' · ');
    if (room >= 5) append(clipColumns(task, Math.min(room, 40)));
  }
  return { label: base, suffix };
}
