'use client'

import { useRef, useState, type ComponentProps } from 'react'
import { ConfirmDialog } from './confirm-dialog'

type Props = Omit<ComponentProps<typeof ConfirmDialog>, 'onConfirm' | 'busy' | 'error'> & {
  onConfirm: () => Promise<void>
  errorMessage: string
}

export function AsyncConfirmDialog({ open, onOpenChange, onConfirm, errorMessage, ...props }: Props) {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const changeOpen = (next: boolean) => {
    if (pending.current) return
    setError(false)
    onOpenChange(next)
  }
  const confirm = async () => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError(false)
    try {
      await onConfirm()
      onOpenChange(false)
    } catch (cause) {
      console.error('Confirmation action failed:', cause)
      setError(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return <ConfirmDialog {...props} open={open} onOpenChange={changeOpen} onConfirm={() => void confirm()} busy={busy} error={error ? errorMessage : undefined} />
}
