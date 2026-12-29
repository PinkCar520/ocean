'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, MoreHorizontal } from 'lucide-react';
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
  onSelect?: () => void;
}

/** "…" menu shared by the workspace tab panes (DESIGN.md §3 surface). */
export function PaneMenu({ label, items, dataAttr }: {
  label: string;
  items: PaneMenuItem[];
  dataAttr: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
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
        onClick={() => setOpen((value) => !value)}
        className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
        <MoreHorizontal className="size-4" />
      </button>
      {open && (
        <div role="menu" {...{ [dataAttr]: true }}
          className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
            'absolute right-0 top-full mt-1 w-72 border p-1.5')}>
          {items.map((item) => (
            <React.Fragment key={item.id}>
              {item.separatorBefore && (
                <div role="separator" className="my-1 border-t border-border" />
              )}
              <button type="button" role="menuitemcheckbox"
                aria-checked={item.checked ?? false}
                data-pane-menu-item={item.id}
                disabled={item.disabled}
                onClick={() => { setOpen(false); item.onSelect?.(); }}
                className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                  'flex w-full items-center text-left text-foreground disabled:cursor-not-allowed disabled:opacity-50')}>
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {item.checked && <Check className="size-3.5" />}
                </span>
                <span className="min-w-0">
                  <span className="block truncate">{item.label}</span>
                  {item.disabled && item.reason && (
                    <span className="block text-[11px] leading-snug text-muted-foreground">
                      {item.reason}
                    </span>
                  )}
                </span>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
