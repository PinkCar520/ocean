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

it('keeps zh/en notification copy in parity and states system-notify status', () => {
  expect(Object.keys(zh.chat.notifications).sort())
    .toEqual(Object.keys(en.chat.notifications).sort());
  expect(Object.keys(zh.chat.reliability).sort())
    .toEqual(Object.keys(en.chat.reliability).sort());
  expect(zh.chat.reliability.system_notify_desktop).toContain('系统通知');
  expect(en.chat.reliability.system_notify_web_denied).toContain('blocked');
  expect(zh.chat.notifications.empty).toBe('暂无主动建议');
});
