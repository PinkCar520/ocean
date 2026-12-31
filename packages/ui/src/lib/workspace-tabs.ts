/**
 * Workspace tab bar state (DESIGN.md §5.2): the right sidebar is a
 * multi-tab workspace. Tabs are instances: side chat is
 * multi-instance (one tab per side chat session), every other kind
 * is a singleton — opening it again focuses its tab.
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

/**
 * Entry set for the current conversation state (DESIGN.md §5.2).
 * A started conversation shows the full entry list. A new-chat draft
 * shows workspace tools only: Changes and Side chat join after the
 * first message is sent. A bound local folder gets Files / Terminal /
 * Browser, plus iOS Simulator only when an iOS project or a usable
 * simulator is detected; a bound cloud repository gets read-only
 * Files and Browser (Terminal / iOS Simulator are absent, not
 * disabled). An unbound draft shows no entry group at all — the
 * caller renders the pick-a-folder/repository guidance instead.
 */
export function iosDetectionApplies(
  detected: { workspace: string; detected: boolean } | null,
  workspace: string | undefined,
): boolean {
  return detected !== null && workspace !== undefined
    && detected.workspace === workspace && detected.detected;
}

export function workspaceEntryKinds(input: {
  started: boolean;
  environment: 'local' | 'cloud';
  bound: boolean;
  iosDetected?: boolean;
}): WorkspaceTabKind[] {
  if (input.started) return [...WORKSPACE_ENTRY_ORDER];
  if (!input.bound) return [];
  const kinds: WorkspaceTabKind[] = input.environment === 'local'
    ? ['browser', 'files', 'terminal']
    : ['browser', 'files'];
  if (input.environment === 'local' && input.iosDetected) {
    kinds.push('ios-simulator');
  }
  return WORKSPACE_ENTRY_ORDER.filter((kind) => kinds.includes(kind));
}

/** "+" menu rows for an entry set, preserving the §5.2 menu order;
 *  the separator row exists only when Side chat is in the set. */
export function workspacePlusKinds(
  available: readonly WorkspaceTabKind[],
): { kinds: WorkspaceTabKind[]; separatorKind: WorkspaceTabKind | null } {
  return {
    kinds: WORKSPACE_PLUS_ORDER.filter((kind) => available.includes(kind)),
    separatorKind: available.includes(WORKSPACE_PLUS_SEPARATOR_KIND)
      ? WORKSPACE_PLUS_SEPARATOR_KIND : null,
  };
}

/** Root / `ios/` entry names that mark a workspace as an iOS project. */
export function isIosProjectEntryName(name: string): boolean {
  return name.endsWith('.xcodeproj') || name.endsWith('.xcworkspace')
    || name === 'Podfile' || name === 'Package.swift'
    || name === 'project.yml' || name === 'Project.swift';
}

export function hasIosProjectMarkers(names: readonly string[]): boolean {
  return names.some(isIosProjectEntryName);
}

/**
 * One open tab instance. Singleton kinds use their kind as the id;
 * side chat tabs are multi-instance, one per side chat session,
 * id `side-chat:<chatId>` with the chat title carried on the tab.
 */
export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  /** Side chat tabs only: the chat this tab instance shows. */
  sideChatId?: string;
  /** Side chat tabs only: first-question title ('' = untitled). */
  title?: string;
}

export interface WorkspaceTabsState {
  tabs: WorkspaceTab[];
  /** Active tab id, not kind: side chat instances share a kind. */
  active: string | null;
}

export const initialWorkspaceTabsState: WorkspaceTabsState = {
  tabs: [], active: null,
};

export function sideChatTabId(chatId: string): string {
  return `side-chat:${chatId}`;
}

/** Open (or focus) a singleton kind tab. Side chat goes through
 *  openSideChatTab: it is the one multi-instance kind. */
