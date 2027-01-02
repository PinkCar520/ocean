import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ExploreExtensions } from './SkillLibrary';
import en from '../locales/en.json';
import zh from '../locales/zh.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
}));

it('renders one unified catalog entry with search and filters', () => {
  const client: any = {
    get: async () => ({ data: [] }),
    post: async () => ({}),
    put: async () => ({}),
    delete: async () => ({}),
  };
  const html = renderToStaticMarkup(
    <ExploreExtensions resourceClient={client} />,
  );
  expect(html).toContain('Explore');
  expect(html).toContain('Catalog');
  expect(html).toContain('Custom servers');
  expect(html).toContain('Search extensions');
});

it('keeps explore copy complete in both languages', () => {
  for (const locale of [en, zh]) {
    expect(locale.explore.title).toBeTruthy();
    expect(locale.explore.states.authorized).toBeTruthy();
    expect(locale.explore.states.needs_attention).toBeTruthy();
    expect(locale.explore.forms.connection).toBeTruthy();
    expect(locale.explore.detail.permissions).toBeTruthy();
    expect(locale.explore.reasons.authorization_expired).toBeTruthy();
  }
});
