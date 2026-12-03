import type { i18n } from 'i18next';
import { resolvePreferredLanguage } from './i18n';

interface AppearancePreferences {
  theme?: string;
  language?: string;
}

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Keep the DOM class and color-mode attribute in sync, including immediate settings changes. */
export function applyPreferredTheme(theme: string, media?: MediaQueryList): void {
  if (theme !== 'light' && theme !== 'dark' && theme !== 'system') return;
  const color = theme === 'system'
    ? ((media ?? window.matchMedia(DARK_QUERY)).matches ? 'dark' : 'light')
    : theme;
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(color);
  root.setAttribute('data-color-mode', color);
}

/** Called only from the client effect. Language is independent of the theme subscription. */
export function syncAppearancePreferences(
  preferences: AppearancePreferences | null | undefined,
  translator: Pick<i18n, 'language' | 'changeLanguage'>,
): (() => void) | undefined {
  if (!preferences) return;
  if (preferences.language) {
    const language = resolvePreferredLanguage(preferences.language);
    if (translator.language !== language) void translator.changeLanguage(language);
  }
  if (!preferences.theme) return;
  if (preferences.theme !== 'system') {
    applyPreferredTheme(preferences.theme);
    return;
  }
  const media = window.matchMedia(DARK_QUERY);
  const handler = () => applyPreferredTheme('system', media);
  handler();
  media.addEventListener('change', handler);
  return () => media.removeEventListener('change', handler);
}
