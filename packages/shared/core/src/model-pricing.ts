/** Peak/off-peak model pricing and routing (pure, no credentials or SDKs).
 *
 * DeepSeek bills by request arrival time: peak = Beijing weekdays
 * 09:00-12:00 and 14:00-18:00, everything else (lunch, evenings,
 * weekends, holidays) is off-peak at half price. The billing timezone is
 * fixed to Asia/Shanghai regardless of the host timezone. China has had
 * no DST since 1991, so a fixed UTC+8 offset is exact.
 *
 * Policy (owner decision 2026-12-17): schedulable tests run off-peak
 * only; interactive peak traffic may route to a flat-priced fallback
 * (GPT Luna). If DeepSeek drops peak pricing, set `peakPricing: false`
 * and all traffic uses the off-peak route; no code change needed. */
import { ModelSelectionError, MODEL_PROVIDER_IDS, type ModelProviderId } from './modelCatalog.js';

export type PriceTier = 'peak' | 'offPeak';

/** Shanghai calendar dates ('YYYY-MM-DD'). Holidays are all-day
 * off-peak; makeup workdays (调休上班) fall on weekends but count as
 * workdays, so peak windows apply. Both tables are config-injectable;
 * the built-in defaults are the official State Council holiday notices
 * for 2026 and 2027 (2027: 国办发明电〔2026〕10号, 2026-11-05).
 * Refresh yearly when the next notice lands. */
export interface PriceCalendar {
  holidays: ReadonlySet<string>;
  makeupWorkdays: ReadonlySet<string>;
}

export const BUILTIN_PRICE_CALENDAR: PriceCalendar = {
  holidays: new Set([
  '2026-01-01', '2026-01-02', '2026-01-03', '2026-02-15', '2026-02-16', '2026-02-17',
  '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06', '2026-05-01', '2026-05-02', '2026-05-03',
  '2026-05-04', '2026-05-05', '2026-06-19', '2026-06-20', '2026-06-21', '2026-09-25',
  '2026-09-26', '2026-09-27', '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
  '2026-10-05', '2026-10-06', '2026-10-07', '2027-01-01', '2027-01-02', '2027-01-03',
  '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-02-10',
  '2027-02-11', '2027-02-12', '2027-02-13', '2027-04-03', '2027-04-04', '2027-04-05',
  '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05', '2027-06-09',
  '2027-09-15', '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05',
  '2027-10-06', '2027-10-07',
  ]),
  makeupWorkdays: new Set([
    '2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10',
    '2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09',
  ]),
};

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const PEAK_WINDOWS: readonly (readonly [number, number])[] = [[9, 12], [14, 18]];

interface ShanghaiTime { year: number; month: number; day: number; weekday: number; hour: number; minute: number; second: number; ms: number }

function shanghaiTime(date: Date): ShanghaiTime {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(), hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(), second: shifted.getUTCSeconds(), ms: shifted.getUTCMilliseconds(),
  };
}

