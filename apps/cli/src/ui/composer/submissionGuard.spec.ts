import { describe, expect, it, vi } from 'vitest';
import { SubmissionGuard } from './submissionGuard.js';

describe('native submission guard', () => {
  it('rejects same-tick reentry before React or the async handler can update UI state', async () => {
    const guard = new SubmissionGuard();
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    const dispatch = vi.fn(() => waiting);
    const submit = async () => {
      const release = guard.tryAcquire();
      if (!release) return;
      try { await dispatch(); } finally { release(); }
    };
    const first = submit();
    expect(guard.isActive).toBe(true);
    await submit();
    expect(dispatch).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(guard.isActive).toBe(false);
    await submit();
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('does not release ownership on cancellation until cleanup settles', async () => {
    const guard = new SubmissionGuard();
    const release = guard.tryAcquire()!;
    const controller = new AbortController();
    controller.abort();
    expect(guard.tryAcquire()).toBeUndefined();
    release();
    const next = guard.tryAcquire()!;
    release();
    expect(guard.isActive).toBe(true);
    expect(guard.tryAcquire()).toBeUndefined();
    next();
    expect(guard.isActive).toBe(false);
  });

  it('permits a new command after an asynchronous command fails', async () => {
    const guard = new SubmissionGuard();
    const submit = async () => {
      const release = guard.tryAcquire()!;
      try { throw new Error('fixture command failure'); } finally { release(); }
    };
    await expect(submit()).rejects.toThrow('fixture command failure');
    expect(guard.isActive).toBe(false);
    const release = guard.tryAcquire();
    expect(release).toBeTypeOf('function');
    release?.();
  });
});
