import type { ComponentPropsWithoutRef } from 'react'
import { cn } from '../../lib/utils'

const tones = {
  neutral: 'bg-muted text-muted-foreground',
  success: 'bg-status-success-tint/10 text-status-success',
  warning: 'bg-status-warning-tint/10 text-status-warning',
  danger: 'bg-status-danger-tint/10 text-status-danger',
  info: 'bg-status-info-tint/10 text-status-info',
} as const

export function Status({ tone = 'neutral', className, ...props }: ComponentPropsWithoutRef<'span'> & { tone?: keyof typeof tones }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium', tones[tone], className)} {...props} />
}
