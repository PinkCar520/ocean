import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('ErrorBoundary', () => {
  it('renders children when nothing crashes', () => {
    const html = renderToStaticMarkup(
      <ErrorBoundary><p>healthy</p></ErrorBoundary>);
    expect(html).toContain('healthy');
  });

  it('trips into a retryable fallback without leaking the error', () => {
    const boundary = new ErrorBoundary({ children: <p>boom</p> });
    const derived = ErrorBoundary.getDerivedStateFromError(
      new Error('render exploded at /secret/path'));
    boundary.state = { error: derived.error ?? null, resetKeys: [] };
    const html = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(html).toContain('app_status.surface_crashed');
    expect(html).toContain('app_status.retry');
    expect(html).toContain('app_status.reload_page');
    expect(html).not.toContain('render exploded');
    expect(html).not.toContain('/secret/path');
  });

  it('resetKeys change clears a tripped boundary', () => {
    const state = { error: new Error('x'), resetKeys: ['a'] };
    expect(ErrorBoundary.getDerivedStateFromProps(
      { children: null, resetKeys: ['a'] }, state)).toBeNull();
    expect(ErrorBoundary.getDerivedStateFromProps(
      { children: null, resetKeys: ['b'] }, state))
      .toEqual({ error: null, resetKeys: ['b'] });
  });
});
