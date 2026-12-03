'use client'

import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from './dialog'
import { Button } from './button'
import { CONFIRM_DIALOG_CONTENT, CONFIRM_DIALOG_FOOTER, CONFIRM_CANCEL, CONFIRM_DELETE } from './overlay-styles'

interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description: ReactNode
  cancelLabel: ReactNode
  confirmLabel: ReactNode
  onConfirm?: () => void
  busy?: boolean
  error?: ReactNode
  className?: string
}

export function ConfirmDialog({ open, onOpenChange, title, description, cancelLabel, confirmLabel, onConfirm, busy = false, error, className }: ConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(CONFIRM_DIALOG_CONTENT, className)} showCloseButton={!busy} onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onPointerDownOutside={event => { if (busy) event.preventDefault() }}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="leading-relaxed">{description}</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className={CONFIRM_DIALOG_FOOTER}>
          <Button type="button" variant="outline" className={CONFIRM_CANCEL} disabled={busy} onClick={() => onOpenChange(false)}>{cancelLabel}</Button>
          {onConfirm && <Button type="button" variant="destructive" className={CONFIRM_DELETE} disabled={busy} onClick={onConfirm}>{confirmLabel}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
