import * as React from 'react'
import { cn } from '../../lib/utils'
import { CARD_SURFACE } from './overlay-styles'

export const Card = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<'div'>>(
  ({ className, ...props }, ref) => <div ref={ref} className={cn(CARD_SURFACE, className)} {...props} />,
)
Card.displayName = 'Card'
