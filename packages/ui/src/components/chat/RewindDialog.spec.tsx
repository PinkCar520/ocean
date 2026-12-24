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
  maxCheckpointsRetained: 100,
  retentionDays: 30,
};

const previewBase = {
  conflictReasons: {}, skipped: [], failed: [],
  counts: { restored: 2, skipped: 0, failed: 0 },
  warnings: [], scopeNote: 'scope',
};

describe('RewindPreviewBody', () => {
  it('lists restore/remove, kept-outside statement and limits', () => {
    const html = renderToStaticMarkup(
      <RewindPreviewBody
        t={t}
        turnIndex={1}
        limits={limits}
        preview={{
          ...previewBase,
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
    expect(html).toContain('保留最近 100 个检查点、30 天');
    expect(html).toContain('分叉点');
  });

  it('states conflicts block the rewind', () => {
    const html = renderToStaticMarkup(
      <RewindPreviewBody
        t={t}
        preview={{
          ...previewBase,
          restore: [], remove: [], conflicts: ['src/a.ts'],
          checkpointIds: ['x'],
          counts: { restored: 0, skipped: 0, failed: 0 },
        }}
      />);
    expect(html).toContain('冲突文件');
    expect(html).toContain('本次回滚已阻止');
  });

  it('shows failed No-code-restore entries, warnings and counts', () => {
    const html = renderToStaticMarkup(
      <RewindPreviewBody
        t={t}
        turnIndex={0}
        mode="both"
        onModeChange={() => undefined}
        limits={limits}
        preview={{
          ...previewBase,
          restore: [], remove: [], conflicts: [], checkpointIds: [],
          skipped: ['src/done.ts'],
          failed: [{ file: 'src/gone.ts', reason: 'snapshot expired' }],
          counts: { restored: 0, skipped: 1, failed: 1 },
          warnings: ['shell changes are not captured'],
        }}
      />);
    expect(html).toContain('无法恢复（No code restore）');
    expect(html).toContain('src/gone.ts');
    expect(html).toContain('snapshot expired');
    expect(html).toContain('恢复 0 · 跳过 1 · 失败 1');
    expect(html).toContain('shell changes are not captured');
    expect(html).toContain('恢复代码和对话');
    expect(html).toContain('只恢复对话');
  });
});
