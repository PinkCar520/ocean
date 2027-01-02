import { describe, expect, it } from 'vitest';
import {
  approvalTitleKey, foldCdPrefix, isApprovalRefusal, parseHardDenial,
  presentToolCall, shellWrittenFiles, toolErrorKey,
} from './approval-presentation';
import { describeToolPart, groupToolParts, mergeToolRuns, summarizeToolActivity } from './tool-activity';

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

  it('names the real denial category instead of blaming a rule', () => {
    const coded = (notice: string) =>
      `Tool invocation denied by policy [ocean-denial:${notice}]. `
      + 'Respect this restriction; do not retry.';
    expect(parseHardDenial(coded('credential-denied'))?.notice)
      .toBe('credential-denied');
    expect(toolErrorKey(coded('credential-denied')))
      .toBe('chat.tool_activity.error_denied_credential');
    expect(toolErrorKey(coded('outside-workspace-denied')))
      .toBe('chat.tool_activity.error_denied_outside_workspace');
    expect(toolErrorKey(coded('rule-denied')))
      .toBe('chat.tool_activity.error_hard_denied');
    expect(isApprovalRefusal(coded('protected-denied'))).toBe(false);
  });

  it('maps approval refusals to human errors with a re-approve path', () => {
    const error = 'Permission update did not authorize this tool; retry with a fresh approval';
    expect(isApprovalRefusal(error)).toBe(true);
    expect(toolErrorKey(error)).toBe('chat.tool_activity.error_needs_approval');
    expect(toolErrorKey('Permission denied by user. User feedback: no'))
      .toBe('chat.tool_activity.error_denied_by_user');
  });
});

describe('command title, cd folding and shell deliverables', () => {
  it('carries the human description as title, one line and bounded', () => {
    const call = presentToolCall('bash', {
      command: 'npm test', description: '  运行\n单元测试  ',
    });
    expect(call.description).toBe('运行 单元测试');
    expect(presentToolCall('bash', { command: 'ls' }).description).toBeUndefined();
    expect(presentToolCall('file_write', { path: 'a', description: 'x' }).description)
      .toBeUndefined();
  });

  it('folds literal cd prefixes and keeps dynamic commands as-is', () => {
    expect(foldCdPrefix('cd /repo/ocean && npm test'))
      .toEqual({ display: 'npm test', cwd: '/repo/ocean' });
    expect(foldCdPrefix('cd "/my repo" && cd sub; ls'))
      .toEqual({ display: 'ls', cwd: 'sub' });
    expect(foldCdPrefix('cd $HOME && ls').cwd).toBeUndefined();
    expect(foldCdPrefix('npm test').display).toBe('npm test');
    const call = presentToolCall('bash', { command: 'cd /repo && ls -la' });
    expect(call.displayCommand).toBe('ls -la');
    expect(call.foldedCwd).toBe('/repo');
    expect(call.command).toBe('cd /repo && ls -la');
  });

  it('extracts literal shell-written files, never dynamic targets', () => {
    expect(shellWrittenFiles('cat > .ocean/launch.json <<EOF\n{}\nEOF'))
      .toEqual(['launch.json']);
    expect(shellWrittenFiles('echo hi | tee -a logs/out.txt && cp a.txt dist/b.txt'))
      .toEqual(['out.txt', 'b.txt']);
    expect(shellWrittenFiles('echo x > $OUT && ls > /dev/null')).toEqual([]);
    expect(shellWrittenFiles(undefined)).toEqual([]);
  });

  it('localizes every failure shape, unknown ones generically', () => {
    const cases: Array<[string, string]> = [
      ['Command cancelled', 'error_cancelled'],
      ['Command exited with code 1', 'error_exit_code'],
      ['Command output exceeded the 5 MiB buffer limit', 'error_output_limit'],
      ['EACCES: permission denied', 'error_permission'],
      ['EEXIST: file already exists', 'error_exists'],
      ['EISDIR: illegal operation on a directory', 'error_is_directory'],
      ['fetch failed: ECONNREFUSED', 'error_network'],
      ['429 Too Many Requests', 'error_rate_limit'],
      ['Invalid timeout_ms: use an integer', 'error_invalid'],
      ['something entirely unexpected happened', 'error_generic'],
    ];
    for (const [error, suffix] of cases) {
      expect(toolErrorKey(error)).toBe(`chat.tool_activity.${suffix}`);
    }
    expect(toolErrorKey(undefined)).toBe('chat.tool_activity.error_generic');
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
    // Refused before execution: not-run, counted as neither failure
    // nor success (docs/specs/composer-message-flow.md §8).
    expect(failed.status).toBe('not-run');
    expect(failed.errorText).toContain('deny:rm');
  });

  it('reports mixed outcomes and shell deliverables', () => {
    const infos = [
      describeToolPart({
        type: 'tool-invocation', toolName: 'bash', state: 'output-available',
        input: { command: 'mkdir -p .ocean && cat > .ocean/launch.json' },
        output: { ok: true },
      }),
      describeToolPart({
        type: 'tool-invocation', toolName: 'bash', state: 'output-error',
        input: { command: 'ls missing' },
        output: { error: 'Command exited with code 1' },
      }),
    ];
    const summary = summarizeToolActivity(infos);
    expect(summary.outcome).toBe('mixed');
    expect(summary.doneCount).toBe(1);
    expect(summary.failedCount).toBe(1);
    expect(summary.writtenFiles).toContain('launch.json');
    const allFailed = summarizeToolActivity([infos[1]]);
    expect(allFailed.outcome).toBe('failed');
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

describe('mergeToolRuns', () => {
  const isTool = (part: { type: string }) => part.type === 'tool-invocation';
  const isSilent = (part: { type: string; text?: string }) => part.type === 'reasoning'
    || (part.type === 'text' && !(part.text ?? '').trim());

  it('merges runs separated only by reasoning and empty text', () => {
    const parts = [
      { type: 'tool-invocation' },
      { type: 'reasoning', text: 'thinking' },
      { type: 'tool-invocation' },
      { type: 'text', text: '' },
      { type: 'tool-invocation' },
    ];
    const runs = mergeToolRuns(groupToolParts(parts, isTool), isSilent);
    expect(runs).toHaveLength(1);
    expect(runs[0].kind === 'tools' && runs[0].parts).toHaveLength(3);
  });

  it('keeps a real answer between runs', () => {
    const parts = [
      { type: 'tool-invocation' },
      { type: 'text', text: 'Here is the result.' },
      { type: 'tool-invocation' },
    ];
    const runs = mergeToolRuns(groupToolParts(parts, isTool), isSilent);
    expect(runs.map(run => run.kind)).toEqual(['tools', 'part', 'tools']);
  });

  it('drops a silent step that trails the last run', () => {
    const parts = [
      { type: 'tool-invocation' },
      { type: 'reasoning', text: 'done' },
    ];
    const runs = mergeToolRuns(groupToolParts(parts, isTool), isSilent);
    expect(runs).toHaveLength(1);
    expect(runs[0].kind).toBe('tools');
  });
});
