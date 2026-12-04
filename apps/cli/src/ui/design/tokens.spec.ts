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

function luminance(hex: string): number {
  const channels = hex.slice(1).match(/.{2}/g)!.map(value => {
    const s = parseInt(value, 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe('reference terminal contrast', () => {
  it.each([['light', '#FAF9F5'], ['dark', '#151515']])(
    '%s semantic foregrounds meet 4.5:1 on the reference background',
    (theme, background) => {
      const colors = resolveCliColors({ OCEAN_CLI_THEME: theme });
      for (const role of ['brand', 'accent', 'muted', 'success', 'warning', 'danger', 'info', 'provider'] as const) {
        expect(contrast(colors[role]!, background), role).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(colors.selection!, '#000000')).toBeGreaterThanOrEqual(4.5);
    },
  );
});
