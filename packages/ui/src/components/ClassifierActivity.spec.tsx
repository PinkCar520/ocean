import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { ClassifierActivityView } from './ClassifierActivity';
import type { ClassifierEvent } from '../lib/classifier-activity';
import zh from '../locales/zh.json';

const t = (key: string) => key.split('.').reduce<unknown>(
  (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;

const event = (over: Partial<ClassifierEvent>): ClassifierEvent => ({
  id: 'a1', at: '2026-12-17T13:00:00Z', toolName: 'bash', outcome: 'block',
  shadow: false, lifeScene: false, reason: 'remote code execution', paused: false,
  consecutiveBlocks: 1, totalBlocks: 1, consecutiveNoVerdict: 0, ...over,
});

describe('ClassifierActivityView', () => {
  it('shows why an action was blocked, shadow label, and paused banner', () => {
    const html = renderToStaticMarkup(<ClassifierActivityView t={t} events={[
      event({ outcome: 'fallback-ask', paused: true, reason: 'paused after blocks' }),
      event({ id: 'a2', outcome: 'shadow-block', shadow: true }),
      event({ id: 'a3', outcome: 'allow', lifeScene: true, toolName: 'device_reminder_create' }),
    ]} />);
    expect(html).toContain('本会拦截');
    expect(html).toContain('remote code execution');
    expect(html).toContain('shadow（仅观察）');
    expect(html).toContain('Auto 已暂停');
    expect(html).toContain('生活场景');
  });
  it('renders load failure distinct from empty state', () => {
    const html = renderToStaticMarkup(<ClassifierActivityView t={t} events={[]} loadFailed />);
    expect(html).toContain('分类器动态加载失败');
    expect(html).not.toContain('暂无分类器审查记录');
  });
  it('renders empty state', () => {
    const html = renderToStaticMarkup(<ClassifierActivityView t={t} events={[]} />);
    expect(html).toContain('暂无分类器审查记录');
  });
});