export function openWorkspaceTab(
  state: WorkspaceTabsState, kind: WorkspaceTabKind,
): WorkspaceTabsState {
  if (kind === 'side-chat') return state;
  return state.tabs.some((tab) => tab.id === kind)
    ? { tabs: state.tabs, active: kind }
    : { tabs: [...state.tabs, { id: kind, kind }], active: kind };
}

/** Open (or focus) the tab instance for one side chat. */
export function openSideChatTab(
  state: WorkspaceTabsState, chatId: string, title = '',
): WorkspaceTabsState {
  const id = sideChatTabId(chatId);
  const existing = state.tabs.find((tab) => tab.id === id);
  if (existing) {
    return {
      tabs: title && existing.title !== title
        ? state.tabs.map((tab) => (tab.id === id ? { ...tab, title } : tab))
        : state.tabs,
      active: id,
    };
  }
  return {
    tabs: [...state.tabs, { id, kind: 'side-chat', sideChatId: chatId, title }],
    active: id,
  };
}

/** Retitle a side chat tab when its first question lands. */
export function retitleSideChatTab(
  state: WorkspaceTabsState, chatId: string, title: string,
): WorkspaceTabsState {
  const id = sideChatTabId(chatId);
  if (!state.tabs.some((tab) => tab.id === id && tab.title !== title)) {
    return state;
  }
  return {
    ...state,
    tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, title } : tab)),
  };
}

export function closeWorkspaceTab(
  state: WorkspaceTabsState, tabId: string,
): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index === -1) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  const active = state.active !== tabId
    ? state.active
    : tabs[Math.min(index, tabs.length - 1)]?.id ?? null;
  return { tabs, active };
}

export function closeOtherWorkspaceTabs(
  state: WorkspaceTabsState, tabId: string,
): WorkspaceTabsState {
  const tab = state.tabs.find((entry) => entry.id === tabId);
  return tab ? { tabs: [tab], active: tabId } : state;
}

export function closeWorkspaceTabsToRight(
  state: WorkspaceTabsState, tabId: string,
): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index === -1) return state;
  const tabs = state.tabs.slice(0, index + 1);
  return {
    tabs,
    active: state.active && tabs.some((tab) => tab.id === state.active)
      ? state.active : tabId,
  };
}

export function moveWorkspaceTab(
  state: WorkspaceTabsState,
  tabId: string,
  targetTabId: string,
): WorkspaceTabsState {
  const from = state.tabs.findIndex((tab) => tab.id === tabId);
  const to = state.tabs.findIndex((tab) => tab.id === targetTabId);
  if (from === -1 || to === -1 || from === to) return state;
  const tabs = [...state.tabs];
  const [moved] = tabs.splice(from, 1);
  tabs.splice(to, 0, moved);
  return { tabs, active: state.active };
}

/**
 * Drop open tabs that left the entry set (draft environment switch,
 * folder/repository unbound, iOS detection lost) so a hidden kind
 * never stays on screen. `keep` exempts kinds hosting content that
 * is not an entry (the attachment preview in Files). Returns the
 * same state object when nothing is pruned.
 */
