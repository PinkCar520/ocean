import React, { useEffect, useRef, useState } from 'react';
import {
  FileDiff, FolderOpen, Globe, MessagesSquare, Plus, Smartphone,
  Terminal, X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';
import {
  clampWorkspaceWidth, closeOtherWorkspaceTabs, closeWorkspaceTab,
  closeWorkspaceTabsToRight, initialWorkspaceTabsState,
  loadWorkspaceWidth, moveWorkspaceTab, openWorkspaceTab,
  saveWorkspaceWidth, workspaceWidthFromDrag, WORKSPACE_ENTRY_ORDER,
  WORKSPACE_PLUS_ORDER, WORKSPACE_PLUS_SEPARATOR_KIND,
  WORKSPACE_TAB_SHORTCUTS, WORKSPACE_WIDTH_DEFAULT, WORKSPACE_WIDTH_MIN,
  workspaceWidthMax,
  type WorkspaceTabKind, type WorkspaceTabsState,
} from '../../lib/workspace-tabs';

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
  /** Collapsed keeps the column mounted (tab state and a running
   *  terminal survive collapse/expand); it just takes no space. */
  open?: boolean;
  /** File count shown on the Changes entry / tab; hidden when zero. */
  changesCount?: number;
  /** External open request (shortcut, activity panel). The nonce makes
   *  repeat requests for the same kind focus the tab again. */
  openRequest?: { kind: WorkspaceTabKind; nonce: number } | null;
  /** Real content per tab kind, supplied by the session host. */
  renderContent: (kind: WorkspaceTabKind) => React.ReactNode;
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

/**
 * Right-sidebar workspace (DESIGN.md §5.2): with no tab open it shows
 * the default entry list, vertically centered as one group; opening an
 * entry turns it into a closable, reorderable tab. The sidebar toggle
 * itself lives in the session header at a fixed position — this
 * component only renders the expanded column, and there is no
 * fullscreen button.
 */
export function WorkspaceTabs({
  open = true, changesCount = 0, openRequest, renderContent, t,
}: WorkspaceTabsProps) {
  const [state, setState] = useState<WorkspaceTabsState>(
    initialWorkspaceTabsState);
  const [plusOpen, setPlusOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    kind: WorkspaceTabKind; x: number; y: number;
  } | null>(null);
  const [dragKind, setDragKind] = useState<WorkspaceTabKind | null>(null);
  // User width survives collapse/expand (state) and reloads (storage).
  const viewportWidth = () => (typeof window === 'undefined'
    ? undefined : window.innerWidth);
  const [width, setWidth] = useState<number>(() => loadWorkspaceWidth(
    typeof window === 'undefined' ? undefined : window.localStorage,
    viewportWidth()));
  const widthDragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const applyWidth = (next: number) => {
    const clamped = clampWorkspaceWidth(next, viewportWidth());
    setWidth(clamped);
    saveWorkspaceWidth(
      typeof window === 'undefined' ? undefined : window.localStorage,
      clamped, viewportWidth());
  };

  // Window shrink re-clamps to 60% without losing the stored width
  // beyond the bound.
  useEffect(() => {
    const onResize = () => setWidth((prev) =>
      clampWorkspaceWidth(prev, viewportWidth()));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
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
  const rootRef = useRef<HTMLElement>(null);
  const handledNonceRef = useRef<number | null>(null);

  useEffect(() => {
    if (!openRequest || handledNonceRef.current === openRequest.nonce) return;
    handledNonceRef.current = openRequest.nonce;
    setState((prev) => openWorkspaceTab(prev, openRequest.kind));
  }, [openRequest]);

  // Anchored menus close on outside pointer down or Escape.
  useEffect(() => {
    if (!plusOpen && !contextMenu) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !rootRef.current?.contains(event.target)) {
        setPlusOpen(false);
        setContextMenu(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPlusOpen(false);
        setContextMenu(null);
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [plusOpen, contextMenu]);

  const label = (kind: WorkspaceTabKind) =>
    t(`chat.workspace_tabs.${kind.replace('-', '_')}`);

  const entryRow = (kind: WorkspaceTabKind) => {
    const Icon = WORKSPACE_TAB_ICONS[kind];
    return (
      <button key={kind} type="button" data-workspace-entry={kind}
        onClick={() => setState((prev) => openWorkspaceTab(prev, kind))}
        className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
          'flex w-full items-center text-left text-foreground')}>
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{label(kind)}</span>
        {kind === 'changes' && changesCount > 0 && (
          <span data-changes-count
            className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
            {changesCount}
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
          setState((prev) => openWorkspaceTab(prev, kind));
        }}
        className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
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
      className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
        'flex w-full items-center text-left text-foreground disabled:opacity-50')}>
      {text}
    </button>
  );

  return (
    <aside ref={rootRef} data-workspace-tabs aria-hidden={!open}
      data-workspace-width={width}
      style={open ? { width } : undefined}
      className={cn('relative h-full shrink-0 flex-col border-l border-border bg-background',
        open ? 'hidden lg:flex' : 'hidden')}>
      {/* Left-edge drag handle: resize only, the header collapse
          toggle stays fixed. Double-click resets the default width. */}
      <div role="separator" aria-orientation="vertical"
        aria-label={t('chat.workspace_tabs.resize')}
        aria-valuenow={width} aria-valuemin={WORKSPACE_WIDTH_MIN}
        aria-valuemax={workspaceWidthMax(viewportWidth())}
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
        className="absolute inset-y-0 left-0 z-10 w-1.5 -translate-x-1/2 cursor-col-resize touch-none hover:bg-primary/30 focus:bg-primary/30 focus:outline-none" />
      {/* Header spacer keeps the tab bar below the session header row;
          the collapse toggle stays in the header, unmoved. */}
      <div className="h-14 shrink-0 border-b border-border/60" />
      {state.tabs.length === 0 ? (
        <div data-workspace-entry-list
          className="flex min-h-0 flex-1 flex-col justify-center px-3">
          {WORKSPACE_ENTRY_ORDER.map(entryRow)}
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 py-1.5">
          <div role="tablist" aria-label={t('chat.workspace_tabs.label')}
            className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {state.tabs.map((kind) => {
              const Icon = WORKSPACE_TAB_ICONS[kind];
              const active = state.active === kind;
              return (
                <div key={kind} draggable
                  onDragStart={() => setDragKind(kind)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={() => {
                    if (dragKind) {
                      setState((prev) => moveWorkspaceTab(prev, dragKind, kind));
                    }
                    setDragKind(null);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setPlusOpen(false);
                    setContextMenu({ kind, x: event.clientX, y: event.clientY });
                  }}
                  className={cn(
                    'group flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-sm',
                    active
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60')}>
                  <button type="button" role="tab" aria-selected={active}
                    data-workspace-tab={kind}
                    onClick={() => setState((prev) => ({ ...prev, active: kind }))}
                    className="flex min-w-0 items-center gap-1.5">
                    <Icon className="size-4 shrink-0" />
                    <span className="max-w-24 truncate">{label(kind)}</span>
                    {kind === 'changes' && changesCount > 0 && (
                      <span data-changes-count
                        className="rounded-full bg-background px-1.5 text-[11px] tabular-nums text-muted-foreground">
                        {changesCount}
                      </span>
                    )}
                  </button>
                  <button type="button"
                    aria-label={t('chat.workspace_tabs.close_tab', { name: label(kind) })}
                    onClick={() => setState((prev) => closeWorkspaceTab(prev, kind))}
                    className="rounded-md p-0.5 text-muted-foreground hover:bg-background hover:text-foreground">
                    <X className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="relative shrink-0">
            <button type="button" aria-haspopup="menu" aria-expanded={plusOpen}
              aria-label={t('chat.workspace_tabs.new_tab')}
              onClick={() => { setContextMenu(null); setPlusOpen((open) => !open); }}
              className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
              <Plus className="size-4" />
            </button>
            {plusOpen && (
              <div role="menu" data-workspace-plus-menu
                className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
                  'absolute right-0 top-full mt-1 w-64 border p-1.5')}>
                {WORKSPACE_PLUS_ORDER.map(plusRow)}
                <div role="separator" className="my-1 border-t border-border" />
                {plusRow(WORKSPACE_PLUS_SEPARATOR_KIND)}
              </div>
            )}
          </div>
          </div>
          {/* Every open tab stays mounted (hidden when inactive) so a
              running terminal and open file tabs survive tab switches. */}
          {state.tabs.map((kind) => (
            <div key={kind} role="tabpanel" data-workspace-tab-panel={kind}
              hidden={state.active !== kind}
              className={cn('min-h-0 flex-1 flex-col overflow-hidden p-3',
                state.active === kind ? 'flex' : 'hidden')}>
              {renderContent(kind)}
            </div>
          ))}
        </>
      )}
      {contextMenu && (
        <div role="menu" data-workspace-tab-context-menu
          style={{ left: Math.min(contextMenu.x, Math.max(0, (typeof window === 'undefined' ? contextMenu.x + 240 : window.innerWidth - 240))), top: contextMenu.y }}
          className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
            'fixed w-56 border p-1.5')}>
          {contextItem('close', t('chat.workspace_tabs.menu_close'),
            () => setState((prev) => closeWorkspaceTab(prev, contextMenu.kind)))}
          {contextItem('close-others', t('chat.workspace_tabs.menu_close_others'),
            () => setState((prev) => closeOtherWorkspaceTabs(prev, contextMenu.kind)),
            state.tabs.length < 2)}
          {contextItem('close-right', t('chat.workspace_tabs.menu_close_right'),
            () => setState((prev) => closeWorkspaceTabsToRight(prev, contextMenu.kind)),
            state.tabs.indexOf(contextMenu.kind) === state.tabs.length - 1)}
        </div>
      )}
    </aside>
  );
}

/** Explicit empty state for tab kinds whose real surface lands in a
 *  later batch — no placeholder controls. */
export function WorkspaceTabEmptyState({ kind, t }: {
  kind: WorkspaceTabKind; t: Translate;
}) {
  const Icon = WORKSPACE_TAB_ICONS[kind];
  return (
    <div data-workspace-tab-empty={kind}
      className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
      <Icon className="size-6 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">
        {t(`chat.workspace_tabs.empty_${kind.replace('-', '_')}`)}
      </p>
    </div>
  );
}
