// Off-peak guard for paid real-model eval entry points.
//
// Owner policy (2026-12-17): schedulable DeepSeek tests run off-peak
// only (Beijing weekdays 12-14, after 18:00, weekends/holidays).
// Peak runs exit before spending; OCEAN_EVAL_ALLOW_PEAK=1 is the
// explicit escape hatch. The tier logic lives in @ocean/core
// (model-pricing) and is imported from the built dist so there is a
// single source of truth; eval entry points already require a build.
// Fail closed when the build is missing rather than guessing.
//
// Any NEW paid real-model entry point (classifier eval, dogfooding
// batches, ...) MUST call assertOffPeak before spending.
export async function assertOffPeak(label) {
  if (process.env.OCEAN_EVAL_ALLOW_PEAK === '1') return;
  let pricing;
  try {
    pricing = await import(new URL(
      '../../../packages/shared/core/dist/model-pricing.js', import.meta.url).href);
  } catch {
    console.error(`${label}: @ocean/core build not found; build first ` +
      '(pnpm --filter @ocean/core build) or set OCEAN_EVAL_ALLOW_PEAK=1.');
    process.exit(2);
  }
  const routing = pricing.parseModelRoutingConfig(process.env.OCEAN_MODEL_ROUTING);
  const decision = pricing.resolveRoutedModel(routing, new Date(), 'test');
  if (decision.action === 'defer') {
    console.error(`${label}: peak pricing window; real-model tests run off-peak only. ` +
      `Next off-peak window starts ${decision.nextOffPeakStart.toISOString()} ` +
      '(Beijing 12:00/18:00). Set OCEAN_EVAL_ALLOW_PEAK=1 to force.');
    process.exit(3);
  }
}
