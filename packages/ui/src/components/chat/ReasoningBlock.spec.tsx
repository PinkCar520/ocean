import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReasoningBlock, ThinkingIndicator, isActiveReasoningPart } from './ReasoningBlock';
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

describe('isActiveReasoningPart', () => {
  const parts = [
    { type: 'reasoning', text: 'first' },
    { type: 'tool-invocation', toolName: 'bash' },
    { type: 'reasoning', text: 'second' },
  ];

  it('only the segment still being written reads as thinking', () => {
    // The turn is still streaming, but the first stretch ended when the
    // tool call followed it.
    expect(isActiveReasoningPart(parts, 0, true)).toBe(false);
    expect(isActiveReasoningPart(parts, 2, true)).toBe(true);
    expect(isActiveReasoningPart(parts, 2, false)).toBe(false);
  });

  it('text after a reasoning stretch ends it; blank text does not', () => {
    const answered = [
      { type: 'reasoning', text: 'thought' },
      { type: 'text', text: 'answer' },
    ];
    expect(isActiveReasoningPart(answered, 0, true)).toBe(false);
    const blank = [
      { type: 'reasoning', text: 'thought' },
      { type: 'text', text: '  ' },
    ];
    expect(isActiveReasoningPart(blank, 0, true)).toBe(true);
  });

  it('an explicit part state wins over position', () => {
    expect(isActiveReasoningPart(
      [{ type: 'reasoning', text: 'x', state: 'done' }], 0, true)).toBe(false);
    expect(isActiveReasoningPart(
      [{ type: 'reasoning', text: 'x', state: 'streaming' },
        { type: 'text', text: 'y' }], 0, true)).toBe(true);
  });
});
