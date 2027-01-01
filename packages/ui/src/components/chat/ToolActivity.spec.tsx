import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToolActivity } from './ToolActivity';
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
