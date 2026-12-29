import { describe, expect, it } from 'vitest';
import {
  closeOtherWorkspaceTabs, closeWorkspaceTab, closeWorkspaceTabsToRight,
  initialWorkspaceTabsState, matchWorkspaceShortcut, moveWorkspaceTab,
  openWorkspaceTab, WORKSPACE_ENTRY_ORDER, WORKSPACE_PLUS_ORDER,
  WORKSPACE_TAB_SHORTCUTS,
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
