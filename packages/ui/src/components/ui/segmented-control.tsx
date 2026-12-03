'use client'

import * as React from 'react'
import { cn } from '../../lib/utils'

type Option<T extends string> = { value: T; label: React.ReactNode; disabled?: boolean }
interface SegmentedControlProps<T extends string> extends Omit<React.ComponentPropsWithoutRef<'div'>, 'children' | 'onChange'> {
  value: T
  options: readonly Option<T>[]
  onValueChange: (value: T) => void
  variant?: 'equal' | 'content' | 'pill'
  itemClassName?: string
  indicatorClassName?: string
}

export function SegmentedControl<T extends string>({ value, options, onValueChange, variant = 'equal', className, itemClassName, indicatorClassName, ...props }: SegmentedControlProps<T>) {
  const refs = React.useRef<Array<HTMLButtonElement | null>>([])
  const groupRef = React.useRef<HTMLDivElement>(null)
  const [geometry, setGeometry] = React.useState<{ left: number; width: number } | null>(null)
  const selected = options.findIndex(option => option.value === value)
  const enabled = options.map((option, index) => option.disabled ? -1 : index).filter(index => index >= 0)
  const active = enabled.includes(selected) ? selected : enabled[0]
  React.useEffect(() => {
    if (variant === 'equal') return
    const measure = () => {
      const target = refs.current[selected]
      if (!target) { setGeometry(null); return }
      const next = { left: target.offsetLeft, width: target.offsetWidth }
      setGeometry(previous => previous !== null && previous.left === next.left && previous.width === next.width ? previous : next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    if (groupRef.current) observer.observe(groupRef.current)
    refs.current.slice(0, options.length).forEach(element => { if (element) observer.observe(element) })
    return () => observer.disconnect()
  }, [selected, variant, options.length])
  const indicatorStyle = variant === 'equal'
    ? { width: `calc((100% - ${(options.length - 1) * .25}rem) / ${Math.max(1, options.length)})`, transform: `translateX(calc(${selected * 100}% + ${selected * .25}rem))` }
    : geometry ? { width: geometry.width, transform: `translateX(${geometry.left}px)` } : undefined
  return (
    <div {...props} role="radiogroup" className={cn(
      variant === 'pill' ? 'inline-flex items-center rounded-full border border-border bg-card/60 p-1.5' : 'flex h-10 items-stretch rounded-2xl border border-border/50 bg-muted p-1',
      className
    )}>
      <div ref={groupRef} className={cn('relative w-full', variant === 'equal' ? 'grid gap-1' : variant === 'pill' ? 'flex gap-1.5' : 'flex gap-1')}
        style={variant === 'equal' ? { gridTemplateColumns: `repeat(${Math.max(1, options.length)}, minmax(0, 1fr))` } : undefined}>
        {selected >= 0 && indicatorStyle && <span aria-hidden="true" className={cn(
          'pointer-events-none absolute inset-y-0 left-0 transition-[transform,width] duration-300 ease-out motion-reduce:transition-none',
          variant === 'pill' ? 'rounded-full bg-muted' : 'rounded-xl bg-card shadow-sm', indicatorClassName
        )} style={indicatorStyle} />}
        {options.map((option, index) => <button key={option.value} ref={element => { refs.current[index] = element }} type="button" role="radio" aria-checked={selected === index} disabled={option.disabled} tabIndex={active === index ? 0 : -1}
          className={cn('relative z-10 flex min-w-0 items-center justify-center gap-1.5 transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50',
            variant === 'pill' ? 'rounded-full px-6 py-2 text-base font-semibold' : variant === 'content' ? 'rounded-xl px-3 text-sm font-medium' : 'rounded-xl px-1.5 py-1 text-sm font-medium',
            selected === index ? 'text-foreground' : 'text-muted-foreground hover:text-foreground', itemClassName)}
          onClick={() => onValueChange(option.value)}
          onKeyDown={event => {
            const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
            if (!enabled.length || (!step && event.key !== 'Home' && event.key !== 'End')) return
            event.preventDefault()
            const next = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled[enabled.length - 1] : enabled[(enabled.indexOf(index) + step + enabled.length) % enabled.length]
            refs.current[next]?.focus()
            onValueChange(options[next].value)
          }}>{option.label}</button>)}
      </div>
    </div>
  )
}
