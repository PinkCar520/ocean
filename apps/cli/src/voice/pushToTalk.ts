/**
 * Terminal input has no portable key-up event. Adapt reference
 * useVoiceIntegration.tsx and useVoice.ts: distinguish normal spaces
 * from auto-repeat, then infer release after a quiet repeat interval.
 */
export const RAPID_KEY_GAP_MS = 120;
export const HOLD_THRESHOLD = 5;
export const RELEASE_GAP_MS = 600;

type Draft = { value: string; offset: number };
type Key = { ctrl?: boolean; meta?: boolean; shift?: boolean };
type Decision = { kind: 'pass' | 'suppress' } | { kind: 'start'; draft: Draft };

export function isVoiceSpace(input: string, key: Key): boolean {
  return !key.ctrl && !key.meta && !key.shift && /^[ \u3000]+$/.test(input);
}

/** The synchronous composer router sees every event before text editing.
 * Preserve the exact pre-repeat draft rather than stripping its trailing spaces.
 * One batched event (including a paste) alone can never start the microphone.
 */
export class SpaceHoldDetector {
  private sequence?: { last: number; events: number; count: number; original: Draft; expected: Draft };
  reset() { this.sequence = undefined; }

  press(input: string, draft: Draft, now: number): Decision {
    const previous = this.sequence;
    if (!previous || now - previous.last > RAPID_KEY_GAP_MS ||
        previous.expected.value !== draft.value || previous.expected.offset !== draft.offset) {
      const expected = { value: draft.value.slice(0, draft.offset) + input + draft.value.slice(draft.offset), offset: draft.offset + input.length };
      this.sequence = { last: now, events: 1, count: input.length, original: { ...draft }, expected };
      return { kind: 'pass' };
    }
    previous.last = now;
    previous.events++;
    previous.count += input.length;
    if (previous.events >= 3 && previous.count >= HOLD_THRESHOLD) {
      this.reset();
      return { kind: 'start', draft: previous.original };
    }
    // The first two events pass through; further warmup repeats are consumed.
    if (previous.events > 2) return { kind: 'suppress' };
    previous.expected = { value: draft.value.slice(0, draft.offset) + input + draft.value.slice(draft.offset), offset: draft.offset + input.length };
    return { kind: 'pass' };
  }
}

/** One timer per owned hold; stale callbacks cannot finish a later session. */
export class HoldReleaseTimer {
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private readonly release: () => void) {}
  pulse() {
    this.cancel();
    this.timer = setTimeout(() => { this.timer = undefined; this.release(); }, RELEASE_GAP_MS);
    this.timer.unref();
  }
  cancel() { clearTimeout(this.timer); this.timer = undefined; }
}

export type VoiceOwner = { controller: AbortController; stop?: () => void; hold?: HoldReleaseTimer; finishRequested: boolean };

/** A release/Enter before the recorder is ready cancels outstanding auth and
 * provider connection. A release after readiness flushes the owned recorder. */
export function finishVoiceOwner(owner: VoiceOwner): 'ignored' | 'early' | 'finalizing' {
  if (owner.finishRequested || owner.controller.signal.aborted) return 'ignored';
  owner.finishRequested = true;
  owner.hold?.cancel();
  const stop = owner.stop;
  owner.stop = undefined;
  if (!stop) {
    owner.controller.abort();
    return 'early';
  }
  stop();
  return 'finalizing';
}
