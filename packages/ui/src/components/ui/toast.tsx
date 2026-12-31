'use client'

import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { cn } from '../../lib/utils'

export type ToastTone = 'info' | 'success' | 'error' | 'warning'

export function Toast({ tone = 'info', title, children, onDismiss, dismissLabel = 'Dismiss notification', className, ...props }: ComponentPropsWithoutRef<'div'> & {
  tone?: ToastTone
  title?: string
  children: ReactNode
  onDismiss?: () => void
  dismissLabel?: string
}) {
  const Icon = tone === 'error' ? XCircle
    : tone === 'warning' ? AlertTriangle
      : tone === 'success' ? CheckCircle2 : Info
  return (
    <div {...props} role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'} className={cn('pointer-events-auto flex min-h-8 items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-[13px] font-medium text-foreground shadow-ocean-toast', title && 'items-start', className)}>
      <Icon aria-hidden="true" className={cn('size-4 shrink-0', title && 'mt-0.5', tone === 'error' ? 'text-destructive' : tone === 'warning' ? 'text-status-warning' : tone === 'success' ? 'text-status-success' : 'text-muted-foreground')} />
      <div className={cn('min-w-0 flex-1 break-words', !title && tone === 'error' && 'text-destructive')}>
        {title && <p className="text-[13px] font-semibold text-foreground">{title}</p>}
        <div className={cn(title && 'mt-0.5 text-[13px] font-normal text-muted-foreground')}>
          {children}
        </div>
      </div>
      {onDismiss && <button type="button" aria-label={dismissLabel} onClick={onDismiss} className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"><X className="size-4" /></button>}
    </div>
  )
}
