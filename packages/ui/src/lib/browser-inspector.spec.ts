import { describe, expect, it, vi } from 'vitest';
import { drawBrowserMarks } from './browser-inspector';

describe('drawBrowserMarks', () => {
  it('renders rectangles, text and freehand marks onto the screenshot', () => {
    const ctx = {
      strokeRect: vi.fn(), fillText: vi.fn(), beginPath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
    };
    drawBrowserMarks(ctx as unknown as CanvasRenderingContext2D, [
      { kind: 'rect', points: [{ x: 2, y: 3 }, { x: 12, y: 13 }] },
      { kind: 'text', points: [{ x: 5, y: 8 }], text: 'Fix' },
      { kind: 'pen', points: [{ x: 1, y: 2 }, { x: 4, y: 6 }] },
    ]);
    expect(ctx.strokeRect).toHaveBeenCalledWith(2, 3, 10, 10);
    expect(ctx.fillText).toHaveBeenCalledWith('Fix', 5, 8);
    expect(ctx.lineTo).toHaveBeenCalledWith(4, 6);
    expect(ctx.stroke).toHaveBeenCalledOnce();
  });

  it('ignores empty marks', () => {
    const ctx = { strokeRect: vi.fn(), fillText: vi.fn(), beginPath: vi.fn() };
    drawBrowserMarks(ctx as unknown as CanvasRenderingContext2D, [
      { kind: 'rect', points: [] },
    ]);
    expect(ctx.strokeRect).not.toHaveBeenCalled();
  });
});
