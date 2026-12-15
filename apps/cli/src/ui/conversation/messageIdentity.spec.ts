import { describe, expect, it } from 'vitest';
import { createMessageIdentity } from './messageIdentity.js';
import { computeSliceStart, type SliceAnchor } from './nativeMessageWindow.js';

describe('session message identities', () => {
  it('retains identities and native window anchors when history is prepended', () => {
    const identify = createMessageIdentity<object>();
    const rows = Array.from({ length: 300 }, () => ({}));
    const keys = identify(rows);
    const anchor: { current: SliceAnchor } = { current: null };
    expect(computeSliceStart(keys.map(uuid => ({ uuid })), anchor)).toBe(100);
    const next = identify([{}, {}, ...rows]);
    expect(next.slice(2)).toEqual(keys);
    expect(computeSliceStart(next.map(uuid => ({ uuid })), anchor)).toBe(102);
    expect(anchor.current?.uuid).toBe(keys[100]);
  });
  it('never reuses a replaced message identity and distinguishes repeated objects', () => {
    const identify = createMessageIdentity<object>();
    const row = {};
    const keys = identify([row, row, {}]);
    expect(new Set(keys).size).toBe(3);
    const updated = identify([row, row, {}]);
    expect(updated.slice(0, 2)).toEqual(keys.slice(0, 2));
    expect(updated[2]).not.toBe(keys[2]);
  });
});
