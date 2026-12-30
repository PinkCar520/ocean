import { describe, expect, it } from 'vitest';
import {
  browserPartition, isClearableBrowserPartition, parseKeepCookies,
} from './browser-partition';

describe('browser cookie partitions', () => {
  it('maps each tier to a different partition', () => {
    const partitions = new Set([
      browserPartition('always', 'nonce1'),
      browserPartition('until-quit', 'nonce1'),
      browserPartition('never', 'nonce1'),
    ]);
    expect(partitions.size).toBe(3);
    expect(browserPartition('always', 'nonce1'))
      .toBe('persist:ocean-browser');
    expect(browserPartition('until-quit', 'nonce1')).toBe('ocean-browser');
    // A new mount nonce is a new, empty partition.
    expect(browserPartition('never', 'nonce2'))
      .not.toBe(browserPartition('never', 'nonce1'));
  });

  it('parses stored values, defaulting to until-quit', () => {
    expect(parseKeepCookies('always')).toBe('always');
    expect(parseKeepCookies('never')).toBe('never');
    expect(parseKeepCookies('until-quit')).toBe('until-quit');
    expect(parseKeepCookies(null)).toBe('until-quit');
    expect(parseKeepCookies('bogus')).toBe('until-quit');
  });

  it('allowlists only Ocean browser partitions for clearing', () => {
    expect(isClearableBrowserPartition('persist:ocean-browser')).toBe(true);
    expect(isClearableBrowserPartition('ocean-browser')).toBe(true);
    expect(isClearableBrowserPartition('ocean-browser-ephemeral-abc123'))
      .toBe(true);
    expect(isClearableBrowserPartition('persist:default')).toBe(false);
    expect(isClearableBrowserPartition('')).toBe(false);
    expect(isClearableBrowserPartition(undefined)).toBe(false);
    expect(isClearableBrowserPartition(
      'ocean-browser-ephemeral-../escape')).toBe(false);
  });
});
