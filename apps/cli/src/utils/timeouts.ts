// Adapted from the reference Bash timeout configuration. Keep values within
// Node's signed 32-bit timer range and reject malformed overrides.
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_TIMER_MS = 2_147_483_647;

type EnvLike = Record<string, string | undefined>;

function positiveTimeout(value: string | undefined, fallback: number): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_TIMER_MS ? parsed : fallback;
}

export function getBashTimeouts(env: EnvLike = process.env): { defaultMs: number; maxMs: number } {
  const defaultMs = positiveTimeout(env.BASH_DEFAULT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const maxMs = Math.max(defaultMs, positiveTimeout(env.BASH_MAX_TIMEOUT_MS, MAX_TIMEOUT_MS));
  return { defaultMs, maxMs };
}
