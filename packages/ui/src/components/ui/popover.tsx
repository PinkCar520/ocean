'use client'

import * as React from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { cn } from '../../lib/utils'
import { CHAT_OVERLAY_SURFACE } from './overlay-styles'
import { usePopoverLayer } from './overlay-context'

// Visual surface for controlled anchored popovers. The caller owns anchoring,
// open/close and focus behavior; dropdowns and modals use their Radix primitives.
export const PopoverSurface = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<'div'>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn(CHAT_OVERLAY_SURFACE, usePopoverLayer(), 'border text-foreground', className)} {...props} />
  ),
)
PopoverSurface.displayName = 'PopoverSurface'

export const Popover = PopoverPrimitive.Root
export const PopoverTrigger = PopoverPrimitive.Trigger
export const PopoverClose = PopoverPrimitive.Close
export const PopoverAnchor = PopoverPrimitive.Anchor

export const PopoverContent = React.forwardRef<
  React.ComponentRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>
>(({ className, sideOffset = 4, align = 'start', ...props }, ref) => {
  const layer = usePopoverLayer()
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content ref={ref} align={align} sideOffset={sideOffset}
        className={cn(layer, CHAT_OVERLAY_SURFACE, 'border text-foreground p-4 outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 motion-reduce:animate-none', className)} {...props} />
    </PopoverPrimitive.Portal>
  )
})
PopoverContent.displayName = 'PopoverContent'
