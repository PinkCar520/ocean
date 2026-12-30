'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, MoreHorizontal } from 'lucide-react';
import { cn } from '../../lib/utils';
import { UI_LAYER } from '../ui/layers';
import { CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW } from '../ui/overlay-styles';

export interface PaneMenuItem {
  id: string;
  label: string;
  checked?: boolean;
  /** Unavailable items stay visible with the reason, never fake. */
  disabled?: boolean;
  reason?: string;
  separatorBefore?: boolean;
  suffix?: string;
  danger?: boolean;
  onSelect?: () => void;
  /** Flyout submenu (e.g. File list position: Top / Left); the
   *  parent row itself selects nothing. */
  children?: PaneMenuItem[];
}

/** "…" menu shared by the workspace tab panes (DESIGN.md §3 surface).
 *  `trigger` replaces the default "…" glyph (e.g. a labeled dropdown
 *  button); menu behavior and surface stay identical. */
export function PaneMenu({ label, items, dataAttr, trigger, triggerClassName, compact = false }: {
  label: string;
  items: PaneMenuItem[];
  dataAttr: string;
  trigger?: React.ReactNode;
  triggerClassName?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [submenuId, setSubmenuId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !rootRef.current?.contains(event.target)) {
        setOpen(false); setSubmenuId(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); setSubmenuId(null); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button type="button" aria-haspopup="menu" aria-expanded={open}
        aria-label={label} title={label}
        onClick={() => { setOpen((value) => !value); setSubmenuId(null); }}
        className={triggerClassName
          ?? 'rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground'}>
        {trigger ?? <MoreHorizontal className="size-4" />}
      </button>
      {open && (
        <div role="menu" {...{ [dataAttr]: true }}
          className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
            compact ? 'absolute right-0 top-full mt-1 w-52 border p-1' : 'absolute right-0 top-full mt-1 w-72 border p-1.5')}>
          {items.map((item) => (
            <React.Fragment key={item.id}>
              {item.separatorBefore && (
                <div role="separator" className="my-1 border-t border-border" />
              )}
              {item.children ? (
                <div className="relative"
                  onMouseEnter={() => setSubmenuId(item.id)}
                  onMouseLeave={() => setSubmenuId((value) =>
                    value === item.id ? null : value)}>
                  <button type="button" role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={submenuId === item.id}
                    data-pane-menu-item={item.id}
                    onClick={() => setSubmenuId((value) =>
                      value === item.id ? null : item.id)}
                    className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                      compact && 'min-h-8 gap-1 px-2 py-1',
                      'flex w-full items-center text-left text-foreground')}>
                    {!compact && <span className="size-4 shrink-0" />}
                    <span className="min-w-0 flex-1 truncate">
                      {item.label}
                    </span>
                    {item.suffix && <span className="shrink-0 text-xs text-muted-foreground">{item.suffix}</span>}
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                  {submenuId === item.id && (
                    <div role="menu" data-pane-submenu={item.id}
                      className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
                        'absolute right-full top-0 w-48 border p-1.5')}>
                      {item.children.map((child) => (
                        <button key={child.id} type="button"
                          role="menuitemcheckbox"
                          aria-checked={child.checked ?? false}
                          data-pane-menu-item={child.id}
                          disabled={child.disabled}
                          onClick={() => {
                            setOpen(false); setSubmenuId(null);
                            child.onSelect?.();
                          }}
                          className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                            'flex w-full items-center text-left text-foreground disabled:cursor-not-allowed disabled:opacity-50')}>
                          <span className="flex size-4 shrink-0 items-center justify-center">
                            {child.checked && <Check className="size-3.5" />}
                          </span>
                          <span className="min-w-0 truncate">
                            {child.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
              <button type="button" role="menuitemcheckbox"
                aria-checked={item.checked ?? false}
                data-pane-menu-item={item.id}
                disabled={item.disabled}
                onClick={() => { setOpen(false); item.onSelect?.(); }}
                className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                  compact && 'min-h-8 gap-1 px-2 py-1',
                  'flex w-full items-center text-left text-foreground disabled:cursor-not-allowed disabled:opacity-50')}>
                {(!compact || item.checked) && <span className="flex size-4 shrink-0 items-center justify-center">
                  {item.checked && <Check className="size-3.5" />}
                </span>}
                <span className={cn('min-w-0', compact && 'flex-1', item.danger && 'text-status-danger')}>
                  <span className="block truncate">{item.label}</span>
                  {item.disabled && item.reason && (
                    <span className="block text-[11px] leading-snug text-muted-foreground">
                      {item.reason}
                    </span>
                  )}
                </span>
              </button>
              )}
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
