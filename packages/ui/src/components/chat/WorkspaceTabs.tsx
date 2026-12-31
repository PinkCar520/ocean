import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown, ChevronUp, FileDiff, FolderOpen, Globe, MessagesSquare,
  Plus, Smartphone, Square, Terminal, X,
} from 'lucide-react';
import { FileKindIcon, type FileTabSummary } from './FilePane';
import { fileIconKind } from '../../lib/files-pane';
import { cn } from '../../lib/utils';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';
import {
  clampWorkspaceWidth, closeOtherWorkspaceTabs, closeWorkspaceTab,
  closeWorkspaceTabsToRight, initialWorkspaceTabsState,
  loadWorkspaceWidth, moveWorkspaceTab, openSideChatTab, openWorkspaceTab,
  parseWorkspaceTabsState, pruneWorkspaceTabs, retitleSideChatTab,
  saveWorkspaceWidth, serializeWorkspaceTabsState,
  workspaceTabsStorageKey,
  workspacePlusKinds, workspaceWidthFromDrag, WORKSPACE_ENTRY_ORDER,
  WORKSPACE_TAB_SHORTCUTS, WORKSPACE_WIDTH_DEFAULT, WORKSPACE_WIDTH_MIN,
  workspaceWidthMax,
  type WorkspaceTab, type WorkspaceTabKind, type WorkspaceTabsState,
} from '../../lib/workspace-tabs';

const WORKSPACE_MENU_ROW = "rounded-xl transition-colors hover:bg-foreground/5 focus:bg-foreground/5 data-[state=open]:bg-foreground/5";

type Translate = (key: string, options?: any) => string;

export const WORKSPACE_TAB_ICONS: Record<
  WorkspaceTabKind, React.ComponentType<{ className?: string }>
> = {
  changes: FileDiff,
  browser: Globe,
  files: FolderOpen,
  terminal: Terminal,
  'side-chat': MessagesSquare,
  'ios-simulator': Smartphone,
};

export interface WorkspaceTabsProps {
  fullscreen?: boolean;
  titlebarInset?: 'desktop' | 'sidebar';
  onFullscreenChange?: (fullscreen: boolean) => void;
  /** Collapsed keeps the column mounted (tab state and a running
   *  terminal survive collapse/expand); it just takes no space. */
  open?: boolean;
  /** File count shown on the Changes entry / tab; hidden when zero. */
  changesCount?: number;
  /** +/- line counts shown next to Changes, preview form. */
  changesAdditions?: number;
  changesDeletions?: number;
  /** External open request (shortcut, activity panel). The nonce makes
   *  repeat requests focus the tab again. Side chat requests name the
   *  chat instance to open. */
  openRequest?: {
    kind: WorkspaceTabKind; sideChatId?: string; title?: string;
    nonce: number;
  } | null;
  /** External Find request (⌘F while focus is inside the tab bar):
   *  opens the find bar for the active tab. The nonce refocuses. */
  findRequest?: { nonce: number } | null;
  /** Entry set for the current conversation state (§5.2 draft
   *  rules); defaults to the full started-conversation list. Kinds
   *  outside the set leave the entry list and "+" menu entirely —
   *  absent, never disabled — and open tabs of those kinds close. */
  availableKinds?: readonly WorkspaceTabKind[];
  /** Kinds exempt from that closing because they host non-entry
   *  content (the attachment preview in Files). */
  keepKinds?: readonly WorkspaceTabKind[];
  /** Kinds hosting live state (running terminal/side chat, unsaved
   *  drafts): entry-set pruning keeps their tabs instead of ending
   *  or discarding that state silently. */
  protectedKinds?: readonly WorkspaceTabKind[];
  /** Conversation identity for the per-session tab snapshot:
   *  switching away and back restores this tab set and active tab. */
  sessionScopeKey?: string;
  /** Guidance shown instead of the entry list when the entry set
   *  is empty (unbound draft: pick a folder / repository first). */
  emptyGuide?: string | null;
  /** External close request (side chat deleted in the activity
   *  panel): closes that tab instance only. */
  closeRequest?: { tabId: string; nonce: number } | null;
  /** New side chat from the entry list / "+" menu: the host creates
   *  or reuses the empty draft and answers with an openRequest. */
  onNewSideChat?: () => void;
  /** Live side chat titles by chat id; first questions retitle tabs. */
  sideChatTitles?: Record<string, string>;
  /** Running side chats by chat id: pill shows a running mark and a
   *  stop control while the turn streams. */
  sideChatRunning?: Record<string, boolean>;
  onStopSideChat?: (chatId: string) => void;
  /** Real content per tab instance, supplied by the session host. */
  renderContent: (tab: WorkspaceTab) => React.ReactNode;
  /** Tabs the user explicitly closed (close / close others / close
   *  to the right). Hiding or switching never reports here, so the
   *  host can end per-tab resources — e.g. the terminal shell —
   *  exactly on close. */
  onCloseTabs?: (tabs: WorkspaceTab[]) => void;
  /** Close guard: return false to keep the tabs (e.g. unsaved file
   *  drafts); the host surfaces the confirmation instead. */
  canCloseTabs?: (tabs: WorkspaceTab[]) => boolean;
  /**
   * One tab layer (DESIGN.md §5.2): open files are workspace tabs.
   * When the Files tab is open and files are open inside it, the
   * single "Files" pill is replaced by one pill per open file in
   * this same bar — no second tab strip inside the pane. Selecting
   * or closing a file pill is delegated to the host/FilePane, which
   * owns drafts and the dirty-close confirmation.
   */
  fileTabs?: FileTabSummary[];
  activeFileTabId?: string | null;
  onSelectFileTab?: (id: string) => void;
  onCloseFileTab?: (id: string) => void;
  onReorderFileTab?: (id: string, targetId: string) => void;
  t: Translate;
}