export function pruneWorkspaceTabs(
  state: WorkspaceTabsState,
  available: readonly WorkspaceTabKind[],
  keep: readonly WorkspaceTabKind[] = [],
  protectedKinds: readonly WorkspaceTabKind[] = [],
): WorkspaceTabsState {
  // Protected kinds host live state (a running terminal or side
  // chat, unsaved file drafts): an entry-set shrink must not end or
  // discard them silently, so their tabs survive pruning until the
  // host clears the protection.
  const tabs = state.tabs.filter(
    (tab) => available.includes(tab.kind) || keep.includes(tab.kind)
      || protectedKinds.includes(tab.kind));
  if (tabs.length === state.tabs.length) return state;
  return {
    tabs,
    active: state.active && tabs.some((tab) => tab.id === state.active)
      ? state.active : tabs.at(-1)?.id ?? null,
  };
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

/**
 * Whether a matched chord may trigger now: the activity panel only
 * once the conversation has started (§5.1), a tab only while its
 * kind is in the current entry set (§5.2 draft rules) — a draft
 * ⇧⌘D / ⌘; (or cloud-draft ⌘J) is not intercepted, so the browser
 * and composer keep the chord.
 */
export function workspaceShortcutAllowed(
  action: WorkspaceShortcutAction,
  input: {
    activityAvailable: boolean;
    availableKinds: readonly WorkspaceTabKind[];
  },
): boolean {
  return action.type === 'activity-panel'
    ? input.activityAvailable
    : input.availableKinds.includes(action.kind);
}

/** Right-sidebar width: default 600px, user-draggable from the left
 *  edge, normally 420–900px, capped at 60% of the window and by the
 *  space needed for the chat pane. The collapse toggle
 *  lives in the session header and never moves; the width persists
 *  across collapse/expand and reloads. */
export const WORKSPACE_WIDTH_DEFAULT = 600;
export const WORKSPACE_WIDTH_MIN = 420;
export const WORKSPACE_WIDTH_MAX = 900;
export const WORKSPACE_WIDTH_MAX_VIEWPORT_RATIO = 0.6;
export const CHAT_PANE_MIN_WIDTH = 480;
export const WORKSPACE_WIDTH_STORAGE_KEY = 'ocean.workspace-width';

/** Upper bound after reserving chat space in the session container. */
export function workspaceWidthMax(viewportWidth?: number, availableWidth?: number): number {
  if (!viewportWidth || !Number.isFinite(viewportWidth)) {
    return WORKSPACE_WIDTH_MAX;
  }
  return Math.max(0, Math.min(WORKSPACE_WIDTH_MAX,
    Math.floor(viewportWidth * WORKSPACE_WIDTH_MAX_VIEWPORT_RATIO),
    availableWidth === undefined ? Infinity : Math.floor(availableWidth - CHAT_PANE_MIN_WIDTH)));
}

export function clampWorkspaceWidth(
  width: number, viewportWidth?: number, availableWidth?: number,
): number {
  const max = workspaceWidthMax(viewportWidth, availableWidth);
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

/** Per-conversation tab snapshot: switching sessions and back
 *  restores that conversation's tab set and active tab. */
export function workspaceTabsStorageKey(scope: string): string {
  return `ocean.workspace-tabs:${scope}`;
}

export function serializeWorkspaceTabsState(
  state: WorkspaceTabsState,
): string {
  return JSON.stringify(state);
}

const WORKSPACE_TAB_KINDS: readonly WorkspaceTabKind[] = WORKSPACE_ENTRY_ORDER;

/** Tolerant parse: corrupt or foreign storage yields no snapshot. */
export function parseWorkspaceTabsState(
  raw: string | null | undefined,
): WorkspaceTabsState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceTabsState>;
    if (!Array.isArray(parsed.tabs)) return null;
    const tabs: WorkspaceTab[] = [];
    const seen = new Set<string>();
    for (const rawTab of parsed.tabs) {
      const tab = rawTab as Partial<WorkspaceTab>;
      if (!tab || typeof tab.id !== 'string'
          || !WORKSPACE_TAB_KINDS.includes(tab.kind as WorkspaceTabKind)
          || seen.has(tab.id)) continue;
      if (tab.kind === 'side-chat'
          && (typeof tab.sideChatId !== 'string'
            || tab.id !== sideChatTabId(tab.sideChatId))) continue;
      if (tab.kind !== 'side-chat' && tab.id !== tab.kind) continue;
      seen.add(tab.id);
      tabs.push({
        id: tab.id,
        kind: tab.kind as WorkspaceTabKind,
        ...(tab.kind === 'side-chat'
          ? {
              sideChatId: tab.sideChatId,
              title: typeof tab.title === 'string' ? tab.title : '',
            }
          : {}),
      });
    }
    const active = typeof parsed.active === 'string'
      && tabs.some((tab) => tab.id === parsed.active)
      ? parsed.active
      : tabs.at(-1)?.id ?? null;
    return { tabs, active };
  } catch {
    return null;
  }
}
