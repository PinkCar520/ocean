/** Synchronous ownership of a Host submission, independent of React batching.
 * Keep ownership until the actual asynchronous handler settles, including
 * cancellation cleanup. A stale release must never unlock a newer submission.
 * Adapted from the reference QueryGuard lifecycle; no forced early release. */
export class SubmissionGuard {
  private owner?: symbol;

  get isActive(): boolean { return this.owner !== undefined; }

  tryAcquire(): (() => void) | undefined {
    if (this.owner !== undefined) return undefined;
    const owner = Symbol('submission');
    this.owner = owner;
    return () => { if (this.owner === owner) this.owner = undefined; };
  }
}
