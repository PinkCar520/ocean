import { describe, expect, it } from 'vitest';
import {
  closeOtherWorkspaceTabs, closeWorkspaceTab, closeWorkspaceTabsToRight,
  initialWorkspaceTabsState, matchWorkspaceShortcut, moveWorkspaceTab,
  clampWorkspaceWidth, loadWorkspaceWidth, openWorkspaceTab,
  saveWorkspaceWidth, workspaceWidthFromDrag, WORKSPACE_ENTRY_ORDER,
  WORKSPACE_PLUS_ORDER, WORKSPACE_TAB_SHORTCUTS, WORKSPACE_WIDTH_DEFAULT,
  WORKSPACE_WIDTH_MAX, WORKSPACE_WIDTH_MIN, workspaceWidthMax,
} from './workspace-tabs';

describe('workspace tabs state', () => {
  it('entry order and shortcuts match DESIGN.md §5.2', () => {
    expect(WORKSPACE_ENTRY_ORDER).toEqual([
      'changes', 'browser', 'files', 'terminal', 'side-chat', 'ios-simulator',
    ]);
    expect(WORKSPACE_PLUS_ORDER).toEqual([
      'changes', 'browser', 'files', 'terminal', 'ios-simulator',
    ]);
    expect(WORKSPACE_TAB_SHORTCUTS).toEqual({
      changes: '⇧⌘D', browser: '⇧⌘B', files: '⇧⌘F',
      terminal: '⌘J', 'side-chat': '⌘;', 'ios-simulator': null,
    });
  });

  it('opening focuses an existing tab instead of duplicating it', () => {
    let state = openWorkspaceTab(initialWorkspaceTabsState, 'files');
    state = openWorkspaceTab(state, 'terminal');
    state = openWorkspaceTab(state, 'files');
    expect(state).toEqual({ tabs: ['files', 'terminal'], active: 'files' });
  });

  it('closing the active tab activates its neighbour', () => {
    let state = openWorkspaceTab(initialWorkspaceTabsState, 'changes');
    state = openWorkspaceTab(state, 'files');
    state = openWorkspaceTab(state, 'terminal');
    state = closeWorkspaceTab(state, 'terminal');
    expect(state).toEqual({ tabs: ['changes', 'files'], active: 'files' });
    state = closeWorkspaceTab(state, 'changes');
    expect(state).toEqual({ tabs: ['files'], active: 'files' });
    state = closeWorkspaceTab(state, 'files');
    expect(state).toEqual({ tabs: [], active: null });
  });

  it('close others / close right / move keep a valid active tab', () => {
    let state = initialWorkspaceTabsState;
    for (const kind of WORKSPACE_ENTRY_ORDER) state = openWorkspaceTab(state, kind);
    expect(closeOtherWorkspaceTabs(state, 'files'))
      .toEqual({ tabs: ['files'], active: 'files' });
    expect(closeWorkspaceTabsToRight(state, 'files').tabs)
      .toEqual(['changes', 'browser', 'files']);
    expect(moveWorkspaceTab(state, 'ios-simulator', 'changes').tabs[0])
      .toBe('ios-simulator');
  });
});

describe('matchWorkspaceShortcut', () => {
  const base = { metaKey: true, ctrlKey: false, shiftKey: false, altKey: false };
  it('matches the §5.1/§5.2 chords', () => {
    expect(matchWorkspaceShortcut({ ...base, shiftKey: true, key: 'A' }))
      .toEqual({ type: 'activity-panel' });
    expect(matchWorkspaceShortcut({ ...base, shiftKey: true, key: 'D' }))
      .toEqual({ type: 'open-tab', kind: 'changes' });
    expect(matchWorkspaceShortcut({ ...base, shiftKey: true, key: 'B' }))
      .toEqual({ type: 'open-tab', kind: 'browser' });
    expect(matchWorkspaceShortcut({ ...base, shiftKey: true, key: 'F' }))
      .toEqual({ type: 'open-tab', kind: 'files' });
    expect(matchWorkspaceShortcut({ ...base, key: 'j' }))
      .toEqual({ type: 'open-tab', kind: 'terminal' });
    expect(matchWorkspaceShortcut({ ...base, key: ';' }))
      .toEqual({ type: 'open-tab', kind: 'side-chat' });
  });

  it('ignores plain typing, alt chords and IME composition', () => {
    expect(matchWorkspaceShortcut({ ...base, metaKey: false, key: 'j' })).toBeNull();
    expect(matchWorkspaceShortcut({ ...base, altKey: true, key: 'j' })).toBeNull();
    expect(matchWorkspaceShortcut({ ...base, key: 'j', isComposing: true })).toBeNull();
    // ⌘F stays conversation find; only ⇧⌘F opens Files.
    expect(matchWorkspaceShortcut({ ...base, key: 'f' })).toBeNull();
  });
});

describe('workspace width', () => {
  it('defaults to 600 and clamps to min/max bounds', () => {
    expect(WORKSPACE_WIDTH_DEFAULT).toBe(600);
    expect(WORKSPACE_WIDTH_MIN).toBe(420);
    expect(WORKSPACE_WIDTH_MAX).toBe(900);
    expect(clampWorkspaceWidth(100)).toBe(WORKSPACE_WIDTH_MIN);
    expect(clampWorkspaceWidth(2000)).toBe(WORKSPACE_WIDTH_MAX);
    expect(clampWorkspaceWidth(600)).toBe(600);
    expect(clampWorkspaceWidth(Number.NaN)).toBe(WORKSPACE_WIDTH_DEFAULT);
  });

  it('never exceeds 60% of the window', () => {
    expect(workspaceWidthMax(1000)).toBe(600);
    expect(workspaceWidthMax(2000)).toBe(900);
    expect(clampWorkspaceWidth(900, 1000)).toBe(600);
    expect(clampWorkspaceWidth(600, 800)).toBe(480);
    expect(loadWorkspaceWidth(undefined, 800)).toBe(480);
  });

  it('dragging the left edge left widens, right narrows, clamped', () => {
    expect(workspaceWidthFromDrag(600, 1000, 900)).toBe(700);
    expect(workspaceWidthFromDrag(600, 1000, 1400)).toBe(420);
    expect(workspaceWidthFromDrag(900, 1000, 0)).toBe(900);
    expect(workspaceWidthFromDrag(600, 1000, 0, 1200)).toBe(720);
  });

  it('persists and reloads the user width', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    };
    expect(loadWorkspaceWidth(storage)).toBe(WORKSPACE_WIDTH_DEFAULT);
    saveWorkspaceWidth(storage, 480);
    expect(loadWorkspaceWidth(storage)).toBe(480);
    saveWorkspaceWidth(storage, 9999);
    expect(loadWorkspaceWidth(storage)).toBe(WORKSPACE_WIDTH_MAX);
    expect(loadWorkspaceWidth(undefined)).toBe(WORKSPACE_WIDTH_DEFAULT);
  });
});
