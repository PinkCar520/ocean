import { describe, expect, it } from 'vitest';
import { cliColors, OCEAN_BRAND } from './tokens.js';

describe('Ocean CLI design roles', () => {
  it('uses the same orange identity for brand and interaction', () => {
    expect(cliColors.brand).toBe(OCEAN_BRAND);
    expect(cliColors.accent).toBe(OCEAN_BRAND);
    expect(OCEAN_BRAND).toBe('#ED5B12');
  });
  it('preserves native foreground and distinct semantic roles', () => {
    expect(cliColors.foreground).toBeUndefined();
    expect(new Set([cliColors.accent, cliColors.success, cliColors.warning, cliColors.danger, cliColors.info]).size).toBe(5);
  });
});
