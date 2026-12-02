import React, { forwardRef, useEffect, useImperativeHandle, useState, useRef } from 'react';
import { cn } from '../../../lib/utils';
import { PopoverSurface } from '../../ui/popover';
import { CHAT_OVERLAY_ROW, CHAT_OVERLAY_HIGHLIGHT, OVERLAY_MENU_ROW } from '../../ui/overlay-styles';
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '../../ui/tooltip';

export interface SlashItem {
  id: string;
  label: string;
  desc?: string;
  action: string;
  type: string;
  icon: any;
}

interface SlashListProps {
  items: SlashItem[];
  command: (item: SlashItem) => void;
}

export const SlashList = forwardRef((props: SlashListProps, ref) => {
  const [selectedIndex, setSelectedIndex] = useState(0);

  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelectedIndex(0);
  }, [props.items]);

  useEffect(() => {
    if (!listRef.current) return;
    const items = listRef.current.querySelectorAll<HTMLButtonElement>('[data-slash-item]');
    if (items[selectedIndex]) {
      items[selectedIndex].scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }: { event: KeyboardEvent }) => {
      if (event.key === 'ArrowUp') {
        setSelectedIndex((selectedIndex + props.items.length - 1) % props.items.length);
        return true;
      }
      if (event.key === 'ArrowDown') {
        setSelectedIndex((selectedIndex + 1) % props.items.length);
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
    if (item) {
      props.command(item);
    }
  };

  return (
    <TooltipProvider>
      <PopoverSurface className="w-56 max-w-[calc(100vw_-_2rem)] overflow-hidden font-sans">
        <div className="px-3 py-2 border-b border-border flex items-center justify-between">
          <span className="text-xs font-medium text-muted-foreground">Commands</span>
          <div className="flex items-center gap-2 text-[10px] text-muted-foreground/80">
            <kbd className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[9px] text-muted-foreground">↑↓</kbd>
            <kbd className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[9px] text-muted-foreground">↵</kbd>
          </div>
        </div>
        <div ref={listRef} className="p-1 max-h-64 overflow-y-auto">
          {props.items.length > 0 ? props.items.map((opt, idx) => {
            const isActive = idx === selectedIndex;
            const showSeparator = idx > 0 && props.items[idx - 1].type !== opt.type;
            return (
              <React.Fragment key={opt.id}>
                {showSeparator && <div className="h-px bg-border/80 my-1 mx-2" />}
                <Tooltip open={isActive && !!opt.desc}>
                  <TooltipTrigger asChild>
                    <button
                      data-slash-item
                      onClick={() => selectItem(idx)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={cn(
                        CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, "flex items-center w-full text-left relative group",
                        isActive && CHAT_OVERLAY_HIGHLIGHT
                      )}
                    >
                      <div className="w-5 h-5 flex items-center justify-center shrink-0 transition-all">
                        {opt.icon && <opt.icon className="size-4 text-muted-foreground" />}
                      </div>
                      <span className="flex-1 truncate">
                        <span className="text-sm font-medium text-foreground">{opt.label}</span>
                      </span>
                      {isActive && <span className="text-xs text-muted-foreground font-medium shrink-0 ml-2">↵</span>}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="right"
                    sideOffset={12}
                    align="start"
                    variant="detail"
                    className="w-[340px] max-w-[calc(100vw_-_2rem)] whitespace-normal pointer-events-none"
                  >
                    {opt.desc}
                  </TooltipContent>
                </Tooltip>
              </React.Fragment>
            );
          }) : (
            <div className="px-3 py-4 text-center text-[13px] text-muted-foreground/80">No commands found</div>
          )}
        </div>
      </PopoverSurface>
    </TooltipProvider>
  );
});

SlashList.displayName = 'SlashList';
