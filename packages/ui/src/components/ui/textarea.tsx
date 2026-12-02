import * as React from 'react'
import { cn } from '../../lib/utils'
import { CONTROL_RADIUS } from './overlay-styles'

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentPropsWithoutRef<'textarea'>>(
  ({ className, ...props }, ref) => (
    <textarea ref={ref} className={cn(CONTROL_RADIUS, 'min-h-20 w-full resize-y border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50', className)} {...props} />
  ),
)
Textarea.displayName = 'Textarea'
