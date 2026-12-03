import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyPreferredTheme, syncAppearancePreferences } from './appearance-preferences';

function setup(dark = false) {
  const classes = new Set(['light', 'unrelated']);
  const attributes = new Map<string, string>();
  const media = {
    matches: dark,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const matchMedia = vi.fn(() => media);
  vi.stubGlobal('window', { matchMedia });
  vi.stubGlobal('document', {
    documentElement: {
      classList: {
        remove: (...names: string[]) => names.forEach(name => classes.delete(name)),
        add: (name: string) => classes.add(name),
      },
      setAttribute: (key: string, value: string) => attributes.set(key, value),
    },
  });
  const changeLanguage = vi.fn().mockResolvedValue(undefined);
  const translator = { language: 'zh', changeLanguage };
  return { classes, attributes, media, matchMedia, translator, changeLanguage };
}

afterEach(() => vi.unstubAllGlobals());

describe('shared appearance preferences', () => {
  it('applies language even when the theme follows the system and removes the exact listener', () => {
    const { classes, attributes, media, matchMedia, translator, changeLanguage } = setup(true);
    const cleanup = syncAppearancePreferences({ theme: 'system', language: 'en' }, translator);
    expect(changeLanguage).toHaveBeenCalledWith('en');
    expect(matchMedia).toHaveBeenCalledOnce();
    expect(classes).toEqual(new Set(['unrelated', 'dark']));
    expect(attributes.get('data-color-mode')).toBe('dark');
    expect(media.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    const handler = media.addEventListener.mock.calls[0][1];
    media.matches = false;
    handler();
    expect(classes).toEqual(new Set(['unrelated', 'light']));
    expect(attributes.get('data-color-mode')).toBe('light');
    cleanup?.();
    expect(media.removeEventListener).toHaveBeenCalledWith('change', handler);
  });

  it('honors explicit themes without subscribing to system changes', () => {
    const { classes, attributes, media, matchMedia, translator, changeLanguage } = setup(true);
    expect(syncAppearancePreferences({ theme: 'light', language: 'zh' }, translator)).toBeUndefined();
    expect(classes).toEqual(new Set(['unrelated', 'light']));
    expect(attributes.get('data-color-mode')).toBe('light');
    expect(matchMedia).not.toHaveBeenCalled();
    expect(media.addEventListener).not.toHaveBeenCalled();
    expect(changeLanguage).not.toHaveBeenCalled();
    applyPreferredTheme('dark');
    expect(classes).toEqual(new Set(['unrelated', 'dark']));
    expect(attributes.get('data-color-mode')).toBe('dark');
  });

  it('supports language-only preferences and ignores invalid or missing themes', () => {
    const { classes, attributes, matchMedia, translator, changeLanguage } = setup();
    syncAppearancePreferences(undefined, translator);
    syncAppearancePreferences({ language: 'en' }, translator);
    syncAppearancePreferences({ theme: 'invalid' }, translator);
    expect(changeLanguage).toHaveBeenCalledExactlyOnceWith('en');
    expect(classes).toEqual(new Set(['light', 'unrelated']));
    expect(attributes.size).toBe(0);
    expect(matchMedia).not.toHaveBeenCalled();
  });
});
