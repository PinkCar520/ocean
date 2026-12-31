import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { NotificationCenter } from './NotificationCenter';
import { TooltipProvider } from '../ui/tooltip';
import en from '../../locales/en.json';
import zh from '../../locales/zh.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'zh' },
  }),
}));

it('renders the bell entry with an accessible label and no badge before load', () => {
  const html = renderToStaticMarkup(
    <TooltipProvider><NotificationCenter
      client={{
        list: async () => ({ items: [], unreadCount: 0, emptyMessage: null }),
        updateStatus: async () => { throw new Error('unused'); },
      }}
    /></TooltipProvider>,
  );
  expect(html).toContain('data-notification-bell');
  expect(html).toContain('chat.notifications.bell');
  expect(html).not.toContain('data-notification-badge');
});

it('keeps zh/en notification copy in parity and states in-app-only delivery', () => {
  expect(Object.keys(zh.chat.notifications).sort())
    .toEqual(Object.keys(en.chat.notifications).sort());
  expect(zh.chat.notifications.in_app_only).toContain('系统推送尚未接入');
  expect(en.chat.notifications.in_app_only).toContain('system push is not connected');
  expect(zh.chat.notifications.empty).toBe('暂无主动建议');
});
