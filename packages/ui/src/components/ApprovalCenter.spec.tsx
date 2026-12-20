import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ApprovalCenter, PERMISSION_TIERS } from './ApprovalCenter';
import en from '../locales/en.json';
import zh from '../locales/zh.json';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('offers Manual, Auto and warning Bypass on the shared chat surface', () => {
  expect(PERMISSION_TIERS.map(tier => tier.mode)).toEqual(['manual', 'auto', 'bypass']);
  expect(PERMISSION_TIERS.find(tier => tier.mode === 'bypass')?.warn).toBe(true);
  expect(en.approval_center.mode_ask_title).toBe('Manual');
  expect(en.approval_center.mode_ondemand_title).toBe('Auto');
  expect(en.approval_center.mode_bypass_title).toBe('Allow everything');
  expect(zh.approval_center.mode_ask_title).toBe('手动');
  expect(zh.approval_center.mode_ondemand_title).toBe('自动');
  expect(zh.approval_center.mode_bypass_title).toBe('全部允许');
});

it('labels an unknown mode as Unknown without indicating an editable selection', () => {
  const html = renderToStaticMarkup(<ApprovalCenter mode="unknown-value" onSelectMode={() => {}} />);
  expect(html).toContain('chat.permission_mode.unknown');
  expect(html).not.toContain('aria-pressed="true"');
  expect(html).not.toContain('disabled=""');
});
