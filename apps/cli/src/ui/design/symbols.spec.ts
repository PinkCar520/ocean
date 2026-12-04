import {describe, expect, it} from 'vitest';
import {cliSymbols, OCEAN_ICON, selectionMarker, terminalRule} from './symbols.js';
import {resolveCliTheme} from './theme.js';
describe('terminal design primitives', () => {
  it('preserves the existing three-row Ocean mark', () => {
    expect(OCEAN_ICON).toBe('   ░▄████▄░\n  ▓██▓██▓██▓\n   ▀██  ██▀');
  });
  it('maintains identical selected and unselected indentation', () => {
    expect(selectionMarker(true)).toBe(cliSymbols.selection + ' ');
    expect(selectionMarker(false)).toBe('  ');
    expect(selectionMarker(true).length).toBe(selectionMarker(false).length);
  });
  it.each([40,80,120])('does not fill the last terminal column at width %i', width => {
    expect(terminalRule(width)).toHaveLength(width - 1);
  });
  it('does not guess background brightness from arbitrary ANSI colors', () => {
    expect(resolveCliTheme({COLORFGBG:'0;12'})).toBe('terminal');
    expect(resolveCliTheme({COLORFGBG:'0;15'})).toBe('light');
    expect(resolveCliTheme({COLORFGBG:'15;0'})).toBe('dark');
  });
});
