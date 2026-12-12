/** Synchronous ownership of a Host submission, independent of React batching.
 * Keep ownership until the actual asynchronous handler settles, including
 * cancellation cleanup. A stale release must never unlock a newer submission.
 * Adapted from the reference QueryGuard lifecycle; no forced early release. */
import { createSignal } from './signal.js';

export class SubmissionGuard {
  private owner?: symbol;
  private changed = createSignal();
  subscribe = this.changed.subscribe;
  getSnapshot = (): boolean => this.isActive;

  get isActive(): boolean { return this.owner !== undefined; }

  tryAcquire(): (() => void) | undefined {
    if (this.owner !== undefined) return undefined;
    const owner = Symbol('submission');
    this.owner = owner;
    this.changed.emit();
    return () => {
      if (this.owner !== owner) return;
      this.owner = undefined;
      this.changed.emit();
    };
  }
}
