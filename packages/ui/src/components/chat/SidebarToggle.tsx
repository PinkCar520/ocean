'use client';

import type { PointerEventHandler } from 'react';
import { cn } from '../../lib/utils';
import { Skeleton } from '../ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { HeaderIconButton } from './HeaderIconButton';
import { SidebarToggleIcon } from './SidebarToggleIcon';

export interface SidebarToggleProps {
  /** Inside the macOS titlebar (right of the traffic lights) instead of the web header row. */
  isElectron?: boolean;
  isFullscreen?: boolean;
  /** The left sidebar is collapsed, so the control offers "expand". */
  collapsed?: boolean;
  /** Draw a plain skeleton block instead of the control (loading skeleton). */
  placeholder?: boolean;
  /** Accessible name and tooltip copy; omitted by the placeholder. */
  label?: string;
  onToggle?: () => void;
  onPointerEnter?: PointerEventHandler<HTMLButtonElement>;
  onPointerLeave?: PointerEventHandler<HTMLButtonElement>;
}

/**
 * The single source of truth for the floating sidebar toggle's geometry.
 * Sidebar and WorkspaceShellSkeleton both render it, so the placeholder and the
 * real control can never drift apart.
 *
 * One position per surface:
 * - Web: vertically centred in the 56px header row, aligned with the module
 *   leading-icon column (px-3 section + px-2.5 row = 22px), with the Ocean
 *   wordmark to its left.
 * - Desktop: inside the macOS titlebar, right after the traffic lights
 *   (20px when fullscreen, 90px when windowed); no brand mark because the OS
 *   chrome already occupies that slot.
 */
export function SidebarToggle({
  isElectron = false,
  isFullscreen = false,
  collapsed = false,
  placeholder = false,
  label,
  onToggle,
  onPointerEnter,
  onPointerLeave,
}: SidebarToggleProps) {
  const button = (
    <HeaderIconButton
      style={{ WebkitAppRegion: 'no-drag' } as any}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onClick={onToggle}
      aria-label={label}
    >
      <SidebarToggleIcon side="left" expanded={!collapsed} />
    </HeaderIconButton>
  );

  // Skeleton state: an inert block with the control's footprint, so nothing
  // reads as clickable before the shell mounts.
  const control = placeholder ? (
    <Skeleton className="h-7 w-8 shrink-0 rounded-lg" />
  ) : label ? (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent variant="inverse" side="bottom">{label}</TooltipContent>
    </Tooltip>
  ) : (
    button
  );

  return (
    <div
      aria-hidden={placeholder || undefined}
      className={cn(
        'z-[230]',
        'hidden md:flex fixed titlebar-no-drag transition-all duration-300',
        !isElectron && 'left-[22px] top-0 h-14 items-center gap-2',
        isElectron && 'top-0 h-14 items-center border-b border-transparent pointer-events-none',
        isElectron && (isFullscreen ? 'left-[20px]' : 'left-[90px]'),
      )}
      style={{ WebkitAppRegion: 'no-drag' } as any}
    >
      {!isElectron && (
        <span
          aria-hidden="true"
          className="pointer-events-none select-none font-brand text-[18px] font-semibold tracking-[-0.01em] text-foreground"
        >
          Ocean
        </span>
      )}
      {control}
    </div>
  );
}
