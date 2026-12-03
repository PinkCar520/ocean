import type { ComponentPropsWithoutRef } from 'react'
import { cn } from '../../lib/utils'

export function Skeleton({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return <div {...props} aria-hidden="true" className={cn('animate-pulse rounded bg-muted motion-reduce:animate-none', className)} />
}
