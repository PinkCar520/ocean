import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppStatus } from './app-status';
import { OceanMark } from './ocean-mark';
import en from '../../locales/en.json';
import zh from '../../locales/zh.json';

describe('Ocean application status design', () => {
  it('uses the shared neutral control and medium weight empty state in both languages', () => {
    for (const locale of [en, zh]) {
      const status = locale.app_status;
      const markup = renderToStaticMarkup(
        <AppStatus kind="error" title={status.unavailable} description={status.unavailable_description}
          retryLabel={status.retry} retry={() => {}} />
      );
      for (const value of [status.unavailable, status.unavailable_description, status.retry, 'bg-background', 'font-medium', 'h-9', 'rounded-lg', 'border-input']) {
        expect(markup).toContain(value);
      }
      for (const value of ['font-bold', 'font-semibold', 'shadow-sm', 'bg-primary ']) {
        expect(markup).not.toContain(value);
      }
      expect(markup).toContain('type="button"');
      expect(markup).toContain('viewBox="0 0 62 33"');
    }
  });

  it('announces loading without an error action and respects reduced motion', () => {
    const markup = renderToStaticMarkup(<AppStatus kind="loading" title={en.app_status.loading} />);
    expect(markup).toContain('role="status"');
    expect(markup).toContain('motion-safe:animate-pulse');
    expect(markup).not.toContain('<button');
    expect(markup).toContain(en.app_status.loading);
  });

  it('keeps the shared brand mark decorative and theme-aware', () => {
    const markup = renderToStaticMarkup(<OceanMark />);
    expect(markup).toContain('fill="currentColor"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('focusable="false"');
  });
});
