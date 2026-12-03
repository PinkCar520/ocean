'use client'

import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { cn } from '../../lib/utils'

export type ToastTone = 'info' | 'success' | 'error'

export function Toast({ tone = 'info', children, onDismiss, dismissLabel = 'Dismiss notification', className, ...props }: ComponentPropsWithoutRef<'div'> & {
  tone?: ToastTone
  children: ReactNode
  onDismiss?: () => void
  dismissLabel?: string
}) {
  const Icon = tone === 'error' ? XCircle : tone === 'success' ? CheckCircle2 : Info
  return (
    <div {...props} role={tone === 'error' ? 'alert' : 'status'} className={cn('pointer-events-auto flex min-h-8 items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-[13px] font-medium text-foreground shadow-ocean-toast', className)}>
      <Icon aria-hidden="true" className={cn('size-4 shrink-0', tone === 'error' ? 'text-destructive' : tone === 'success' ? 'text-status-success' : 'text-muted-foreground')} />
      <span className={cn('min-w-0 flex-1 break-words', tone === 'error' && 'text-destructive')}>{children}</span>
      {onDismiss && <button type="button" aria-label={dismissLabel} onClick={onDismiss} className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"><X className="size-4" /></button>}
    </div>
  )
}
