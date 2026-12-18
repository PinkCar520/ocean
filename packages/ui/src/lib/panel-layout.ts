/**
 * Local session panel layout (unified entry phase two, panels):
 * pure layout state for the Desktop local session split view.
 * Chat stays the primary pane; diff, terminal activity, files and
 * plan steps live in a reorderable side column. Layout persists in
 * localStorage on the Desktop renderer; Web never mounts the panel.
 */

export type SidePaneId = 'diff' | 'terminal' | 'file' | 'plan';

export const SIDE_PANE_IDS: SidePaneId[] = ['diff', 'terminal', 'file', 'plan'];

export interface PanelLayout {
  /** Side panes in display order. */
  order: SidePaneId[];
  /** Side panes currently shown. */
  visible: SidePaneId[];
  /** Chat pane width as a percentage of the split area. */
  chatPercent: number;
}

export const DEFAULT_PANEL_LAYOUT: PanelLayout = {
  order: [...SIDE_PANE_IDS],
  visible: ['diff', 'plan'],
  chatPercent: 58,
};

export const PANEL_LAYOUT_STORAGE_KEY = 'ocean_local_panel_layout';

const MIN_CHAT_PERCENT = 30;
const MAX_CHAT_PERCENT = 80;

export function clampChatPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PANEL_LAYOUT.chatPercent;
  return Math.min(MAX_CHAT_PERCENT, Math.max(MIN_CHAT_PERCENT, Math.round(value)));
}

function isSidePaneId(value: unknown): value is SidePaneId {
  return typeof value === 'string' && (SIDE_PANE_IDS as string[]).includes(value);
}

/** Parse persisted layout; anything malformed falls back to defaults,
 * unknown pane ids are dropped and missing ones appended. */
export function parsePanelLayout(raw: string | null): PanelLayout {
  if (!raw) return { ...DEFAULT_PANEL_LAYOUT, order: [...SIDE_PANE_IDS] };
  try {
    const parsed = JSON.parse(raw) as Partial<PanelLayout>;
    const order = Array.isArray(parsed.order)
      ? [...new Set(parsed.order.filter(isSidePaneId))]
      : [];
    for (const id of SIDE_PANE_IDS) if (!order.includes(id)) order.push(id);
    const visible = Array.isArray(parsed.visible)
      ? [...new Set(parsed.visible.filter(isSidePaneId))]
      : [...DEFAULT_PANEL_LAYOUT.visible];
    return {
      order,
      visible,
      chatPercent: clampChatPercent(
        typeof parsed.chatPercent === 'number'
          ? parsed.chatPercent : DEFAULT_PANEL_LAYOUT.chatPercent),
    };
  } catch {
    return { ...DEFAULT_PANEL_LAYOUT, order: [...SIDE_PANE_IDS] };
  }
}

export function togglePane(layout: PanelLayout, pane: SidePaneId): PanelLayout {
  const visible = layout.visible.includes(pane)
    ? layout.visible.filter((id) => id !== pane)
    : [...layout.visible, pane];
  return { ...layout, visible };
}

/** Move a side pane to the position of another (drag reorder). */
export function movePane(
  layout: PanelLayout, pane: SidePaneId, target: SidePaneId,
): PanelLayout {
  if (pane === target) return layout;
  const order = layout.order.filter((id) => id !== pane);
  const index = order.indexOf(target);
  if (index < 0) return layout;
  order.splice(index, 0, pane);
  return { ...layout, order };
}

export function loadPanelLayout(): PanelLayout {
  try {
    return parsePanelLayout(localStorage.getItem(PANEL_LAYOUT_STORAGE_KEY));
  } catch {
    return parsePanelLayout(null);
  }
}

export function savePanelLayout(layout: PanelLayout): void {
  try {
    localStorage.setItem(PANEL_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    /* storage unavailable: layout stays session-only */
  }
}
