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
// Two consumption modes, deliberately different, one decision layer:
// - assertOffPeak (local/manual entry points): peak is a hard exit 3,
//   so a person cannot spend peak money by accident.
// - CI gate (`node offPeakGuard.mjs --ci-gate`): reports the verdict
//   only. It always exits 0 on a verdict and writes peak=true/false to
//   $GITHUB_OUTPUT. harborOfflineSuite.py consumes it at its --real
//   entry point: in CI a peak window becomes a neutral skip there
//   (exit 0, skipped report, no failure artifact), locally a hard
//   exit 3. No workflow step needs its own gate. A missing build
//   still exits 2: silently skipping on a broken build would hide rot.
//
// Any NEW paid real-model entry point (classifier eval, dogfooding
// batches, ...) MUST call assertOffPeak before spending.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

async function loadPricing() {
  return import(new URL(
    '../../../packages/shared/core/dist/model-pricing.js', import.meta.url).href);
}

// Returns { peak, nextOffPeakStart } for the given instant.
// Throws when the core build is missing (callers decide the exit).
export async function offPeakStatus(now = new Date()) {
  if (process.env.OCEAN_EVAL_ALLOW_PEAK === '1') {
    return { peak: false, nextOffPeakStart: null };
  }
  const pricing = await loadPricing();
  const routing = pricing.parseModelRoutingConfig(process.env.OCEAN_MODEL_ROUTING);
  const decision = pricing.resolveRoutedModel(routing, now, 'test');
  return decision.action === 'defer'
    ? { peak: true, nextOffPeakStart: decision.nextOffPeakStart }
    : { peak: false, nextOffPeakStart: null };
}

export async function assertOffPeak(label) {
  let status;
  try {
    status = await offPeakStatus();
  } catch {
    console.error(`${label}: @ocean/core build not found; build first ` +
      '(pnpm --filter @ocean/core build) or set OCEAN_EVAL_ALLOW_PEAK=1.');
    process.exit(2);
  }
  if (status.peak) {
    console.error(`${label}: peak pricing window; real-model tests run off-peak only. ` +
      `Next off-peak window starts ${status.nextOffPeakStart.toISOString()} ` +
      '(Beijing 12:00/18:00). Set OCEAN_EVAL_ALLOW_PEAK=1 to force.');
    process.exit(3);
  }
}

// CI gate: never fails on peak. Returns the peak flag; writes it to
// $GITHUB_OUTPUT when present so the harbor entry point can read it.
export async function runCiGate({ now = new Date(), outputPath = process.env.GITHUB_OUTPUT, log = console.log } = {}) {
  const status = await offPeakStatus(now);
  if (status.peak) {
    log('::notice::Real-model eval skipped: peak pricing window ' +
      `(next off-peak ${status.nextOffPeakStart.toISOString()}, Beijing 12:00/18:00).`);
  } else {
    log('Off-peak window: real-model eval will run.');
  }
  if (outputPath) appendFileSync(outputPath, `peak=${status.peak}\n`);
  return status.peak;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--ci-gate') {
    try {
      await runCiGate();
    } catch {
      console.error('offPeakGuard: @ocean/core build not found; build first ' +
        '(pnpm --filter @ocean/core build).');
      process.exit(2);
    }
  } else {
    console.error('Usage: node offPeakGuard.mjs --ci-gate');
    process.exit(2);
  }
}
