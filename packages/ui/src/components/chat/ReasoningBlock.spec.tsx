import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReasoningBlock, ThinkingIndicator } from './ReasoningBlock';
import zh from '../../locales/zh.json';

const t = (key: string) => (key.split('.').reduce<unknown>(
  (node, part) => (node as Record<string, unknown>)?.[part], zh) as string) ?? key;

const text = '先看目录结构。\n\n再确认入口文件。';

describe('ReasoningBlock', () => {
  it('folds reasoning into one line and keeps its text out of the flow', () => {
    const html = renderToStaticMarkup(
      <ReasoningBlock text={text} isStreaming={false} t={t} />,
    );
    expect(html).toContain(zh.chat.reasoning);
    expect(html).toContain('aria-expanded="false"');
    // Verbatim text stays behind the toggle, never split or trimmed to one line.
    expect(html).not.toContain('先看目录结构');
  });

  it('reads as in-progress while the model is still thinking', () => {
    const html = renderToStaticMarkup(
      <ReasoningBlock text={text} isStreaming t={t} />,
    );
    expect(html).toContain(zh.chat.thinking);
    expect(html).not.toContain(zh.chat.reasoning);
  });

  it('waits in one line, with no card and no steps', () => {
    const html = renderToStaticMarkup(<ThinkingIndicator t={t} />);
    expect(html).toContain(zh.chat.thinking);
    expect(html).not.toContain('Thinking Process');
    // One line of text, no list: the old placeholder drew a list of steps.
    expect(html).not.toContain('<li');
  });
});
