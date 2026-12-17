import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODEL_ROUTING, estimateCost, nextOffPeakStart, parseModelRoutingConfig,
  priceTierAt, resolveRoutedModel, applyPeakRouting,
} from './model-pricing.js';

// 2026-12-17 is a Thursday; Shanghai time = UTC+8.
const cst = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, day, hour - 8, minute));

describe('priceTierAt', () => {
  it('marks weekday 09-12 and 14-18 Shanghai as peak, boundaries inclusive-exclusive', () => {
    expect(priceTierAt(cst(17, 8, 59))).toBe('offPeak');
    expect(priceTierAt(cst(17, 9))).toBe('peak');
    expect(priceTierAt(cst(17, 11, 59))).toBe('peak');
    expect(priceTierAt(cst(17, 12))).toBe('offPeak');
    expect(priceTierAt(cst(17, 13, 59))).toBe('offPeak');
    expect(priceTierAt(cst(17, 14))).toBe('peak');
    expect(priceTierAt(cst(17, 17, 59))).toBe('peak');
    expect(priceTierAt(cst(17, 18))).toBe('offPeak');
    expect(priceTierAt(cst(17, 23))).toBe('offPeak');
    expect(priceTierAt(cst(17, 3))).toBe('offPeak');
  });

  it('treats weekends and injected holidays as all-day off-peak', () => {
    expect(priceTierAt(cst(19, 10))).toBe('offPeak'); // Saturday
    expect(priceTierAt(cst(20, 15))).toBe('offPeak'); // Sunday
    const calendar = { holidays: new Set(['2026-12-17']), makeupWorkdays: new Set<string>() };
    expect(priceTierAt(cst(17, 10), calendar)).toBe('offPeak');
    expect(priceTierAt(cst(18, 10), calendar)).toBe('peak'); // Friday, not listed
  });

  it('built-in calendar: official holidays all-day off-peak, makeup workdays peak', () => {
    // 2026-10-01 Thursday, National Day holiday.
    expect(priceTierAt(new Date(Date.UTC(2026, 9, 1, 2)))).toBe('offPeak'); // 10:00 CST
    // 2026-09-20 Sunday, makeup workday: peak windows apply.
    expect(priceTierAt(new Date(Date.UTC(2026, 8, 20, 2)))).toBe('peak'); // 10:00 CST
    expect(priceTierAt(new Date(Date.UTC(2026, 8, 20, 4, 30)))).toBe('offPeak'); // 12:30 CST
    // 2027-06-09 Wednesday, Dragon Boat Festival single-day holiday.
    expect(priceTierAt(new Date(Date.UTC(2027, 5, 9, 7)))).toBe('offPeak'); // 15:00 CST
    // 2027-01-31 Sunday makeup workday.
    expect(priceTierAt(new Date(Date.UTC(2027, 0, 31, 7)))).toBe('peak'); // 15:00 CST
  });
});

describe('nextOffPeakStart', () => {
  it('returns the same instant off-peak and the window end during peak', () => {
    expect(nextOffPeakStart(cst(17, 12, 30))).toEqual(cst(17, 12, 30));
    expect(nextOffPeakStart(cst(17, 9, 30))).toEqual(cst(17, 12));
    expect(nextOffPeakStart(cst(17, 14, 15))).toEqual(cst(17, 18));
  });
});

describe('resolveRoutedModel', () => {
  it('defers tests during peak with the next off-peak window', () => {
    expect(resolveRoutedModel(DEFAULT_MODEL_ROUTING, cst(17, 14, 15), 'test'))
      .toEqual({ action: 'defer', tier: 'peak', nextOffPeakStart: cst(17, 18) });
    expect(resolveRoutedModel(DEFAULT_MODEL_ROUTING, cst(17, 12, 30), 'test'))
      .toEqual({ action: 'run', tier: 'offPeak', route: { provider: 'deepseek', model: 'deepseek-flash' } });
  });

  it('routes interactive peak traffic to the peak route', () => {
    expect(resolveRoutedModel(DEFAULT_MODEL_ROUTING, cst(17, 10), 'interactive'))
      .toEqual({ action: 'run', tier: 'peak', route: { provider: 'openai', model: 'gpt-6-luna' } });
  });

  it('peakPricing=false always uses the off-peak route, tests included', () => {
    const config = { ...DEFAULT_MODEL_ROUTING, peakPricing: false };
    expect(resolveRoutedModel(config, cst(17, 10), 'test'))
      .toEqual({ action: 'run', tier: 'offPeak', route: config.offPeak });
    expect(resolveRoutedModel(config, cst(17, 10), 'interactive'))
      .toEqual({ action: 'run', tier: 'offPeak', route: config.offPeak });
  });
});

