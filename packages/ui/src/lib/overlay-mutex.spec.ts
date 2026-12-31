import { describe, expect, it, vi } from 'vitest';
import { openOverlay, registerOverlay } from './overlay-mutex';

describe('overlay mutex', () => {
  it('opening one overlay closes every other', () => {
    const closeA = vi.fn();
    const closeB = vi.fn();
    const offA = registerOverlay('a', closeA);
    const offB = registerOverlay('b', closeB);
    openOverlay('b');
    expect(closeA).toHaveBeenCalledTimes(1);
    expect(closeB).not.toHaveBeenCalled();
    openOverlay('a');
    expect(closeB).toHaveBeenCalledTimes(1);
    offA();
    offB();
    openOverlay('b');
    expect(closeA).toHaveBeenCalledTimes(1);
  });
});
