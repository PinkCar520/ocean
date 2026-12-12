import { expect, it } from 'vitest';
import { startExecutionProgress, activeElapsed, pauseExecutionProgress, observeExecutionProgress, observeExecutionToolResult, executionStatusDetails, fitExecutionStatus } from './executionProgress.js';
import { createMessageView, acceptTranscript, applyContentStreamEvent } from './messageView.js';
import { stringWidth } from '../markdown/format.js';

it('counts only numeric progress, replaces current estimate with reported usage, and preserves totals across receipts', () => {
  let view = { ...createMessageView([]), executionProgress: startExecutionProgress(0) };
  const apply = (event: Parameters<typeof applyContentStreamEvent>[1], now: number) => { view = applyContentStreamEvent(view, event, now) as typeof view; };
  apply({ type: 'request-start' }, 0);
  apply({ type: 'block-start', kind: 'thinking', id: 'r' }, 100);
  apply({ type: 'block-delta', kind: 'thinking', id: 'r', length: 80 }, 1000);
  expect(view.executionProgress.requestChars).toBe(80);
  expect(view.streamingText).toBe('');
  apply({ type: 'block-stop', kind: 'thinking', id: 'r' }, 2100);
  expect(view.executionProgress.thought?.duration).toBe(2000);
  apply({ type: 'request-end', outputTokens: 37 }, 2200);
  expect(view.executionProgress.completedTokens).toBe(37);
  expect(view.executionProgress.requestChars).toBe(0);
  view = acceptTranscript(view, []) as typeof view;
  apply({ type: 'request-start' }, 3000);
  apply({ type: 'block-start', kind: 'text', id: 'x' }, 3100);
  apply({ type: 'block-delta', kind: 'text', id: 'x', text: 'more', length: 4 }, 3200);
  expect(executionStatusDetails(view.executionProgress, 'thinking', 31_000, false).details).toContain('↓ ~38 tokens');
  apply({ type: 'block-stop', kind: 'text', id: 'x' }, 3300);
  apply({ type: 'request-end', outputTokens: 9 }, 3400);
  expect(executionStatusDetails(view.executionProgress, 'tool-use', 31_000, true).details).toContain('↓ 46 tokens');
  expect(JSON.stringify(view.executionProgress)).not.toContain('more');
});

it('freezes approval time, resets waiting after resume, and never treats active tools as stalled', () => {
  let progress = startExecutionProgress(100);
  progress = pauseExecutionProgress(progress, true, 1100);
  expect(activeElapsed(progress, 21_100)).toBe(1000);
  expect(executionStatusDetails(progress, 'thinking', 21_100, false).stalled).toBe(false);
  progress = pauseExecutionProgress(progress, false, 21_100);
  expect(activeElapsed(progress, 22_100)).toBe(2000);
  expect(executionStatusDetails(progress, 'requesting', 24_099, false).stalled).toBe(false);
  expect(executionStatusDetails(progress, 'requesting', 24_101, false).stalled).toBe(true);
  expect(executionStatusDetails(progress, 'requesting', 24_101, true).stalled).toBe(false);
  progress = observeExecutionProgress(progress, { type: 'request-start' }, 24_101)!;
  expect(executionStatusDetails(progress, 'requesting', 24_102, false).stalled).toBe(false);
});

it('uses actual successful task receipts and fits one row without leaking terminal controls', () => {
  let progress = startExecutionProgress(0, { tasks: [{ status: 'doing', subject: 'Initial task' }] });
  expect(progress.task).toBe('Initial task');
  progress = observeExecutionToolResult(progress, 'task_plan', { error: 'refused' }, 100)!;
  expect(progress.task).toBe('Initial task');
  progress = observeExecutionToolResult(progress, 'task_plan', { tasks: [{ status: 'doing', activeForm: '检查源码\n\x1b[31m中文' }] }, 200)!;
  expect(progress.task).not.toMatch(/[\n\x1b]/);
  for (const columns of [20, 40, 80, 120]) {
    const row = fitExecutionStatus('Running tools...', ['42s', '↓ ~1,000 tokens'], progress.task, columns);
    expect(stringWidth('⠋ ' + row.label + row.suffix)).toBeLessThanOrEqual(columns);
    if (columns >= 80) expect(row.suffix).toContain('检查源码');
  }
  progress = observeExecutionToolResult(progress, 'task_plan', { tasks: [] }, 300)!;
  expect(progress.task).toBeUndefined();
});
