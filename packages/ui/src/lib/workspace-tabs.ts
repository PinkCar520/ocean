/**
 * Workspace tab bar state (DESIGN.md §5.2): the right sidebar is a
 * multi-tab workspace. Tab kinds are singletons — opening a kind that
 * is already open focuses its tab instead of duplicating it.
 */

export type WorkspaceTabKind =
  | 'changes' | 'browser' | 'files' | 'terminal' | 'side-chat' | 'ios-simulator';

/** Default entry list order (§5.2). */
export const WORKSPACE_ENTRY_ORDER: readonly WorkspaceTabKind[] = [
  'changes', 'browser', 'files', 'terminal', 'side-chat', 'ios-simulator',
];

/** "+" menu order: side chat sits below the separator. */
export const WORKSPACE_PLUS_ORDER: readonly WorkspaceTabKind[] = [
  'changes', 'browser', 'files', 'terminal', 'ios-simulator',
];
export const WORKSPACE_PLUS_SEPARATOR_KIND: WorkspaceTabKind = 'side-chat';

/** Shortcut labels shown in the entry list / "+" menu. iOS Simulator
 *  has none (DESIGN.md §5.2 leaves it undecided). */
export const WORKSPACE_TAB_SHORTCUTS: Record<WorkspaceTabKind, string | null> = {
  changes: '⇧⌘D',
  browser: '⇧⌘B',
  files: '⇧⌘F',
  terminal: '⌘J',
  'side-chat': '⌘;',
  'ios-simulator': null,
};

export const ACTIVITY_PANEL_SHORTCUT = '⇧⌘A';

export interface WorkspaceTabsState {
  tabs: WorkspaceTabKind[];
  active: WorkspaceTabKind | null;
}

export const initialWorkspaceTabsState: WorkspaceTabsState = {
  tabs: [], active: null,
};

export function openWorkspaceTab(
  state: WorkspaceTabsState, kind: WorkspaceTabKind,
): WorkspaceTabsState {
  return state.tabs.includes(kind)
    ? { tabs: state.tabs, active: kind }
    : { tabs: [...state.tabs, kind], active: kind };
}

export function closeWorkspaceTab(
  state: WorkspaceTabsState, kind: WorkspaceTabKind,
): WorkspaceTabsState {
  const index = state.tabs.indexOf(kind);
  if (index === -1) return state;
  const tabs = state.tabs.filter((tab) => tab !== kind);
  const active = state.active !== kind
    ? state.active
    : tabs[Math.min(index, tabs.length - 1)] ?? null;
  return { tabs, active };
}

export function closeOtherWorkspaceTabs(
  state: WorkspaceTabsState, kind: WorkspaceTabKind,
): WorkspaceTabsState {
  return state.tabs.includes(kind) ? { tabs: [kind], active: kind } : state;
}

export function closeWorkspaceTabsToRight(
  state: WorkspaceTabsState, kind: WorkspaceTabKind,
): WorkspaceTabsState {
  const index = state.tabs.indexOf(kind);
  if (index === -1) return state;
  const tabs = state.tabs.slice(0, index + 1);
  return {
    tabs,
    active: state.active && tabs.includes(state.active) ? state.active : kind,
  };
}

export function moveWorkspaceTab(
  state: WorkspaceTabsState,
  kind: WorkspaceTabKind,
  target: WorkspaceTabKind,
): WorkspaceTabsState {
  const from = state.tabs.indexOf(kind);
  const to = state.tabs.indexOf(target);
  if (from === -1 || to === -1 || from === to) return state;
  const tabs = [...state.tabs];
  tabs.splice(from, 1);
  tabs.splice(to, 0, kind);
  return { tabs, active: state.active };
}

export interface ShortcutEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
}

export type WorkspaceShortcutAction =
  | { type: 'activity-panel' }
  | { type: 'open-tab'; kind: WorkspaceTabKind };

