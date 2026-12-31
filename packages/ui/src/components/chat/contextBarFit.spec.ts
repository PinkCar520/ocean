import { describe, expect, it } from 'vitest';
import { CONTEXT_BAR_STEPS, fitContextBar } from './contextBarFit';

/** Fits a row `available` px wide whose content ends at widths[n] at step n. */
const fit = (available: number) => {
  const widths = [520, 470, 420, 380, 290];
  const dataset: DOMStringMap = {};
  const model = {
    offsetLeft: 0,
    get offsetWidth() {
      return widths[CONTEXT_BAR_STEPS.indexOf(
        dataset.collapse as (typeof CONTEXT_BAR_STEPS)[number])];
    },
  };
  fitContextBar({ dataset, clientWidth: available, querySelector: () => model } as
    unknown as HTMLElement);
  return dataset.collapse;
};

describe('composer context bar fit', () => {
  it('keeps every label while the row fits', () => {
    expect(fit(520)).toBe('');
  });

  it('gives way one label at a time: environment, folder, then branch', () => {
    expect(fit(519)).toBe('environment');
    expect(fit(469)).toBe('environment folder');
    expect(fit(419)).toBe('environment folder branch-shrink');
    expect(fit(379)).toBe('environment folder branch');
  });

  it('stays icons-only when even that does not fit', () => {
    expect(fit(200)).toBe('environment folder branch');
  });
});
