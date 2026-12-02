'use client';

import { useState } from 'react';
import { Button, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel } from '@ocean/ui';
import { cn } from '@ocean/ui/lib/utils';

export interface SpaceOption {
  id: string;
  name: string;
  type: string;
  icon?: string | null;
  role?: string;
}

/**
 * SpaceSwitcher —— Phase 6：全局 Space 切换 + 当前身份提示。
 * 展示当前 Space 徽标；点击展开菜单在 Work / Life 之间切换。
 * 生命周期：activeSpaceId 持久化于 localStorage；切换回调由父级处理数据刷新。
 */
export function SpaceSwitcher({
  spaces,
  activeSpaceId,
  onChange,
  onCreateLife,
}: {
  spaces: SpaceOption[];
  activeSpaceId: string;
  onChange: (spaceId: string) => void;
  onCreateLife?: () => void;
}) {
  const [open, setOpen] = useState(false);

  const active = spaces.find((s) => s.id === activeSpaceId) ?? {
    id: activeSpaceId,
    name: activeSpaceId,
    type: 'work',
    icon: null,
  };

  const typeLabel: Record<string, string> = {
    work: 'Work',
    life: 'Life',
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
      <Button variant="outline"
        type="button"
        className={cn(
          'shrink-0 bg-card px-3',
          'text-foreground hover:bg-muted',
        )}
      >
        <span
          className={cn(
            'inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold text-white',
            active.type === 'life' ? 'bg-emerald-500' : 'bg-indigo-500',
          )}
        >
          {active.type === 'life' ? 'L' : 'W'}
        </span>
        <span>{active.name}</span>
        <span className="text-xs text-muted-foreground">{typeLabel[active.type] ?? active.type}</span>
        <svg className="size-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>切换空间</DropdownMenuLabel>
          {spaces.map((space) => (
            <DropdownMenuItem
              key={space.id}
              onSelect={() => {
                onChange(space.id);
                setOpen(false);
              }}
              className={cn(
                'cursor-pointer',
                space.id === activeSpaceId
                  ? 'bg-muted text-foreground'
                  : 'text-foreground',
              )}
            >
              <span
                className={cn(
                  'inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold text-white',
                  space.type === 'life' ? 'bg-emerald-500' : 'bg-indigo-500',
                )}
              >
                {space.type === 'life' ? 'L' : 'W'}
              </span>
              <span className="flex-1 truncate">{space.name}</span>
              {space.role && <span className="text-xs text-muted-foreground">{space.role}</span>}
            </DropdownMenuItem>
          ))}
          {!spaces.some((sp) => sp.type === 'life') && onCreateLife && (
            <DropdownMenuItem
              onSelect={() => {
                onCreateLife();
                setOpen(false);
              }}
              className="cursor-pointer text-emerald-600 dark:text-emerald-400"
            >
              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-[10px] font-bold text-white">L</span>
              <span>创建生活空间（Life）</span>
            </DropdownMenuItem>
          )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
