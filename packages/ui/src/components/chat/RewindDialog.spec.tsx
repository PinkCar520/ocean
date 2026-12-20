import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RewindPreviewBody } from './RewindDialog';
import zh from '../../locales/zh.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return typeof value === 'string'
    ? value.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''))
    : key;
};

const limits = {
  maxFileBytes: 2 * 1024 * 1024,
  maxFilesPerChange: 20,
  maxCheckpointBytes: 24 * 1024 * 1024,
  maxTurnsRetained: 200,
};

describe('RewindPreviewBody', () => {
  it('lists restore/remove, kept-outside statement and limits', () => {
    const html = renderToStaticMarkup(
      <RewindPreviewBody
        t={t}
        turnIndex={1}
        limits={limits}
        preview={{
          restore: ['src/a.ts'], remove: ['src/new.ts'],
          conflicts: [], checkpointIds: ['x'],
        }}
      />);
    expect(html).toContain('恢复文件 (1)');
    expect(html).toContain('src/a.ts');
    expect(html).toContain('删除文件');
    expect(html).toContain('src/new.ts');
    expect(html).toContain('快照之外的新文件');
    expect(html).toContain('不会被删除');
    expect(html).toContain('单个文件 2 MB');
    expect(html).toContain('保留最近 200 个回合');
    expect(html).toContain('分叉点');
  });

  it('states conflicts block the rewind', () => {
    const html = renderToStaticMarkup(
      <RewindPreviewBody
        t={t}
        preview={{
          restore: [], remove: [], conflicts: ['src/a.ts'],
          checkpointIds: ['x'],
        }}
      />);
    expect(html).toContain('冲突文件');
    expect(html).toContain('本次回滚已阻止');
  });
});
