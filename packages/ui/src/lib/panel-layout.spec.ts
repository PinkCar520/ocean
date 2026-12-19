import { describe, expect, it } from 'vitest';
import {
  clampChatPercent, DEFAULT_PANEL_LAYOUT, movePane, parsePanelLayout, togglePane,
} from './panel-layout';

describe('panel layout', () => {
  it('defaults when nothing persisted', () => {
    expect(parsePanelLayout(null)).toEqual(DEFAULT_PANEL_LAYOUT);
    expect(parsePanelLayout('not json')).toEqual(DEFAULT_PANEL_LAYOUT);
  });

  it('sanitizes persisted order, visibility and ratio', () => {
    const layout = parsePanelLayout(JSON.stringify({
      order: ['file', 'bogus', 'diff', 'file', 'plan'],
      visible: ['file', 'nope'],
      chatPercent: 95,
    }));
    expect(layout.order).toEqual(['file', 'diff', 'terminal']);
    expect(layout.visible).toEqual(['file']);
    expect(layout.chatPercent).toBe(80);
  });

  it('clamps chat percent', () => {
    expect(clampChatPercent(10)).toBe(30);
    expect(clampChatPercent(55.6)).toBe(56);
    expect(clampChatPercent(Number.NaN)).toBe(DEFAULT_PANEL_LAYOUT.chatPercent);
  });

  it('toggles pane visibility', () => {
    expect(DEFAULT_PANEL_LAYOUT.visible).toEqual([]);
    const on = togglePane(DEFAULT_PANEL_LAYOUT, 'diff');
    expect(on.visible).toEqual(['diff']);
    expect(togglePane(on, 'terminal').visible).toEqual(['diff', 'terminal']);
  });

  it('reorders side panes by drag target', () => {
    const moved = movePane(DEFAULT_PANEL_LAYOUT, 'file', 'diff');
    expect(moved.order).toEqual(['file', 'diff', 'terminal']);
    expect(movePane(DEFAULT_PANEL_LAYOUT, 'diff', 'diff')).toBe(DEFAULT_PANEL_LAYOUT);
  });
});