/**
 * Match the §5.1/§5.2 shortcuts. Modifier combinations only, so plain
 * typing in the composer never triggers them; like the existing ⌘K
 * binding they also fire while an input is focused. Bound identically
 * on Desktop and Web (DESIGN.md §5.2): the labels in the entry list
 * and "+" menu are true on both surfaces, and the chords are
 * intercepted only while the app page has focus. The one gate is the
 * activity panel in a new-chat draft, where ⇧⌘A must not trigger
 * (§5.1); the caller checks that before preventDefault.
 */
export function matchWorkspaceShortcut(
  event: ShortcutEventLike,
): WorkspaceShortcutAction | null {
  if (event.isComposing || event.altKey) return null;
  if (!event.metaKey && !event.ctrlKey) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey) {
    if (key === 'a') return { type: 'activity-panel' };
    if (key === 'd') return { type: 'open-tab', kind: 'changes' };
    if (key === 'b') return { type: 'open-tab', kind: 'browser' };
    if (key === 'f') return { type: 'open-tab', kind: 'files' };
    return null;
  }
  if (key === 'j') return { type: 'open-tab', kind: 'terminal' };
  if (key === ';') return { type: 'open-tab', kind: 'side-chat' };
  return null;
}

/** Right-sidebar width: default 600px, user-draggable from the left
 *  edge, 420–900px and never wider than 60% of the window. The collapse toggle
 *  lives in the session header and never moves; the width persists
 *  across collapse/expand and reloads. */
export const WORKSPACE_WIDTH_DEFAULT = 600;
export const WORKSPACE_WIDTH_MIN = 420;
export const WORKSPACE_WIDTH_MAX = 900;
export const WORKSPACE_WIDTH_MAX_VIEWPORT_RATIO = 0.6;
export const WORKSPACE_WIDTH_STORAGE_KEY = 'ocean.workspace-width';

/** Effective upper bound for a window width (60% of the window). */
export function workspaceWidthMax(viewportWidth?: number): number {
  if (!viewportWidth || !Number.isFinite(viewportWidth)) {
    return WORKSPACE_WIDTH_MAX;
  }
  return Math.min(WORKSPACE_WIDTH_MAX,
    Math.floor(viewportWidth * WORKSPACE_WIDTH_MAX_VIEWPORT_RATIO));
}

export function clampWorkspaceWidth(
  width: number, viewportWidth?: number,
): number {
  const max = workspaceWidthMax(viewportWidth);
  const min = Math.min(WORKSPACE_WIDTH_MIN, max);
  if (!Number.isFinite(width)) return Math.min(WORKSPACE_WIDTH_DEFAULT, max);
  return Math.min(max, Math.max(min, Math.round(width)));
}

/** Dragging the left edge left widens the sidebar. */
export function workspaceWidthFromDrag(
  startWidth: number, startX: number, clientX: number,
  viewportWidth?: number,
): number {
  return clampWorkspaceWidth(startWidth + (startX - clientX), viewportWidth);
}

export function loadWorkspaceWidth(
  storage: Pick<Storage, 'getItem'> | undefined, viewportWidth?: number,
): number {
  try {
    const raw = storage?.getItem(WORKSPACE_WIDTH_STORAGE_KEY);
    return raw
      ? clampWorkspaceWidth(Number(raw), viewportWidth)
      : clampWorkspaceWidth(WORKSPACE_WIDTH_DEFAULT, viewportWidth);
  } catch {
    return clampWorkspaceWidth(WORKSPACE_WIDTH_DEFAULT, viewportWidth);
  }
}

export function saveWorkspaceWidth(
  storage: Pick<Storage, 'setItem'> | undefined, width: number,
  viewportWidth?: number,
): void {
  try {
    storage?.setItem(WORKSPACE_WIDTH_STORAGE_KEY,
      String(clampWorkspaceWidth(width, viewportWidth)));
  } catch {
    // Storage unavailable (private mode): width still holds in state.
  }
}
