import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChangeSummaryCard } from './ChangeSummaryCard';
import zh from '../../locales/zh.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, v]) => text.replace(`{{${name}}}`, String(v)), value ?? key);
};

const editPart = (paths: string[]) => ({
  type: 'tool-invocation',
  toolCallId: 'c1',
  toolName: 'file_edit',
  state: 'output-available',
  input: { path: paths[0] },
  output: {
    ok: true,
    diff: {
      files: paths.map(path => ({
        path, status: 'modified', additions: 1, deletions: 1, hunks: [], truncated: false,
      })),
      totalAdditions: paths.length,
      totalDeletions: paths.length,
      truncated: false,
    },
  },
});

const render = (parts: unknown[]) => renderToStaticMarkup(
  <ChangeSummaryCard parts={parts} t={t} />);

describe('ChangeSummaryCard', () => {
  it('shows the turn total and the first three files, then offers the rest', () => {
    const html = render([editPart(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'])]);
    expect(html).toContain('已更改 5 个文件');
    expect(html).toContain('+5');
    expect(html).toContain('−5');
    expect(html).toContain('a.ts');
    expect(html).toContain('c.ts');
    expect(html).not.toContain('d.ts');
    expect(html).toContain('再显示 2 个');
  });

  it('renders nothing when the turn changed no file', () => {
    expect(render([{ type: 'text', text: 'done' }])).toBe('');
  });
});
