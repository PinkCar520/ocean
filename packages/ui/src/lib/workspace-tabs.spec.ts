import { describe, expect, it } from 'vitest';
import {
  closeOtherWorkspaceTabs, closeWorkspaceTab, closeWorkspaceTabsToRight,
  hasIosProjectMarkers, initialWorkspaceTabsState, matchWorkspaceShortcut,
  moveWorkspaceTab, clampWorkspaceWidth, loadWorkspaceWidth,
  iosDetectionApplies, openSideChatTab, openWorkspaceTab, pruneWorkspaceTabs,
  retitleSideChatTab, saveWorkspaceWidth, sideChatTabId,
  workspaceEntryKinds, workspacePlusKinds, workspaceShortcutAllowed,
  workspaceWidthFromDrag, WORKSPACE_ENTRY_ORDER,
  parseWorkspaceTabsState, serializeWorkspaceTabsState,
  workspaceTabsStorageKey,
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

  it('opening a singleton kind focuses its tab instead of duplicating it', () => {
    let state = openWorkspaceTab(initialWorkspaceTabsState, 'files');
    state = openWorkspaceTab(state, 'terminal');
    state = openWorkspaceTab(state, 'files');
    expect(state.tabs.map((tab) => tab.id)).toEqual(['files', 'terminal']);
    expect(state.active).toBe('files');
  });

  it('side chat is multi-instance: one tab per chat, titled by first question', () => {
    let state = openSideChatTab(initialWorkspaceTabsState, 'chat-1');
    state = openSideChatTab(state, 'chat-2', '第二个问题');
    state = openWorkspaceTab(state, 'files');
    // Reopening a chat focuses its instance, never duplicates it.
    state = openSideChatTab(state, 'chat-1', '第一个问题');
    expect(state.tabs.map((tab) => tab.id)).toEqual([
      sideChatTabId('chat-1'), sideChatTabId('chat-2'), 'files',
    ]);
    expect(state.active).toBe(sideChatTabId('chat-1'));
    expect(state.tabs[0]).toMatchObject({
      kind: 'side-chat', sideChatId: 'chat-1', title: '第一个问题',
    });
    // The singleton opener never creates a side chat tab.
    expect(openWorkspaceTab(state, 'side-chat')).toBe(state);
    // First question retitles in place.
    state = retitleSideChatTab(state, 'chat-2', '改名后的问题');
    expect(state.tabs[1].title).toBe('改名后的问题');
  });

  it('closing the active tab activates its neighbour', () => {
    let state = openWorkspaceTab(initialWorkspaceTabsState, 'changes');
    state = openWorkspaceTab(state, 'files');
    state = openSideChatTab(state, 'chat-1');
    state = closeWorkspaceTab(state, sideChatTabId('chat-1'));
    expect(state.tabs.map((tab) => tab.id)).toEqual(['changes', 'files']);
    expect(state.active).toBe('files');
    state = closeWorkspaceTab(state, 'changes');
    expect(state.active).toBe('files');
    state = closeWorkspaceTab(state, 'files');
    expect(state).toEqual({ tabs: [], active: null });
  });

  it('close others / close right / move keep a valid active tab', () => {
    let state = initialWorkspaceTabsState;
    for (const kind of WORKSPACE_ENTRY_ORDER) {
      state = kind === 'side-chat'
        ? openSideChatTab(state, 'chat-1')
        : openWorkspaceTab(state, kind);
    }
    expect(closeOtherWorkspaceTabs(state, 'files').tabs.map((tab) => tab.id))
      .toEqual(['files']);
    expect(closeWorkspaceTabsToRight(state, 'files').tabs.map((tab) => tab.id))
      .toEqual(['changes', 'browser', 'files']);
    expect(moveWorkspaceTab(state, 'ios-simulator', 'changes').tabs[0].id)
      .toBe('ios-simulator');
    expect(moveWorkspaceTab(
      state, sideChatTabId('chat-1'), 'changes').tabs[0].sideChatId)
      .toBe('chat-1');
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

describe('draft workspace entry set (§5.2)', () => {
  it('bound local draft: workspace tools only, iOS on detection', () => {
    expect(workspaceEntryKinds({
      started: false, environment: 'local', bound: true,
    })).toEqual(['browser', 'files', 'terminal']);
    expect(workspaceEntryKinds({
      started: false, environment: 'local', bound: true,
      iosDetected: true,
    })).toEqual(['browser', 'files', 'terminal', 'ios-simulator']);
  });

  it('bound cloud draft: read-only Files + Browser, no Terminal/Simulator', () => {
    expect(workspaceEntryKinds({
      started: false, environment: 'cloud', bound: true,
      iosDetected: true,
    })).toEqual(['browser', 'files']);
  });

  it('unbound draft lists nothing; started completes the full set', () => {
    expect(workspaceEntryKinds({
      started: false, environment: 'local', bound: false,
    })).toEqual([]);
    expect(workspaceEntryKinds({
      started: false, environment: 'cloud', bound: false,
    })).toEqual([]);
    for (const environment of ['local', 'cloud'] as const) {
      expect(workspaceEntryKinds({
        started: true, environment, bound: false,
      })).toEqual([...WORKSPACE_ENTRY_ORDER]);
    }
  });

  it('"+" menu follows the entry set, separator only with Side chat', () => {
    expect(workspacePlusKinds(['browser', 'files', 'terminal']))
      .toEqual({ kinds: ['browser', 'files', 'terminal'], separatorKind: null });
    expect(workspacePlusKinds(['browser', 'files']))
      .toEqual({ kinds: ['browser', 'files'], separatorKind: null });
    expect(workspacePlusKinds([...WORKSPACE_ENTRY_ORDER])).toEqual({
      kinds: [...WORKSPACE_PLUS_ORDER], separatorKind: 'side-chat',
    });
    expect(workspacePlusKinds([]))
      .toEqual({ kinds: [], separatorKind: null });
  });

  it('draft shortcuts: ⇧⌘D / ⌘; never, cloud ⌘J never, tools yes', () => {
    const localDraft = workspaceEntryKinds({
      started: false, environment: 'local', bound: true,
    });
    const cloudDraft = workspaceEntryKinds({
      started: false, environment: 'cloud', bound: true,
    });
    const gate = (kind: Parameters<typeof workspaceShortcutAllowed>[0],
      availableKinds: typeof localDraft) => workspaceShortcutAllowed(
      kind, { activityAvailable: false, availableKinds });
    expect(gate({ type: 'open-tab', kind: 'changes' }, localDraft)).toBe(false);
    expect(gate({ type: 'open-tab', kind: 'side-chat' }, localDraft)).toBe(false);
    expect(gate({ type: 'open-tab', kind: 'terminal' }, localDraft)).toBe(true);
    expect(gate({ type: 'open-tab', kind: 'terminal' }, cloudDraft)).toBe(false);
    expect(gate({ type: 'open-tab', kind: 'ios-simulator' }, cloudDraft)).toBe(false);
    expect(gate({ type: 'open-tab', kind: 'files' }, cloudDraft)).toBe(true);
    expect(gate({ type: 'open-tab', kind: 'browser' }, [])).toBe(false);
    expect(workspaceShortcutAllowed(
      { type: 'activity-panel' },
      { activityAvailable: false, availableKinds: localDraft })).toBe(false);
    expect(workspaceShortcutAllowed(
      { type: 'activity-panel' },
      { activityAvailable: true, availableKinds: localDraft })).toBe(true);
  });

  it('prunes open tabs that leave the set, keeps the preview exemption', () => {
    let state = initialWorkspaceTabsState;
    for (const kind of ['files', 'terminal', 'ios-simulator'] as const) {
      state = openWorkspaceTab(state, kind);
    }
    // Local draft → cloud draft switch closes Terminal / Simulator.
    expect(pruneWorkspaceTabs(state, ['browser', 'files']))
      .toEqual({ tabs: [{ id: 'files', kind: 'files' }], active: 'files' });
    // Unbound draft closes everything except a kept preview Files.
    expect(pruneWorkspaceTabs(state, [], ['files']))
      .toEqual({ tabs: [{ id: 'files', kind: 'files' }], active: 'files' });
    expect(pruneWorkspaceTabs(state, []))
      .toEqual({ tabs: [], active: null });
    // Nothing to prune returns the same state.
    expect(pruneWorkspaceTabs(state, [...WORKSPACE_ENTRY_ORDER])).toBe(state);
    // Side chat instances prune with their kind (draft shrink).
    const withSideChats = openSideChatTab(
      openSideChatTab(state, 'chat-a', 'A'), 'chat-b', 'B');
    const pruned = pruneWorkspaceTabs(
      withSideChats, ['browser', 'files', 'terminal', 'ios-simulator']);
    expect(pruned.tabs.map((tab) => tab.id))
      .toEqual(['files', 'terminal', 'ios-simulator']);
    expect(pruned.active).toBe('ios-simulator');
  });

  it('iOS project markers are root/ios entry names', () => {
    expect(hasIosProjectMarkers(['App.xcodeproj', 'src'])).toBe(true);
    expect(hasIosProjectMarkers(['App.xcworkspace'])).toBe(true);
    expect(hasIosProjectMarkers(['Podfile'])).toBe(true);
    expect(hasIosProjectMarkers(['package.json', 'src', 'ios'])).toBe(false);
    expect(hasIosProjectMarkers([])).toBe(false);
  });
});

describe('iosDetectionApplies', () => {
  it('unbound draft with no detection does not crash or match', () => {
    expect(iosDetectionApplies(null, undefined)).toBe(false);
    expect(iosDetectionApplies(null, '/tmp/x')).toBe(false);
    expect(iosDetectionApplies({ workspace: '/tmp/x', detected: true }, undefined)).toBe(false);
    expect(iosDetectionApplies({ workspace: '/tmp/x', detected: true }, '/tmp/x')).toBe(true);
  });
});

describe('workspace tab snapshot and protected prune', () => {
  it('round-trips a per-session snapshot and rejects corrupt data', () => {
    let state = openWorkspaceTab(initialWorkspaceTabsState, 'files');
    state = openSideChatTab(state, 'chat-1', '问题');
    expect(parseWorkspaceTabsState(serializeWorkspaceTabsState(state)))
      .toEqual(state);
    expect(workspaceTabsStorageKey('s1')).toBe('ocean.workspace-tabs:s1');
    expect(parseWorkspaceTabsState('{bad')).toBeNull();
    expect(parseWorkspaceTabsState('{"tabs":[{"id":"x","kind":"files"}]}'))
      .toEqual({ tabs: [], active: null });
  });

  it('prune keeps protected live tabs when the entry set shrinks', () => {
    let state = openWorkspaceTab(initialWorkspaceTabsState, 'terminal');
    state = openWorkspaceTab(state, 'changes');
    const pruned = pruneWorkspaceTabs(state, ['browser'], [], ['terminal']);
    expect(pruned.tabs.map((tab) => tab.id)).toEqual(['terminal']);
    expect(pruneWorkspaceTabs(state, ['browser']).tabs).toEqual([]);
  });
});
