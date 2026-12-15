import { afterEach, describe, expect, it, vi } from 'vitest';
import { finishVoiceOwner, HoldReleaseTimer, isVoiceSpace, RELEASE_GAP_MS, SpaceHoldDetector, type VoiceOwner } from './pushToTalk.js';

describe('terminal space hold', () => {
  it('preserves a single space, ordinary typing, and a single batched paste', () => {
    const d = new SpaceHoldDetector();
    expect(d.press(' ', { value: 'ab', offset: 1 }, 0)).toEqual({ kind: 'pass' });
    expect(d.press(' ', { value: 'a b', offset: 2 }, 200)).toEqual({ kind: 'pass' });
    d.reset();
    expect(d.press('     ', { value: '', offset: 0 }, 300)).toEqual({ kind: 'pass' });
    expect(isVoiceSpace(' ', { ctrl: true })).toBe(false);
    expect(isVoiceSpace('　', {})).toBe(true);
    expect(isVoiceSpace(' a ', {})).toBe(false);
  });

  it('activates after five rapid repeats and preserves preexisting spaces and suffix', () => {
    const d = new SpaceHoldDetector();
    const original = { value: 'a  中文', offset: 3 };
    expect(d.press(' ', original, 0).kind).toBe('pass');
    expect(d.press('　', { value: 'a   中文', offset: 4 }, 50).kind).toBe('pass');
    const current = { value: 'a   　中文', offset: 5 };
    expect(d.press(' ', current, 100).kind).toBe('suppress');
    expect(d.press(' ', current, 150).kind).toBe('suppress');
    expect(d.press(' ', current, 200)).toEqual({ kind: 'start', draft: original });
  });

  it('does not restore stale text after a cursor or draft change', () => {
    const d = new SpaceHoldDetector();
    d.press(' ', { value: 'a', offset: 1 }, 0);
    d.press(' ', { value: 'a ', offset: 2 }, 40);
    expect(d.press('    ', { value: 'new draft', offset: 3 }, 80).kind).toBe('pass');
  });
});

describe('hold release', () => {
  afterEach(() => vi.useRealTimers());
  it('extends the deadline on repeat and releases once', () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const timer = new HoldReleaseTimer(release);
    timer.pulse();
    vi.advanceTimersByTime(RELEASE_GAP_MS - 1);
    timer.pulse();
    vi.advanceTimersByTime(RELEASE_GAP_MS - 1);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('cancels the deadline without releasing', () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const timer = new HoldReleaseTimer(release);
    timer.pulse(); timer.cancel();
    vi.advanceTimersByTime(1000);
    expect(release).not.toHaveBeenCalled();
  });
});

describe('voice release ownership', () => {
  it('aborts pending token/connection on early release', () => {
    const owner: VoiceOwner = { controller: new AbortController(), finishRequested: false };
    expect(finishVoiceOwner(owner)).toBe('early');
    expect(owner.controller.signal.aborted).toBe(true);
    expect(finishVoiceOwner(owner)).toBe('ignored');
  });
  it('stops a ready recorder once without aborting its final commit', () => {
    const stop = vi.fn();
    const owner: VoiceOwner = { controller: new AbortController(), stop, finishRequested: false };
    expect(finishVoiceOwner(owner)).toBe('finalizing');
    expect(owner.controller.signal.aborted).toBe(false);
    expect(finishVoiceOwner(owner)).toBe('ignored');
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
