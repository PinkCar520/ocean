import { describe, expect, it } from 'vitest';
import {
  approvalTitleKey, isApprovalRefusal, parseHardDenial, presentToolCall,
  toolErrorKey,
} from './approval-presentation';
import { describeToolPart, groupToolParts, summarizeToolActivity } from './tool-activity';

describe('approval presentation', () => {
  it('asks in human words with the file target, never the tool name', () => {
    const edit = presentToolCall('local_file_edit', {
      path: 'docs/README.md', old_string: 'a', new_string: 'b',
    });
    expect(edit.kind).toBe('edit');
    expect(edit.target).toBe('README.md');
    expect(approvalTitleKey(edit)).toBe('approval.ask.edit_target');
    expect(edit.edits).toHaveLength(1);
  });

  it('shows the command body and working directory for shell calls', () => {
    const call = presentToolCall('bash', { command: 'npm test', cwd: '/repo' });
    expect(call.kind).toBe('command');
    expect(call.command).toBe('npm test');
    expect(call.cwd).toBe('/repo');
    expect(approvalTitleKey(call)).toBe('approval.ask.command');
  });

  it('parses hard denials with their rule and offers no approval path', () => {
    const denial = parseHardDenial(
      'Permission Denied: bash (destructive command; deny:rm-rf; policy v3)');
    expect(denial?.ruleId).toBe('deny:rm-rf');
    expect(isApprovalRefusal('Permission Denied: bash (x)')).toBe(false);
    expect(toolErrorKey('Tool invocation denied by policy. Respect this restriction'))
      .toBe('chat.tool_activity.error_hard_denied');
  });

  it('maps approval refusals to human errors with a re-approve path', () => {
    const error = 'Permission update did not authorize this tool; retry with a fresh approval';
    expect(isApprovalRefusal(error)).toBe(true);
    expect(toolErrorKey(error)).toBe('chat.tool_activity.error_needs_approval');
    expect(toolErrorKey('Permission denied by user. User feedback: no'))
      .toBe('chat.tool_activity.error_denied_by_user');
  });
});

describe('tool activity summary', () => {
  it('summarizes a turn into edited files, commands and line delta', () => {
    const infos = [
      describeToolPart({
        type: 'tool-invocation', toolName: 'local_file_edit', state: 'output-available',
        input: { path: 'src/a.ts', old_string: 'x\ny', new_string: 'x\ny\nz' },
        output: { ok: true },
      }),
      describeToolPart({
        type: 'tool-invocation', toolName: 'bash', state: 'output-available',
        input: { command: 'npm test' }, output: { ok: true },
      }),
      describeToolPart({
        type: 'tool-invocation', toolName: 'bash', state: 'output-available',
        input: { command: 'npm run build' }, output: { ok: true },
      }),
    ];
    const summary = summarizeToolActivity(infos);
    expect(summary.editedFiles).toEqual(['a.ts']);
    expect(summary.commandCount).toBe(2);
    expect(summary.additions).toBe(3);
    expect(summary.deletions).toBe(2);
    expect(summary.failedCount).toBe(0);
  });

  it('keeps running and failed states distinct from done', () => {
    const running = describeToolPart({
      type: 'tool-invocation', toolName: 'local_file_edit', state: 'input-available',
      input: { path: 'README.md' },
    });
    expect(running.status).toBe('running');
    const failed = describeToolPart({
      type: 'tool-invocation', toolName: 'bash', state: 'output-error',
      input: { command: 'rm -rf /' },
      output: { error: 'Permission Denied: bash (blocked; deny:rm; policy v1)' },
    });
    expect(failed.status).toBe('failed');
    expect(failed.errorText).toContain('deny:rm');
  });

  it('groups only consecutive tool parts', () => {
    const parts = [
      { type: 'tool-invocation' }, { type: 'tool-invocation' },
      { type: 'text' }, { type: 'tool-invocation' },
    ];
    const groups = groupToolParts(parts, part => part.type === 'tool-invocation');
    expect(groups.map(group => group.kind)).toEqual(['tools', 'part', 'tools']);
    expect(groups[0].kind === 'tools' && groups[0].parts).toHaveLength(2);
  });
});
