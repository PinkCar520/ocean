/** Reference timeBasedMCConfig.ts, adapted to explicit Ocean host configuration.
 * Eviction is optional and requires a trusted elapsed cache-idle interval.
 * Never infer an expired provider cache merely from token pressure. */
export interface TimeBasedMCConfig {
  enabled: boolean;
  gapThresholdMinutes: number;
  keepRecent: number;
}

export const DEFAULT_TIME_BASED_MC_CONFIG: Readonly<TimeBasedMCConfig> = Object.freeze({
  enabled: false,
  gapThresholdMinutes: 60,
  keepRecent: 5,
});

export function resolveTimeBasedMCConfig(overrides: Partial<TimeBasedMCConfig> = {}): TimeBasedMCConfig {
  const config = { ...DEFAULT_TIME_BASED_MC_CONFIG, ...overrides };
  if (!Number.isFinite(config.gapThresholdMinutes) || config.gapThresholdMinutes < 60 ||
      !Number.isSafeInteger(config.keepRecent) || config.keepRecent < 1)
    throw new Error('Invalid time-based microcompact configuration');
  return config;
}

/** User opt-in. Anthropic's cache-edit API is not assumed for compatible providers. */
export function configuredTimeBasedMC(): TimeBasedMCConfig {
  return resolveTimeBasedMCConfig({ enabled: process.env.OCEAN_TIME_BASED_MICROCOMPACT === '1' });
}
