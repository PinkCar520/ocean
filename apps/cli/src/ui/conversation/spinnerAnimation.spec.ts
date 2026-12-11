import { expect, it } from 'vitest';
import { advanceTokenEstimate, animationFrame, blendColor, reducedMotion } from './spinnerAnimation.js';
import { executionStatusDetails, startExecutionProgress } from './executionProgress.js';

it('animates request and tool phases with a single clock and preserves static reduced motion', () => {
  expect(animationFrame(0, 'requesting', 10, 0, false).glyph).not.toBe(animationFrame(120, 'requesting', 10, 0, false).glyph);
  expect(animationFrame(0, 'requesting', 10, 0, false).glimmer).not.toBe(animationFrame(500, 'requesting', 10, 0, false).glimmer);
  expect(animationFrame(500, 'tool-use', 10, 0, false).pulse).toBeGreaterThan(0);
  expect(animationFrame(500, 'tool-use', 10, 0, false).glimmer).toBe(-100);
  expect(animationFrame(500, 'tool-use', 10, 0, true)).toEqual({ glyph: '●', glimmer: -100, pulse: 0, stall: 0 });
  expect(reducedMotion({ OCEAN_CLI_REDUCED_MOTION: '1' })).toBe(true);
});

it('fades stalled feedback and disables glimmer without inventing a timeout', () => {
  expect(animationFrame(4000, 'thinking', 10, 1000, false).stall).toBe(0.5);
  expect(animationFrame(5000, 'thinking', 10, 2000, false).glimmer).toBe(-100);
  expect(animationFrame(5000, 'thinking', 10, 2000, true).stall).toBe(1);
  expect(blendColor('#000000', '#FFFFFF', 0.5)).toBe('#808080');
  expect(blendColor(undefined, '#FFFFFF', 0.5)).toBeUndefined();
});

it('smooths estimates without overshoot and immediately reconciles provider totals', () => {
  expect(advanceTokenEstimate(0, 1000, false)).toBe(50);
  expect(advanceTokenEstimate(99, 100, false)).toBe(100);
  expect(advanceTokenEstimate(100, 10, false)).toBe(10);
  expect(advanceTokenEstimate(0, 100, true)).toBe(100);
  const progress = { ...startExecutionProgress(0), completedTokens: 100, requestChars: 400 };
  expect(executionStatusDetails(progress, 'thinking', 31_000, false, 25).details).toContain('↓ ~125 tokens');
  expect(executionStatusDetails({ ...progress, requestChars: 0, completedTokens: 180 }, 'thinking', 31_000, false, 25).details).toContain('↓ 180 tokens');
});
