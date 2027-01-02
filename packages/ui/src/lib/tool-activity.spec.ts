import { describe, expect, it } from 'vitest';
import { describeToolPart, summarizeToolActivity, turnHasVisibleContent } from './tool-activity';

const part = (output: Record<string, unknown>) => ({
  type: 'tool-invocation', toolCallId: 'c1', toolName: 'bash',
  state: 'output-available', input: { command: 'ls' }, output,
});

describe('tool activity result marks', () => {
  it('warning stays done and never counts as failed', () => {
    const info = describeToolPart(part({ output: 'w', status: 'warning' }));
    expect(info.status).toBe('done');
    expect(info.warning).toBe(true);
    const summary = summarizeToolActivity([info]);
    expect(summary.failedCount).toBe(0);
    expect(summary.outcome).toBe('done');
  });

  it('zero-match search warning does not raise the icon', () => {
    const info = describeToolPart({
      ...part({ status: 'warning' }), toolName: 'grep',
      input: { pattern: 'x' },
    });
    expect(info.warning).toBeUndefined();
  });

  it('truncated boolean passes, non-boolean and bogus status do not', () => {
    expect(describeToolPart(part({ truncated: true })).truncated).toBe(true);
    const bogus = describeToolPart(part({ truncated: 'yes', status: 'bogus' }));
    expect(bogus.truncated).toBeUndefined();
    expect(bogus.warning).toBeUndefined();
  });
});

describe('turnHasVisibleContent', () => {
  it('counts a tool call from the moment it starts, not only once it finishes', () => {
    expect(turnHasVisibleContent([
      { type: 'tool-invocation', toolName: 'bash', state: 'call', input: { command: 'ls' } },
    ])).toBe(true);
  });

  it('yields to an approval card that is asking the user', () => {
    expect(turnHasVisibleContent([], { approvalPending: true })).toBe(true);
  });

  it('stays false before anything is visible', () => {
    expect(turnHasVisibleContent([])).toBe(false);
    expect(turnHasVisibleContent([{ type: 'text', text: '  ' }])).toBe(false);
  });
});

describe('not-run tool calls', () => {
  const call = (over: Record<string, unknown>) => describeToolPart({
    type: 'tool-invocation', toolName: 'bash',
    input: { command: 'rm x', description: '删除 x' }, ...over,
  });

  it('refusals and unexecuted calls are not-run, never failed or done', () => {
    expect(call({ state: 'output-denied' }).status).toBe('not-run');
    expect(call({ state: 'input-error' }).status).toBe('not-run');
    expect(call({
      state: 'output-error',
      output: { error: 'Permission denied by user' },
    }).status).toBe('not-run');
    expect(call({
      state: 'output-error',
      output: { error: 'approval required' },
    }).status).toBe('not-run');
    expect(call({
      state: 'output-error',
      output: { error: 'Command exited with code 1' },
    }).status).toBe('failed');
  });

  it('counts not-run separately and keeps the first failure', () => {
    const summary = summarizeToolActivity([
      call({ state: 'output-denied' }),
      call({
        state: 'output-error',
        output: { error: 'Command exited with code 1' },
      }),
      call({
        state: 'output-error', output: { error: 'ENOENT: no such file' },
      }),
    ]);
    expect(summary.failedCount).toBe(2);
    expect(summary.notRunCount).toBe(1);
    expect(summary.doneCount).toBe(0);
    expect(summary.outcome).toBe('failed');
    expect(summary.firstFailed?.errorText).toContain('exited with code');
  });

  it('a group where nothing ran is not-run, not done or failed', () => {
    const summary = summarizeToolActivity([
      call({ state: 'output-denied' }),
      call({ state: 'input-error' }),
    ]);
    expect(summary.outcome).toBe('not-run');
    expect(summary.failedCount).toBe(0);
    expect(summary.doneCount).toBe(0);
    expect(summary.notRunCount).toBe(2);
  });

  it('success plus refusal stays done with the refusal counted apart', () => {
    const summary = summarizeToolActivity([
      describeToolPart(part({ output: 'ok' })),
      call({ state: 'output-denied' }),
    ]);
    expect(summary.outcome).toBe('done');
    expect(summary.doneCount).toBe(1);
    expect(summary.notRunCount).toBe(1);
  });
});
