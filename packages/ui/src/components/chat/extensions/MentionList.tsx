import React, { forwardRef, useEffect, useImperativeHandle, useState, useRef } from 'react';
import { cn } from '../../../lib/utils';
import { PopoverSurface } from '../../ui/popover';
import { CHAT_OVERLAY_ROW, CHAT_OVERLAY_HIGHLIGHT, OVERLAY_MENU_ROW } from '../../ui/overlay-styles';

export interface MentionItem {
  id: string;
  label: string;
  desc?: string;
  type: string;
  icon: any;
  disabled?: boolean;
}

interface MentionListProps {
  items: MentionItem[];
  command: (item: MentionItem) => void;
}

export const MentionList = forwardRef((props: MentionListProps, ref) => {
  const [selectedIndex, setSelectedIndex] = useState(0);

  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelectedIndex(0);
  }, [props.items]);

  useEffect(() => {
    if (!listRef.current) return;
    const items = listRef.current.querySelectorAll<HTMLButtonElement>('[data-mention-item]');
    if (items[selectedIndex]) {
      items[selectedIndex].scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  const step = (from: number, delta: number) => {
    if (props.items.length === 0) return from;
    let next = from;
    for (let i = 0; i < props.items.length; i += 1) {
      next = (next + delta + props.items.length) % props.items.length;
      if (!props.items[next]?.disabled) return next;
    }
    return from;
  };

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }: { event: KeyboardEvent }) => {
      if (event.key === 'ArrowUp') {
        setSelectedIndex(step(selectedIndex, -1));
        return true;
      }
      if (event.key === 'ArrowDown') {
        setSelectedIndex(step(selectedIndex, 1));
        return true;
      }
      if (event.key === 'Enter') {
        selectItem(selectedIndex);
        return true;
      }
      return false;
    },
  }));

  const selectItem = (index: number) => {
    const item = props.items[index];
    if (item && !item.disabled) {
      props.command(item);
    }
  };

  return (
    <PopoverSurface className="w-[320px] max-w-[calc(100vw_-_2rem)] overflow-hidden font-sans">
      <div className="px-3 py-2 border-b border-border flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">Add Context</span>
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground/80">
          <kbd className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[9px] text-muted-foreground">↑↓</kbd>
          <kbd className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[9px] text-muted-foreground">↵</kbd>
        </div>
      </div>
      <div ref={listRef} className="p-1 max-h-64 overflow-y-auto no-scrollbar">
        {props.items.length > 0 ? props.items.map((opt, idx) => {
          const isActive = idx === selectedIndex;
          return (
            <button
              key={opt.id}
              data-mention-item
              data-mention-truncated={opt.disabled || undefined}
              disabled={opt.disabled}
              onClick={() => selectItem(idx)}
              onMouseEnter={() => {
                if (!opt.disabled) setSelectedIndex(idx);
              }}
              className={cn(
                CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, "flex items-center w-full text-left",
                isActive && !opt.disabled && CHAT_OVERLAY_HIGHLIGHT,
                opt.disabled && "cursor-default opacity-70"
              )}
            >
              <div className="w-5 h-5 flex items-center justify-center shrink-0 transition-all">
                {opt.icon && <opt.icon className="size-4 text-muted-foreground" />}
              </div>
              <span className="flex-1 truncate">
                <span className="text-sm font-medium text-foreground">{opt.label}</span>
                <span className="ml-2 text-xs text-muted-foreground">{opt.desc}</span>
              </span>
              {isActive && !opt.disabled && <span className="text-xs text-muted-foreground font-medium shrink-0">↵</span>}
            </button>
          );
        }) : (
          <div className="px-3 py-4 text-center text-[13px] text-muted-foreground/80">No matches found</div>
        )}
      </div>
    </PopoverSurface>
  );
});

MentionList.displayName = 'MentionList';
