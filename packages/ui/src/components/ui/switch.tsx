'use client'

import * as React from 'react'
import { cn } from '../../lib/utils'

export interface SwitchProps extends Omit<React.ComponentPropsWithoutRef<'button'>, 'onChange' | 'children' | 'role' | 'aria-checked' | 'type'> {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  ({ checked, onCheckedChange, className, onClick, ...props }, ref) => (
    <button {...props} ref={ref} type="button" role="switch" aria-checked={checked}
      className={cn('relative inline-flex h-5 w-10 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50', checked ? 'bg-primary' : 'bg-border', className)}
      onClick={event => { onClick?.(event); if (!event.defaultPrevented) onCheckedChange(!checked) }}>
      <span aria-hidden="true" className={cn('pointer-events-none absolute left-0.5 top-0.5 size-4 rounded-full bg-card shadow-sm transition-transform duration-200 motion-reduce:transition-none', checked && 'translate-x-5')} />
    </button>
  ),
)
Switch.displayName = 'Switch'
