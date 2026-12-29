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
 * binding they also fire while an input is focused. The caller binds
 * this on the Desktop/local surface only — on Web the same chords
 * collide with browser shortcuts and DESIGN.md §5.2 leaves Web
 * behavior undecided, so Web does not bind them (the header icon and
 * entry list remain the Web entry points).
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

/** Right-sidebar width: user-draggable from the left edge. The
 *  collapse toggle lives in the session header and never moves;
 *  collapse/expand keeps the user's width. */
export const WORKSPACE_WIDTH_DEFAULT = 320;
export const WORKSPACE_WIDTH_MIN = 260;
export const WORKSPACE_WIDTH_MAX = 720;
export const WORKSPACE_WIDTH_STORAGE_KEY = 'ocean.workspace-width';

export function clampWorkspaceWidth(width: number): number {
  if (!Number.isFinite(width)) return WORKSPACE_WIDTH_DEFAULT;
  return Math.min(WORKSPACE_WIDTH_MAX,
    Math.max(WORKSPACE_WIDTH_MIN, Math.round(width)));
}

/** Dragging the left edge left widens the sidebar. */
export function workspaceWidthFromDrag(
  startWidth: number, startX: number, clientX: number,
): number {
  return clampWorkspaceWidth(startWidth + (startX - clientX));
}

export function loadWorkspaceWidth(
  storage: Pick<Storage, 'getItem'> | undefined,
): number {
  try {
    const raw = storage?.getItem(WORKSPACE_WIDTH_STORAGE_KEY);
    return raw ? clampWorkspaceWidth(Number(raw)) : WORKSPACE_WIDTH_DEFAULT;
  } catch {
    return WORKSPACE_WIDTH_DEFAULT;
  }
}

export function saveWorkspaceWidth(
  storage: Pick<Storage, 'setItem'> | undefined, width: number,
): void {
  try {
    storage?.setItem(WORKSPACE_WIDTH_STORAGE_KEY,
      String(clampWorkspaceWidth(width)));
  } catch {
    // Storage unavailable (private mode): width still holds in state.
  }
}
