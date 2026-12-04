import { describe, expect, it } from 'vitest';
import { resolveCliColors, OCEAN_BRAND } from './tokens.js';
import { resolveCliTheme, noCliColor } from './theme.js';

describe('Ocean CLI design roles', () => {
  it('uses the canonical brand and native foreground', () => {
    const colors = resolveCliColors({});
    expect(colors.brand).toBe(OCEAN_BRAND);
    expect(colors.accent).toBe(OCEAN_BRAND);
    expect(colors.foreground).toBeUndefined();
    expect(new Set([colors.accent, colors.success, colors.warning, colors.danger, colors.info]).size).toBe(5);
  });
  it('uses a readable light variant and explicit theme takes precedence', () => {
    expect(resolveCliTheme({ COLORFGBG: '0;15' })).toBe('light');
    expect(resolveCliTheme({ COLORFGBG: '15;0' })).toBe('dark');
    expect(resolveCliTheme({ OCEAN_CLI_THEME: 'dark', COLORFGBG: '0;15' })).toBe('dark');
    expect(resolveCliTheme({ OCEAN_CLI_THEME: 'terminal', COLORFGBG: '0;15' })).toBe('terminal');
    expect(resolveCliColors({ OCEAN_CLI_THEME: 'light' }).accent).toBe('#A83D09');
    expect(resolveCliColors({ OCEAN_CLI_THEME: 'dark' }).accent).toBe(OCEAN_BRAND);
  });
  it('removes semantic colors when color is disabled', () => {
    for (const env of [{ NO_COLOR: '1' }, { FORCE_COLOR: '0' }, { TERM: 'dumb' }]) {
      expect(noCliColor(env)).toBe(true);
      const { monochrome, ...colors } = resolveCliColors(env);
      expect(monochrome).toBe(true);
      expect(Object.values(colors).every(value => value === undefined)).toBe(true);
    }
  });
});
