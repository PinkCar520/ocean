"use client"

// Preserve the existing entry point's visual defaults; shared behavior has one implementation.
import { createDropdownMenuPrimitives } from './dropdown-menu-implementation'

export const { DropdownMenuSubContent, DropdownMenuContent, DropdownMenuItem } = createDropdownMenuPrimitives('shared')
export { DropdownMenu, DropdownMenuTrigger, DropdownMenuCheckboxItem, DropdownMenuRadioItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuGroup, DropdownMenuPortal, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuRadioGroup } from './dropdown-menu-implementation'

// Chat-specific overlay surface and row tokens.
export const CHAT_OVERLAY_SURFACE = "rounded-2xl border-border bg-card backdrop-blur-xl shadow-[0_10px_30px_rgba(0,0,0,0.1)]";
export const CHAT_OVERLAY_HIGHLIGHT = "bg-muted";
export const CHAT_OVERLAY_ROW = "rounded-xl transition-colors hover:bg-muted focus:bg-muted data-[state=open]:bg-muted";
