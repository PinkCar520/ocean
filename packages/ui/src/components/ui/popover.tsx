import * as React from 'react'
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