describe('parseModelRoutingConfig', () => {
  it('defaults when unset and merges partial overrides', () => {
    expect(parseModelRoutingConfig()).toEqual(DEFAULT_MODEL_ROUTING);
    expect(parseModelRoutingConfig('{"peakPricing":false}'))
      .toEqual({ ...DEFAULT_MODEL_ROUTING, peakPricing: false });
    expect(parseModelRoutingConfig('{"holidays":["2027-01-01"]}').holidays).toEqual(['2027-01-01']);
    expect(parseModelRoutingConfig('{"makeupWorkdays":["2027-01-31"]}').makeupWorkdays).toEqual(['2027-01-31']);
  });

  it('fails closed on malformed config', () => {
    expect(() => parseModelRoutingConfig('nope')).toThrow(/OCEAN_MODEL_ROUTING/);
    expect(() => parseModelRoutingConfig('{"peak":{"provider":"nope","model":"x"}}')).toThrow(/OCEAN_MODEL_ROUTING/);
    expect(() => parseModelRoutingConfig('{"holidays":["Jan 1"]}')).toThrow(/OCEAN_MODEL_ROUTING/);
    expect(() => parseModelRoutingConfig('{"makeupWorkdays":["Jan 31"]}')).toThrow(/OCEAN_MODEL_ROUTING/);
  });
});

describe('estimateCost', () => {
  const usage = { cachedInputTokens: 200_000, inputTokens: 20_000, outputTokens: 10_000 };
  it('prices cached/fresh/output per tier', () => {
    expect(estimateCost('deepseek-flash', usage, 'offPeak')).toBeCloseTo(0.0096, 10);
    expect(estimateCost('deepseek-flash', usage, 'peak')).toBeCloseTo(0.0192, 10);
    expect(estimateCost('gpt-6-luna', usage, 'peak')).toBeCloseTo(0.009, 10);
    expect(estimateCost('gpt-6-luna', usage, 'offPeak')).toBeCloseTo(0.009, 10);
  });

  it('returns undefined for unpriced models', () => {
    expect(estimateCost('unknown-model', usage, 'peak')).toBeUndefined();
  });
});

describe('applyPeakRouting', () => {
  const selected = { id: 'deepseek-flash', provider: 'deepseek' as const };
  const configured = new Set(['deepseek', 'openai'] as const);
  it('reroutes the default selection at peak when the peak provider is configured', () => {
    expect(applyPeakRouting(selected, DEFAULT_MODEL_ROUTING, cst(17, 10), configured))
      .toEqual({ id: 'gpt-6-luna', provider: 'openai' });
    expect(applyPeakRouting(selected, DEFAULT_MODEL_ROUTING, cst(17, 12, 30), configured))
      .toEqual(selected);
  });
  it('keeps the selection when the peak provider is not configured', () => {
    expect(applyPeakRouting(selected, DEFAULT_MODEL_ROUTING, cst(17, 10), new Set(['deepseek'] as const)))
      .toEqual(selected);
  });
  it('never downgrades a stronger configured model', () => {
    const pro = { id: 'deepseek-v4-pro', provider: 'deepseek' as const };
    expect(applyPeakRouting(pro, DEFAULT_MODEL_ROUTING, cst(17, 10), configured)).toEqual(pro);
  });
  it('peakPricing=false never reroutes', () => {
    const config = { ...DEFAULT_MODEL_ROUTING, peakPricing: false };
    expect(applyPeakRouting(selected, config, cst(17, 10), configured)).toEqual(selected);
  });
});
