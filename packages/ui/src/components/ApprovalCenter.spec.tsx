import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ApprovalCenter, PERMISSION_TIERS } from './ApprovalCenter';
import en from '../locales/en.json';
import zh from '../locales/zh.json';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('offers only Manual and Auto on the shared chat surface', () => {
  expect(PERMISSION_TIERS.map(tier => tier.mode)).toEqual(['manual', 'auto']);
  for (const locale of [en, zh]) {
    expect(locale.approval_center.mode_ask_title).toBe('Manual');
    expect(locale.approval_center.mode_ondemand_title).toBe('Auto');
  }
});

it('labels an unknown mode as Unknown without indicating an editable selection', () => {
  const html = renderToStaticMarkup(<ApprovalCenter mode="unknown-value" onSelectMode={() => {}} />);
  expect(html).toContain('Unknown');
  expect(html).not.toContain('aria-pressed="true"');
  expect(html).not.toContain('disabled=""');
});
