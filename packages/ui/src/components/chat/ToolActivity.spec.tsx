import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToolActivity, ToolActivityRow } from './ToolActivity';
import { describeToolPart } from '../../lib/tool-activity';
import { diffCardFromToolResult } from '../../lib/diff-card';
import zh from '../../locales/zh.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, v]) => text.replace(`{{${name}}}`, String(v)), value ?? key);
};
const noop = async () => undefined;

/** A local edit call: no command, a path, and the diff card the host now
 *  carries for it. */
const editPart = (path: string) => ({
  type: 'tool-invocation',
  toolCallId: 'call-edit',
  toolName: 'file_edit',
  state: 'output-available',
  input: { path },
  output: {
    ok: true,
    diff: {
      files: [{
        path, status: 'modified', additions: 1, deletions: 2,
        hunks: [], truncated: false,
      }],
      totalAdditions: 1,
      totalDeletions: 2,
      truncated: false,
    },
  },
});

const bashPart = (command: string, output: string) => ({
  type: 'tool-invocation',
  toolCallId: 'call-bash',
  toolName: 'bash',
  state: 'output-available',
  input: { command },
  output: { ok: true, output },
});

function render(parts: unknown[]) {
  return renderToStaticMarkup(
    <ToolActivity
      parts={parts}
      t={t}
      getLocalizedName={(name: string) => name}
      sendMessage={noop}
      setPreviewAttachment={() => undefined}
    />,
  );
}

const card = () => diffCardFromToolResult('file_edit', editPart('/repo/README.md').output);

describe('ToolActivity folded run', () => {
  it('is one summary line: totals stay folded with the detail behind the row', () => {
    // The fixture must project to a real card, or the absences below prove nothing.
    expect(card()).not.toBeNull();
    const html = render([editPart('/repo/README.md')]);
    expect(html).toContain('已编辑 README.md');
    expect(html).toContain('+1');
    expect(html).toContain('−2');
    expect(html).toContain('aria-expanded="false"');
    // Neither the change card nor a command preview is drawn until the run opens.
    expect(html).not.toContain('个文件变更');
    expect(html).not.toContain(zh.chat.diff_card.revert);
    expect(html).not.toContain('$ ');
  });

  it('keeps command output out of the folded line', () => {
    const html = render([bashPart('echo hi', 'hi')]);
    expect(html).toContain('已运行 1 个命令');
    expect(html).not.toContain('echo hi');
    expect(html).not.toContain('hi\n');
  });
});

describe('ToolActivity failure summary', () => {
  const failedBash = (id: string, description: string, error: string) => ({
    type: 'tool-invocation', toolCallId: id, toolName: 'bash',
    state: 'output-error', input: { command: 'npm test', description },
    output: { error },
  });

  it('an all-failed group names the count, first title and short reason', () => {
    const html = render([
      failedBash('a', '运行测试', 'Command exited with code 1'),
      failedBash('b', '构建项目', 'ENOENT: no such file'),
    ]);
    expect(html).toContain('2 项失败');
    expect(html).toContain('运行测试');
    expect(html).toContain(zh.chat.tool_activity.error_short_exit_code);
    expect(html).toContain('等 1 项失败');
    // Only the failure counts are red; the title and reason are not.
    expect(html).toContain('text-destructive">2 项失败');
    expect(html).toContain('text-destructive">等 1 项失败');
    expect(html).not.toContain('text-destructive">运行测试');
    // The raw command never becomes the summary title.
    expect(html).not.toContain('npm test');
  });

  it('a single failure needs no remainder count', () => {
    const html = render([
      failedBash('a', '运行测试', 'Command exited with code 1'),
    ]);
    expect(html).toContain('1 项失败');
    expect(html).not.toContain('等 ');
  });

  it('refused calls read as not run and stay out of the failure count', () => {
    const html = render([
      {
        type: 'tool-invocation', toolCallId: 'a', toolName: 'bash',
        state: 'output-denied',
        input: { command: 'rm x', description: '删除 x' },
      },
      bashPart('echo hi', 'hi'),
    ]);
    expect(html).toContain('1 项未运行');
    expect(html).not.toContain('项失败');
    expect(html).toContain('已运行 1 个命令');
  });

  it('expanded rows list each call; not-run is written, success has no tick', () => {
    const row = (part: unknown) => renderToStaticMarkup(
      <ToolActivityRow
        info={describeToolPart(part)}
        t={t}
        getLocalizedName={(name: string) => name}
        sendMessage={noop}
        setPreviewAttachment={() => undefined}
      />,
    );
    const denied = row({
      type: 'tool-invocation', toolCallId: 'a', toolName: 'bash',
      state: 'output-denied',
      input: { command: 'rm x', description: '删除 x' },
    });
    expect(denied).toContain('删除 x');
    expect(denied).toContain(zh.chat.tool_activity.status_not_run);
    expect(denied).toContain(zh.chat.tool_activity.error_denied_by_user);
    const done = row(bashPart('echo hi', 'hi'));
    expect(done).not.toContain('lucide-check');
  });
});
