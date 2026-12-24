import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import zh from '../../locales/zh.json';

const makeT = (key: string) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh);
  return typeof value === 'string' ? value : key;
};
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: makeT }),
}));

import { ConversationHeader } from './ConversationHeader';
import { TooltipProvider } from '../ui/tooltip';

describe('ConversationHeader memory-off icon (incognito UI)', () => {
  const base = {
    sessionId: 's1',
    conversation: { id: 's1', title: '标题' } as any,
    rename: async () => undefined,
  };

  it('shows the slashed memory icon beside the title when memory is off', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider><ConversationHeader {...base} memoryOff /></TooltipProvider>);
    expect(html).toContain('data-memory-off-icon');
    expect(html).toContain(zh.chat.memory_off);
    expect(html).toContain('标题');
  });

  it('shows no memory icon when memory is on', () => {
    const html = renderToStaticMarkup(<TooltipProvider><ConversationHeader {...base} /></TooltipProvider>);
    expect(html).not.toContain('data-memory-off-icon');
    expect(html).not.toContain(zh.chat.memory_off);
  });
});