function ShortcutLabel({ kind }: { kind: WorkspaceTabKind }) {
  const shortcut = WORKSPACE_TAB_SHORTCUTS[kind];
  if (!shortcut) return null;
  return (
    <span aria-hidden="true"
      className="ml-auto shrink-0 text-[11px] tracking-[0.2em] text-muted-foreground">
      {shortcut}
    </span>
  );
}

const FIND_UNAVAILABLE_KINDS: readonly WorkspaceTabKind[] = [
  'terminal', 'ios-simulator', 'browser',
];

/** Text ranges matching `query` inside a tab panel, grouped by
 *  block so a match spanning inline elements still highlights. */
function findPanelMatches(panel: Element, query: string): Range[] {
  if (!query) return [];
  const pattern = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
  const blocks = new Map<Element, Text[]>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(
      'button, input, textarea, select, script, style, [hidden], [aria-hidden="true"]')) {
      continue;
    }
    const block = parent.closest(
      'pre, p, li, td, th, h1, h2, h3, h4, h5, h6, div') ?? panel;
    const nodes = blocks.get(block) ?? [];
    nodes.push(node as Text);
    blocks.set(block, nodes);
  }
  const ranges: Range[] = [];
  for (const nodes of blocks.values()) {
    const text = nodes.map((node) => node.data).join('');
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      const range = document.createRange();
      let offset = 0;
      for (const node of nodes) {
        const next = offset + node.length;
        if (start >= offset && start < next) {
          range.setStart(node, start - offset);
        }
        if (end > offset && end <= next) {
          range.setEnd(node, end - offset);
          break;
        }
        offset = next;
      }
      ranges.push(range);
    }
  }
  return ranges.sort((left, right) =>
    left.compareBoundaryPoints(Range.START_TO_START, right));
}

/**
 * Right-sidebar workspace (DESIGN.md §5.2): with no tab open it shows
 * the default entry list, vertically centered as one group; opening an
 * entry turns it into a closable, reorderable tab. Open files are
 * tabs in this same bar (one layer). The sidebar toggle itself lives
 * in the session header at a fixed position; the fullscreen button
 * expands this column over the whole window and Esc exits.
 */