function dateKey(t: ShanghaiTime): string {
  return `${t.year}-${String(t.month + 1).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
}

export function priceTierAt(date: Date, calendar: PriceCalendar = BUILTIN_PRICE_CALENDAR): PriceTier {
  const t = shanghaiTime(date);
  const key = dateKey(t);
  if (calendar.holidays.has(key)) return 'offPeak';
  const weekend = t.weekday === 0 || t.weekday === 6;
  if (weekend && !calendar.makeupWorkdays.has(key)) return 'offPeak';
  return PEAK_WINDOWS.some(([start, end]) => t.hour >= start && t.hour < end) ? 'peak' : 'offPeak';
}

/** Start of the next off-peak window; returns `date` itself when already
 * off-peak. Peak only occurs on workdays (incl. makeup workdays), so the
 * next window is 12:00 or 18:00 Shanghai time the same day. */
export function nextOffPeakStart(date: Date, calendar: PriceCalendar = BUILTIN_PRICE_CALENDAR): Date {
  if (priceTierAt(date, calendar) === 'offPeak') return date;
  const t = shanghaiTime(date);
  const endHour = t.hour < 12 ? 12 : 18;
  return new Date(Date.UTC(t.year, t.month, t.day, endHour) - SHANGHAI_OFFSET_MS);
}

/** USD per 1M tokens. */
export interface ModelPrice { cachedInput: number; input: number; output: number }
export interface TieredModelPrice { peak: ModelPrice; offPeak: ModelPrice }

/** Data, not code: when a provider drops peak pricing, set both tiers
 * equal (or flip `peakPricing` off in routing config). Prices verified
 * 2026-12-17; update here when vendors change them. */
export const MODEL_PRICING: Readonly<Record<string, TieredModelPrice>> = {
  'deepseek-flash': {
    peak: { cachedInput: 0.006, input: 0.30, output: 1.20 },
    offPeak: { cachedInput: 0.003, input: 0.15, output: 0.60 },
  },
  // Flat pricing: both tiers identical.
  'gpt-6-luna': {
    peak: { cachedInput: 0.01, input: 0.10, output: 0.50 },
    offPeak: { cachedInput: 0.01, input: 0.10, output: 0.50 },
  },
};

export interface TokenUsage { cachedInputTokens?: number; inputTokens: number; outputTokens: number }

/** Estimated USD cost, or undefined for models without a price entry.
 * `inputTokens` is the uncached portion; cached tokens are separate. */
export function estimateCost(model: string, usage: TokenUsage, tier: PriceTier,
  pricing: Readonly<Record<string, TieredModelPrice>> = MODEL_PRICING): number | undefined {
  const price = pricing[model]?.[tier];
  if (!price) return undefined;
  const per = (tokens: number, rate: number) => (Math.max(0, tokens) / 1_000_000) * rate;
  return per(usage.cachedInputTokens ?? 0, price.cachedInput)
    + per(usage.inputTokens, price.input)
    + per(usage.outputTokens, price.output);
}

export interface RoutedModel { provider: ModelProviderId; model: string }
export interface ModelRoutingConfig {
  peak: RoutedModel;
  offPeak: RoutedModel;
  /** false = provider dropped peak pricing; always use the off-peak route. */
  peakPricing: boolean;
  holidays?: readonly string[];
  makeupWorkdays?: readonly string[];
}

export const DEFAULT_MODEL_ROUTING: ModelRoutingConfig = {
  peak: { provider: 'openai', model: 'gpt-6-luna' },
  offPeak: { provider: 'deepseek', model: 'deepseek-flash' },
  peakPricing: true,
};

function parseRoutedModel(value: unknown, fallback: RoutedModel, field: string): RoutedModel {
  if (value === undefined) return fallback;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ModelSelectionError(`Invalid OCEAN_MODEL_ROUTING ${field}`);
  const { provider, model } = value as Record<string, unknown>;
  if (typeof provider !== 'string' || !(MODEL_PROVIDER_IDS as readonly string[]).includes(provider)
    || typeof model !== 'string' || !model.trim() || model.length > 200)
    throw new ModelSelectionError(`Invalid OCEAN_MODEL_ROUTING ${field}`);
  return { provider: provider as ModelProviderId, model: model.trim() };
}

/** Parse OCEAN_MODEL_ROUTING (JSON) over the defaults. Unset/empty means
 * defaults; malformed config fails closed with ModelSelectionError,
 * matching OCEAN_MODEL_CONTEXT_WINDOWS handling. */
export function parseModelRoutingConfig(raw?: string): ModelRoutingConfig {
  if (!raw?.trim()) return DEFAULT_MODEL_ROUTING;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new ModelSelectionError('Invalid OCEAN_MODEL_ROUTING JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new ModelSelectionError('Invalid OCEAN_MODEL_ROUTING map');
  const value = parsed as Record<string, unknown>;
  if (value.peakPricing !== undefined && typeof value.peakPricing !== 'boolean')
    throw new ModelSelectionError('Invalid OCEAN_MODEL_ROUTING peakPricing');
  for (const field of ['holidays', 'makeupWorkdays'] as const) {
    if (value[field] !== undefined && (!Array.isArray(value[field])
      || (value[field] as unknown[]).some(day => typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day))))
      throw new ModelSelectionError(`Invalid OCEAN_MODEL_ROUTING ${field}`);
  }
  return {
    peak: parseRoutedModel(value.peak, DEFAULT_MODEL_ROUTING.peak, 'peak'),
    offPeak: parseRoutedModel(value.offPeak, DEFAULT_MODEL_ROUTING.offPeak, 'offPeak'),
    peakPricing: value.peakPricing ?? true,
    ...(value.holidays !== undefined && { holidays: value.holidays as string[] }),
    ...(value.makeupWorkdays !== undefined && { makeupWorkdays: value.makeupWorkdays as string[] }),
  };
}

/** Effective calendar: config lists replace the built-in table per field. */
export function priceCalendarFromConfig(config: ModelRoutingConfig): PriceCalendar {
  return {
    holidays: config.holidays ? new Set(config.holidays) : BUILTIN_PRICE_CALENDAR.holidays,
    makeupWorkdays: config.makeupWorkdays
      ? new Set(config.makeupWorkdays) : BUILTIN_PRICE_CALENDAR.makeupWorkdays,
  };
}

export type RoutingDecision =
  | { action: 'run'; tier: PriceTier; route: RoutedModel }
  | { action: 'defer'; tier: 'peak'; nextOffPeakStart: Date };

/** Resolve where a call goes right now. Tests never switch models (the
 * point is measuring the off-peak model), so peak tests defer to the
 * next off-peak window; interactive peak traffic uses the peak route. */
export function resolveRoutedModel(config: ModelRoutingConfig, date: Date,
  purpose: 'test' | 'interactive'): RoutingDecision {
  const calendar = priceCalendarFromConfig(config);
  const tier = config.peakPricing ? priceTierAt(date, calendar) : 'offPeak';
  if (tier === 'offPeak') return { action: 'run', tier, route: config.offPeak };
  if (purpose === 'test')
    return { action: 'defer', tier, nextOffPeakStart: nextOffPeakStart(date, calendar) };
  return { action: 'run', tier, route: config.peak };
}

/** Shared host wiring for interactive peak routing (CLI and Gateway must
 * not drift): reroute only when the default selection is exactly the
 * off-peak route (never downgrade an explicitly configured stronger
 * model), it is peak, and the peak provider is actually configured.
 * Callers pass explicit selections around this, never through it. */
export function applyPeakRouting(
  selected: { id: string; provider: ModelProviderId },
  config: ModelRoutingConfig,
  date: Date,
  configuredProviders: ReadonlySet<ModelProviderId>,
): { id: string; provider: ModelProviderId } {
  if (selected.provider !== config.offPeak.provider || selected.id !== config.offPeak.model)
    return selected;
  const decision = resolveRoutedModel(config, date, 'interactive');
  if (decision.action !== 'run' || decision.tier !== 'peak'
    || !configuredProviders.has(decision.route.provider)) return selected;
  return { id: decision.route.model, provider: decision.route.provider };
}
