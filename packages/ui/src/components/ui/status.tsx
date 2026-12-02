import type { ComponentPropsWithoutRef } from 'react'
import { cn } from '../../lib/utils'

const tones = {
  neutral: 'bg-muted text-muted-foreground',
  success: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  warning: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  danger: 'bg-destructive/10 text-destructive',
  info: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
} as const

export function Status({ tone = 'neutral', className, ...props }: ComponentPropsWithoutRef<'span'> & { tone?: keyof typeof tones }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium', tones[tone], className)} {...props} />
}
