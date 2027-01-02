import type { ComponentPropsWithoutRef } from 'react'
import { cn } from '../../lib/utils'

export function Skeleton({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  // Foreground tint instead of bg-muted: the muted tone equals the muted shell
  // and is within 2% of the background surface, so muted blocks were invisible
  // on both. A foreground tint reads on either surface, light and dark.
  return <div {...props} aria-hidden="true" className={cn('animate-pulse rounded bg-foreground/10 motion-reduce:animate-none', className)} />
}
