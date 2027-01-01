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