export function WorkspaceTabs({
  open = true, fullscreen = false, titlebarInset, onFullscreenChange, changesCount = 0, changesAdditions = 0,
  changesDeletions = 0, openRequest, findRequest, closeRequest,
  availableKinds = WORKSPACE_ENTRY_ORDER, keepKinds = [],
  protectedKinds = [], sessionScopeKey,
  emptyGuide, onNewSideChat, sideChatTitles, sideChatRunning,
  onStopSideChat, renderContent,
  onCloseTabs, canCloseTabs, fileTabs = [], activeFileTabId, onSelectFileTab,
  onCloseFileTab, onReorderFileTab, t,
}: WorkspaceTabsProps) {
  const [state, setState] = useState<WorkspaceTabsState>(() => {
    if (sessionScopeKey && typeof window !== 'undefined') {
      try {
        return parseWorkspaceTabsState(window.localStorage.getItem(
          workspaceTabsStorageKey(sessionScopeKey)))
          ?? initialWorkspaceTabsState;
      } catch { /* storage unavailable */ }
    }
    return initialWorkspaceTabsState;
  });
  const loadedScopeRef = useRef(sessionScopeKey);
  useEffect(() => {
    if (loadedScopeRef.current === sessionScopeKey) return;
    loadedScopeRef.current = sessionScopeKey;
    let snapshot: WorkspaceTabsState | null = null;
    if (sessionScopeKey) {
      try {
        snapshot = parseWorkspaceTabsState(window.localStorage.getItem(
          workspaceTabsStorageKey(sessionScopeKey)));
      } catch { /* storage unavailable */ }
    }
    setState(snapshot ?? initialWorkspaceTabsState);
  }, [sessionScopeKey]);
  useEffect(() => {
    if (!sessionScopeKey
        || loadedScopeRef.current !== sessionScopeKey) return;
    try {
      window.localStorage.setItem(
        workspaceTabsStorageKey(sessionScopeKey),
        serializeWorkspaceTabsState(state));
    } catch { /* storage unavailable */ }
  }, [sessionScopeKey, state]);
  const notifiedClosedRef = useRef(new Set<string>());
  const closeTabs = (
    next: (prev: WorkspaceTabsState) => WorkspaceTabsState,
  ): boolean => {
    const before = state.tabs;
    const after = next(state);
    const closed = before.filter(
      (tab) => !after.tabs.some((entry) => entry.id === tab.id));
    if (closed.length && canCloseTabs && !canCloseTabs(closed)) {
      return false;
    }
    for (const tab of closed) notifiedClosedRef.current.add(tab.id);
    setState(after);
    if (closed.length) onCloseTabs?.(closed);
    return true;
  };
  // Pruning (entry set shrank) also closes tabs: report those the
  // explicit close path did not already report, so host resources
  // (terminal shell, file summaries) end exactly once.
  const previousTabsRef = useRef(state.tabs);
  useEffect(() => {
    const previous = previousTabsRef.current;
    previousTabsRef.current = state.tabs;
    const closed = previous.filter(
      (tab) => !state.tabs.some((entry) => entry.id === tab.id)
        && !notifiedClosedRef.current.has(tab.id));
    for (const tab of state.tabs) notifiedClosedRef.current.delete(tab.id);
    if (closed.length) onCloseTabs?.(closed);
  }, [state.tabs, onCloseTabs]);
  const [plusOpen, setPlusOpen] = useState(false);
  const plusRef = useRef<HTMLDivElement>(null);
  const contextRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{
    tab: WorkspaceTab; x: number; y: number;
  } | null>(null);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragFileTabId, setDragFileTabId] = useState<string | null>(null);
  // Fullscreen: the column covers the session area; width/dock state is
  // untouched underneath, so exiting restores the exact prior layout.
  const [dock, setDock] = useState<'left' | 'top' | 'bottom' | 'right'>(
    'right');
  const [findFor, setFindFor] = useState<string | null>(null);
  const [findQuery, setFindQuery] = useState('');
  const [findPosition, setFindPosition] = useState(
    { index: 0, count: 0 });
  const findRangesRef = useRef<Range[]>([]);
  const findTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const findTextareaMatchesRef = useRef<Array<{ start: number; end: number }>>([]);
  const findIndexRef = useRef(0);
  const [reloadNonces, setReloadNonces] = useState<
    Record<string, number>>({});
  const [moveSubOpen, setMoveSubOpen] = useState(false);
  useEffect(() => {
    if (!fullscreen) return;
    const escape = (event: KeyboardEvent) => {
      // Menus and the find bar consume Esc first (their own
      // handlers); only a bare Esc exits fullscreen.
      if (event.key === 'Escape' && !plusOpen && !contextMenu
        && !findFor) {
        onFullscreenChange?.(false);
      }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [fullscreen, plusOpen, contextMenu, findFor, onFullscreenChange]);

  // User width survives collapse/expand (state) and reloads (storage).
  const viewportWidth = () => (typeof window === 'undefined'
    ? undefined : window.innerWidth);
  // Server and first client render must agree: stored width and the
  // viewport-derived maximum load after mount, never during render.
  const [viewport, setViewport] = useState<number | undefined>(undefined);
  const [availableWidth, setAvailableWidth] = useState<number | undefined>(undefined);
  const [preferredWidth, setWidth] = useState<number>(() =>
    loadWorkspaceWidth(undefined, undefined));
  const width = clampWorkspaceWidth(preferredWidth, viewport, availableWidth);
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    setViewport(window.innerWidth);
    setWidth(loadWorkspaceWidth(window.localStorage, window.innerWidth));
  }, []);
  const widthDragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const applyWidth = (next: number) => {
    const clamped = clampWorkspaceWidth(next, viewportWidth(), availableWidth);
    setWidth(clamped);
    saveWorkspaceWidth(
      typeof window === 'undefined' ? undefined : window.localStorage,
      clamped, viewportWidth());
  };

  // The session container already excludes the navigation sidebar.
  // Observe it so toggling navigation also updates the width limit.
  useEffect(() => {
    const onResize = () => {
      setViewport(window.innerWidth);
      setAvailableWidth(rootRef.current?.parentElement?.clientWidth);
    };
    onResize();
    const parent = rootRef.current?.parentElement;
    const observer = parent && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(onResize) : undefined;
    if (parent) observer?.observe(parent);
    window.addEventListener('resize', onResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const onResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    widthDragRef.current = { startX: event.clientX, startWidth: width };
    const move = (moveEvent: PointerEvent) => {
      const drag = widthDragRef.current;
      if (drag) {
        applyWidth(workspaceWidthFromDrag(
          drag.startWidth, drag.startX, moveEvent.clientX, viewportWidth()));
      }
    };
    const up = () => {
      widthDragRef.current = null;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };
  const handledNonceRef = useRef<number | null>(null);

  // A kind that leaves the entry set (draft environment switch,
  // unbinding, iOS detection lost) closes its open tab too, so a
  // hidden kind never stays on screen. Render-phase adjustment:
  // the pruned state is what this render shows, no flash of the
  // stale tab.
  const availableKey = availableKinds.join(',');
  const keepKey = keepKinds.join(',');
  const protectedKey = protectedKinds.join(',');
  const [prunedFor, setPrunedFor] = useState('');
  if (prunedFor !== `${availableKey}|${keepKey}|${protectedKey}`) {
    setPrunedFor(`${availableKey}|${keepKey}|${protectedKey}`);
    setState((prev) => pruneWorkspaceTabs(
      prev, availableKinds, keepKinds, protectedKinds));
  }

  useEffect(() => {
    if (!openRequest || handledNonceRef.current === openRequest.nonce) return;
    handledNonceRef.current = openRequest.nonce;
    // Requests for kinds outside the entry set do not open a tab
    // (draft Changes / Side chat, cloud-draft Terminal, …); the
    // keep exemption covers the attachment preview in Files.
    if (!availableKinds.includes(openRequest.kind)
        && !keepKinds.includes(openRequest.kind)) return;
    setState((prev) => openRequest.kind === 'side-chat'
      && openRequest.sideChatId
      ? openSideChatTab(prev, openRequest.sideChatId, openRequest.title ?? '')
      : openWorkspaceTab(prev, openRequest.kind));
    // availableKinds/keepKinds are read at request time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  const handledFindNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!findRequest || handledFindNonceRef.current === findRequest.nonce) {
      return;
    }
    handledFindNonceRef.current = findRequest.nonce;
    if (state.active) {
      setFindFor(state.active);
      setFindQuery('');
    }
    // state.active is read at request time, not a subscription.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findRequest]);

  const handledCloseNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!closeRequest
        || handledCloseNonceRef.current === closeRequest.nonce) return;
    handledCloseNonceRef.current = closeRequest.nonce;
    closeTabs((prev) => closeWorkspaceTab(prev, closeRequest.tabId));
    // closeTabs reads current state at request time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closeRequest]);

  // A side chat's first question retitles its tab in place.
  useEffect(() => {
    if (!sideChatTitles) return;
    setState((prev) => Object.entries(sideChatTitles).reduce(
      (state, [chatId, title]) => retitleSideChatTab(state, chatId, title),
      prev));
  }, [sideChatTitles]);

  // Anchored menus close on outside pointer down or Escape.
  useEffect(() => {
    if (!plusOpen && !contextMenu) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node) {
        if (!plusRef.current?.contains(event.target)) setPlusOpen(false);
        if (!contextRef.current?.contains(event.target)) setContextMenu(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPlusOpen(false);
        setContextMenu(null);
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [plusOpen, contextMenu]);

  const findTab = state.tabs.find((tab) => tab.id === findFor);
  const findUnavailable = findTab !== undefined
    && FIND_UNAVAILABLE_KINDS.includes(findTab.kind);
  const showFindMatch = (index: number, scroll: boolean) => {
    const textareaMatches = findTextareaMatchesRef.current;
    if (textareaMatches.length) {
      findIndexRef.current = index;
      setFindPosition({ index, count: textareaMatches.length });
      const match = textareaMatches[index];
      const textarea = findTextareaRef.current;
      if (scroll && match && textarea) {
        textarea.setSelectionRange(match.start, match.end);
        const line = textarea.value.slice(0, match.start)
          .split('\n').length - 1;
        textarea.scrollTop = Math.max(
          0, line * 20 - textarea.clientHeight / 2);
      }
      return;
    }
    const ranges = findRangesRef.current;
    findIndexRef.current = index;
    setFindPosition({ index, count: ranges.length });
    const match = ranges[index];
    if (typeof Highlight !== 'undefined' && CSS.highlights) {
      CSS.highlights.set('ocean-workspace-match',
        new Highlight(...(match ? [match] : [])));
    }
    if (scroll && match) {
      match.startContainer.parentElement?.scrollIntoView(
        { block: 'center', behavior: 'instant' as ScrollBehavior });
    }
  };
  const moveFind = (delta: number) => {
    const count = findTextareaMatchesRef.current.length
      || findRangesRef.current.length;
    if (count) {
      showFindMatch((findIndexRef.current + delta + count) % count, true);
    }
  };
  const closeFind = () => {
    setFindFor(null);
    setFindQuery('');
    findRangesRef.current = [];
    findTextareaMatchesRef.current = [];
    findTextareaRef.current = null;
    setFindPosition({ index: 0, count: 0 });
    CSS.highlights?.delete('ocean-workspace-matches');
    CSS.highlights?.delete('ocean-workspace-match');
  };
  useEffect(() => {
    if (!findFor || findFor !== state.active || findUnavailable) {
      findRangesRef.current = [];
      findTextareaMatchesRef.current = [];
      findTextareaRef.current = null;
      setFindPosition({ index: 0, count: 0 });
      CSS.highlights?.delete('ocean-workspace-matches');
      CSS.highlights?.delete('ocean-workspace-match');
      return;
    }
    const panel = rootRef.current?.querySelector(
      `[data-workspace-tab-panel="${CSS.escape(findFor)}"]`);
    if (!panel) return;
    let frame = 0;
    const refresh = (initial: boolean) => {
      const query = findQuery.trim();
      // Source editor: the text lives in a textarea, where CSS
      // highlights cannot reach; matches select in place instead.
      const textarea = panel.querySelector<HTMLTextAreaElement>(
        'textarea[data-file-editor-textarea]');
      if (textarea && query) {
        const haystack = textarea.value.toLowerCase();
        const needle = query.toLowerCase();
        const matches: Array<{ start: number; end: number }> = [];
        for (let at = haystack.indexOf(needle); at !== -1;
          at = haystack.indexOf(needle, at + needle.length)) {
          matches.push({ start: at, end: at + needle.length });
        }
        findTextareaRef.current = textarea;
        findTextareaMatchesRef.current = matches;
        findRangesRef.current = [];
        CSS.highlights?.delete('ocean-workspace-matches');
        CSS.highlights?.delete('ocean-workspace-match');
        showFindMatch(initial ? 0
          : Math.max(0, Math.min(findIndexRef.current, matches.length - 1)),
          initial && matches.length > 0);
        return;
      }
      findTextareaRef.current = null;
      findTextareaMatchesRef.current = [];
      const ranges = findPanelMatches(panel, query);
      findRangesRef.current = ranges;
      if (typeof Highlight !== 'undefined' && CSS.highlights) {
        CSS.highlights.set('ocean-workspace-matches',
          new Highlight(...ranges));
      }
      showFindMatch(initial ? 0
        : Math.max(0, Math.min(findIndexRef.current, ranges.length - 1)),
        initial && ranges.length > 0);
    };
    refresh(true);
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => refresh(false));
    });
    observer.observe(panel, {
      childList: true, subtree: true, characterData: true,
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      CSS.highlights?.delete('ocean-workspace-matches');
      CSS.highlights?.delete('ocean-workspace-match');
    };
    // showFindMatch is stable enough for this effect's inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findFor, findQuery, findUnavailable, state.active]);

  const label = (kind: WorkspaceTabKind) =>
    t(`chat.workspace_tabs.${kind.replace('-', '_')}`);
  const tabLabel = (tab: WorkspaceTab) => tab.kind === 'side-chat'
    ? tab.title || t('chat.side_chat.untitled')
    : label(tab.kind);
  // Side chat is multi-instance: entry points ask the host for a new
  // (or reused empty-draft) chat instead of focusing a singleton.
  const openKind = (kind: WorkspaceTabKind) => {
    if (kind === 'side-chat') {
      if (onNewSideChat) onNewSideChat();
      else setState((prev) => openSideChatTab(prev, 'draft'));
      return;
    }
    setState((prev) => openWorkspaceTab(prev, kind));
  };

  const entryRow = (kind: WorkspaceTabKind) => {
    const Icon = WORKSPACE_TAB_ICONS[kind];
    return (
      <button key={kind} type="button" data-workspace-entry={kind}
        onClick={() => openKind(kind)}
        className="flex min-h-10 w-[min(340px,100%)] items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-foreground/5 focus-visible:bg-foreground/5">
        <Icon className="size-[18px] shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{label(kind)}</span>
        {kind === 'changes' && changesCount > 0 && (
          <span data-changes-count
            className="shrink-0 font-mono text-xs tabular-nums">
            <span className="text-status-success">+{changesAdditions}</span>{' '}
            <span className="text-status-danger">−{changesDeletions}</span>
          </span>
        )}
        <ShortcutLabel kind={kind} />
      </button>
    );
  };

  const plusRow = (kind: WorkspaceTabKind) => {
    const Icon = WORKSPACE_TAB_ICONS[kind];
    return (
      <button key={kind} type="button" role="menuitem"
        data-workspace-plus-entry={kind}
        onClick={() => {
          setPlusOpen(false);
          openKind(kind);
        }}
        className={cn(WORKSPACE_MENU_ROW, OVERLAY_MENU_ROW,
          'flex w-full items-center text-left text-foreground')}>
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{label(kind)}</span>
        <ShortcutLabel kind={kind} />
      </button>
    );
  };

  const contextItem = (
    action: string, text: string, run: () => void, disabled = false,
  ) => (
    <button key={action} type="button" role="menuitem"
      data-workspace-tab-menu={action} disabled={disabled}
      onClick={() => { setContextMenu(null); run(); }}
      className={cn(WORKSPACE_MENU_ROW, OVERLAY_MENU_ROW,
        'flex w-full items-center text-left text-foreground disabled:opacity-50')}>
      {text}
    </button>
  );

  // Narrow windows: the column overlays the conversation instead of
  // squeezing it out of reach; its width never exceeds the window.
  const narrow = viewport !== undefined && viewport < 1024;
  const displayWidth = narrow
    ? Math.min(preferredWidth, viewport ?? preferredWidth)
    : width;
  return (
    <aside ref={rootRef} data-workspace-tabs aria-hidden={!open}
      data-workspace-width={displayWidth}
      data-workspace-narrow={narrow || undefined}
      data-workspace-fullscreen={fullscreen || undefined}
      style={open && !fullscreen && (dock === 'left' || dock === 'right')
        ? { width: displayWidth } : undefined}
      data-workspace-dock={dock}
      className={cn('flex-col bg-background',
        open ? 'flex' : 'hidden',
        fullscreen
          ? 'relative z-[210] min-h-0 min-w-0 flex-1'
          : cn(
            dock === 'right'
              && 'absolute inset-y-0 right-0 z-[190] h-full shrink-0 border-l border-border/60 shadow-xl lg:relative lg:shadow-none',
            dock === 'left'
              && 'absolute inset-y-0 left-0 z-[190] order-first h-full shrink-0 border-r border-border/60 shadow-xl lg:relative lg:shadow-none',
            dock === 'top'
              && 'absolute inset-x-0 top-14 z-40 h-[360px] border-b border-border shadow-xl',
            dock === 'bottom'
              && 'absolute inset-x-0 bottom-0 z-40 h-[360px] border-t border-border shadow-xl',
          ))}>
      {/* Left-edge drag handle: resize only, the header collapse
          toggle stays fixed. Double-click resets the default width.
          Hidden in fullscreen, where width does not apply. */}
      {!fullscreen && (
      <div role="separator" aria-orientation="vertical"
        aria-label={t('chat.workspace_tabs.resize')}
        aria-valuenow={width} aria-valuemin={Math.min(WORKSPACE_WIDTH_MIN, workspaceWidthMax(viewport, availableWidth))}
        aria-valuemax={workspaceWidthMax(viewport, availableWidth)}
        tabIndex={0} data-workspace-resize-handle
        onPointerDown={onResizePointerDown}
        onDoubleClick={() => applyWidth(WORKSPACE_WIDTH_DEFAULT)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault(); applyWidth(width + 16);
          } else if (event.key === 'ArrowRight') {
            event.preventDefault(); applyWidth(width - 16);
          }
        }}
        className="group titlebar-no-drag absolute inset-y-0 left-0 z-[201] w-[9px] -translate-x-1/2 cursor-col-resize touch-none focus:outline-none">
        {/* 9px hot zone, 2px visible line on hover/focus. */}
        <span aria-hidden="true"
          className="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-transparent group-hover:bg-primary/40 group-focus:bg-primary/40" />
      </div>
      )}
      {state.tabs.length === 0 ? (
        <>
          {availableKinds.length === 0 ? (
          <div data-workspace-entry-guide
            className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto p-[22px]">
            <p className="max-w-[300px] text-center text-sm leading-relaxed text-muted-foreground">
              {emptyGuide}
            </p>
          </div>
        ) : (
          <div data-workspace-entry-list
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3.5 overflow-y-auto p-[22px]">
            {availableKinds.map(entryRow)}
          </div>
          )}
        </>
      ) : (
        <>
          {/* Tab bar is the top row (preview form); right padding
              reserves the fixed header collapse toggle. In a draft
              (no conversation header) this row sits in the window
              titlebar strip, under the fixed drag region: the
              interactive zones must carve themselves out of it
              (no-drag) and stack above it, or tab/close/+ clicks
              are swallowed by window dragging. The zones stop
              before the reserved toggle slot, so the toggle stays
              reachable. */}
          <div className={cn("pointer-events-none flex min-h-14 shrink-0 items-center gap-1 border-b border-border/60 py-2 pl-2.5 pr-14",
            (fullscreen || dock === 'left') && titlebarInset === 'desktop' && 'pl-[130px]',
            (fullscreen || dock === 'left') && titlebarInset === 'sidebar' && 'pl-14')}>
          <div role="tablist" aria-label={t('chat.workspace_tabs.label')}
            className="titlebar-no-drag pointer-events-auto relative z-[201] flex min-w-0 items-center gap-1 overflow-x-auto">
            {state.tabs.map((tab) => {
              const { kind } = tab;
              const Icon = WORKSPACE_TAB_ICONS[kind];
              const active = state.active === tab.id;
              // One tab layer: open files replace the single Files
              // pill in this bar. Closing the last file brings the
              // Files pill back (the pane itself stays open).
              if (kind === 'files' && fileTabs.length > 0) {
                return (
                  <React.Fragment key={tab.id}>
                    {fileTabs.map((fileTab) => {
                      const fileActive = active
                        && activeFileTabId === fileTab.id;
                      return (
                        <div key={fileTab.id} draggable
                          onDragStart={() => setDragFileTabId(fileTab.id)}
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={() => {
                            if (dragFileTabId
                              && dragFileTabId !== fileTab.id) {
                              onReorderFileTab?.(dragFileTabId, fileTab.id);
                            }
                            setDragFileTabId(null);
                          }}
                          className={cn(
                            'group flex min-h-9 shrink-0 items-center gap-1.5 rounded-full py-1 pl-3 pr-2 text-[13px] font-medium',
                            fileActive
                              ? 'bg-muted text-foreground'
                              : 'text-muted-foreground hover:bg-muted/60')}>
                          <button type="button" role="tab"
                            aria-selected={fileActive}
                            data-workspace-file-tab={fileTab.id}
                            title={fileTab.title}
                            onClick={() => {
                              setState((prev) => ({
                                ...prev, active: tab.id,
                              }));
                              onSelectFileTab?.(fileTab.id);
                            }}
                            onMouseDown={(event) => {
                              if (event.button === 1) {
                                event.preventDefault();
                                setState((prev) => ({
                                  ...prev, active: tab.id,
                                }));
                                onCloseFileTab?.(fileTab.id);
                              }
                            }}
                            className="flex min-w-0 items-center gap-1.5">
                            <FileKindIcon
                              kind={fileIconKind(fileTab.iconName)}
                              name={fileTab.iconName}
                              className="size-4" />
                            <span className="max-w-32 truncate">
                              {fileTab.label}
                              {fileTab.parent && (
                                <span className="text-muted-foreground">
                                  {' · '}{fileTab.parent}
                                </span>
                              )}
                            </span>
                            {fileTab.dirty && (
                              <span role="img"
                                aria-label={t('chat.files.dirty')}
                                title={t('chat.files.dirty')}
                                className="size-1.5 shrink-0 rounded-full bg-status-warning" />
                            )}
                          </button>
                          <button type="button"
                            aria-label={t(
                              'chat.workspace_tabs.close_tab',
                              { name: fileTab.label })}
                            onClick={() => {
                              // Activate the pane first so a dirty
                              // close confirmation is visible.
                              setState((prev) => ({
                                ...prev, active: tab.id,
                              }));
                              onCloseFileTab?.(fileTab.id);
                            }}
                            className="rounded-md p-0.5 text-muted-foreground hover:bg-background hover:text-foreground">
                            <X className="size-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </React.Fragment>
                );
              }
              return (
                <div key={tab.id} draggable
                  onDragStart={() => setDragTabId(tab.id)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={() => {
                    if (dragTabId) {
                      setState((prev) => moveWorkspaceTab(prev, dragTabId, tab.id));
                    }
                    setDragTabId(null);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setPlusOpen(false);
                    setContextMenu({ tab, x: event.clientX, y: event.clientY });
                  }}
                  className={cn(
                    'group flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border py-1 pl-3 pr-2 text-[13px] font-medium',
                    active
                      ? 'border-border/50 bg-card text-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-foreground/5')}>
                  <button type="button" role="tab" aria-selected={active}
                    data-workspace-tab={kind}
                    data-workspace-tab-id={tab.id}
                    title={tabLabel(tab)}
                    onClick={() => setState((prev) => ({ ...prev, active: tab.id }))}
                    className="flex min-w-0 items-center gap-1.5">
                    <Icon className="size-4 shrink-0" />
                    {kind === 'side-chat' && tab.sideChatId
                      && sideChatRunning?.[tab.sideChatId] && (
                      <span role="img"
                        aria-label={t('chat.workspace_tabs.running')}
                        title={t('chat.workspace_tabs.running')}
                        data-workspace-side-chat-running={tab.sideChatId}
                        className="size-2 shrink-0 animate-pulse rounded-full bg-status-success" />
                    )}
                    <span className="max-w-24 truncate">{tabLabel(tab)}</span>
                    {kind === 'changes' && changesCount > 0 && (
                      <span data-changes-count
                        className="font-mono text-[11px] tabular-nums">
                        <span className="text-status-success">
                          +{changesAdditions}
                        </span>{' '}
                        <span className="text-status-danger">
                          −{changesDeletions}
                        </span>
                      </span>
                    )}
                  </button>
                  {kind === 'side-chat' && tab.sideChatId
                    && sideChatRunning?.[tab.sideChatId]
                    && onStopSideChat && (
                    <button type="button"
                      aria-label={t('chat.workspace_tabs.stop_side_chat',
                        { name: tabLabel(tab) })}
                      title={t('chat.workspace_tabs.stop_side_chat',
                        { name: tabLabel(tab) })}
                      data-workspace-side-chat-stop={tab.sideChatId}
                      onClick={() => onStopSideChat(tab.sideChatId!)}
                      className="rounded-md p-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
                      <Square className="size-3.5" />
                    </button>
                  )}
                  <button type="button"
                    aria-label={t('chat.workspace_tabs.close_tab', { name: tabLabel(tab) })}
                    onClick={() => closeTabs((prev) => closeWorkspaceTab(prev, tab.id))}
                    className="rounded-md p-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
                    <X className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
          <div ref={plusRef} className="titlebar-no-drag pointer-events-auto relative z-[201] shrink-0">
            <button type="button" aria-haspopup="menu" aria-expanded={plusOpen}
              aria-label={t('chat.workspace_tabs.new_tab')}
              onClick={() => { setContextMenu(null); setPlusOpen((open) => !open); }}
              className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
              <Plus className="size-4" />
            </button>
            {plusOpen && (
              <div role="menu" data-workspace-plus-menu
                className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
                  'absolute right-0 top-full mt-1 w-64 border p-1.5')}>
                {workspacePlusKinds(availableKinds).kinds.map(plusRow)}
                {workspacePlusKinds(availableKinds).separatorKind && (
                  <>
                    <div role="separator" className="my-1 border-t border-border" />
                    {plusRow(workspacePlusKinds(availableKinds).separatorKind!)}
                  </>
                )}
              </div>
            )}
          </div>
          </div>
          {findFor && findFor === state.active && (
            <div data-workspace-find
              className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/60 px-3 py-2 text-xs">
              {findUnavailable ? (
                <span data-workspace-find-unavailable
                  className="min-w-0 flex-1 text-muted-foreground">
                  {t('chat.workspace_tabs.find_unavailable')}
                </span>
              ) : (
                <>
                  <input autoFocus value={findQuery}
                    onChange={(event) => setFindQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') closeFind();
                      else if (event.key === 'Enter') {
                        event.preventDefault();
                        moveFind(event.shiftKey ? -1 : 1);
                      }
                    }}
                    placeholder={t('chat.workspace_tabs.find_placeholder')}
                    aria-label={t('chat.workspace_tabs.find_placeholder')}
                    className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none" />
                  <span aria-live="polite"
                    className="shrink-0 tabular-nums text-muted-foreground">
                    {!findQuery.trim()
                      ? t('chat.workspace_tabs.find_count', { count: 0 })
                      : findPosition.count === 0
                        ? t('chat.workspace_tabs.find_none')
                        : t('chat.workspace_tabs.find_position', {
                            index: findPosition.index + 1,
                            count: findPosition.count,
                          })}
                  </span>
                  <button type="button" disabled={findPosition.count === 0}
                    onClick={() => moveFind(-1)}
                    aria-label={t('chat.workspace_tabs.find_previous')}
                    title={t('chat.workspace_tabs.find_previous')}
                    className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-foreground/5 disabled:opacity-40">
                    <ChevronUp className="size-3.5" />
                  </button>
                  <button type="button" disabled={findPosition.count === 0}
                    onClick={() => moveFind(1)}
                    aria-label={t('chat.workspace_tabs.find_next')}
                    title={t('chat.workspace_tabs.find_next')}
                    className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-foreground/5 disabled:opacity-40">
                    <ChevronDown className="size-3.5" />
                  </button>
                </>
              )}
              <button type="button" onClick={closeFind}
                aria-label={t('chat.workspace_tabs.menu_close')}
                className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-foreground/5">
                <X className="size-3.5" />
              </button>
            </div>
          )}
          {/* Every open tab stays mounted (hidden when inactive) so a
              running terminal and open file tabs survive tab switches. */}
          {state.tabs.map((tab) => (
            <div key={`${tab.id}-${reloadNonces[tab.id] ?? 0}`}
              role="tabpanel" data-workspace-tab-panel={tab.id}
              hidden={state.active !== tab.id}
              className={cn('min-h-0 flex-1 flex-col overflow-hidden',
                state.active === tab.id ? 'flex' : 'hidden')}>
              {renderContent(tab)}
            </div>
          ))}
        </>
      )}
      {contextMenu && (
        <div ref={contextRef} role="menu" data-workspace-tab-context-menu
          style={{ left: Math.min(contextMenu.x, Math.max(0, (typeof window === 'undefined' ? contextMenu.x + 240 : window.innerWidth - 240))), top: contextMenu.y }}
          className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
            'fixed w-56 border p-1.5')}>
          {contextItem('close', t('chat.workspace_tabs.menu_close'),
            () => closeTabs((prev) => closeWorkspaceTab(prev, contextMenu.tab.id)))}
          {contextItem('close-others', t('chat.workspace_tabs.menu_close_others'),
            () => closeTabs((prev) => closeOtherWorkspaceTabs(prev, contextMenu.tab.id)),
            state.tabs.length < 2)}
          {contextItem('close-right', t('chat.workspace_tabs.menu_close_right'),
            () => closeTabs((prev) => closeWorkspaceTabsToRight(prev, contextMenu.tab.id)),
            state.tabs.findIndex((tab) => tab.id === contextMenu.tab.id) === state.tabs.length - 1)}
          <div role="separator" className="my-1 border-t border-border" />
          {contextItem('find',
            `${t('chat.workspace_tabs.menu_find')}  ⌘F`,
            () => {
              setState((prev) => ({ ...prev, active: contextMenu.tab.id }));
              setFindFor(contextMenu.tab.id);
              setFindQuery('');
            })}
          {contextItem('reload',
            ['terminal', 'side-chat', 'files', 'changes', 'ios-simulator']
              .includes(contextMenu.tab.kind)
              ? `${t('chat.workspace_tabs.menu_reload')} — ${t('chat.workspace_tabs.reload_unavailable')}`
              : t('chat.workspace_tabs.menu_reload'),
            () => setReloadNonces((prev) => ({
              ...prev,
              [contextMenu.tab.id]: (prev[contextMenu.tab.id] ?? 0) + 1,
            })),
            ['terminal', 'side-chat', 'files', 'changes', 'ios-simulator']
              .includes(contextMenu.tab.kind))}
          <div role="separator" className="my-1 border-t border-border" />
          <button type="button" role="menuitem"
            data-workspace-tab-menu="move-to"
            onClick={() => setMoveSubOpen((value) => !value)}
            className={cn(WORKSPACE_MENU_ROW, OVERLAY_MENU_ROW,
              'flex w-full items-center text-left text-foreground')}>
            <span className="flex-1">
              {t('chat.workspace_tabs.menu_move_to')}
            </span>
            <span aria-hidden="true">›</span>
          </button>
          {moveSubOpen && (['left', 'top', 'bottom', 'right'] as const)
            .map((position) => contextItem(
              `dock-${position}`,
              `${dock === position ? '✓ ' : ''}${t(
                `chat.workspace_tabs.dock_${position}`)}`,
              () => setDock(position)))}
          {contextItem('move-new-window',
            t('chat.workspace_tabs.menu_move_new_window'),
            () => {
              const url = new URL(window.location.href);
              url.searchParams.set('workspaceTab', contextMenu.tab.kind);
              if (contextMenu.tab.sideChatId) {
                url.searchParams.set('sideChatId', contextMenu.tab.sideChatId);
              }
              window.open(url.href, '_blank', 'noopener');
            })}
        </div>
      )}
    </aside>
  );
}

