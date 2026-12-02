import * as React from 'react'
import { cn } from '../../lib/utils'

type Option<T extends string> = { value: T; label: React.ReactNode; disabled?: boolean }
interface SegmentedControlProps<T extends string> extends Omit<React.ComponentPropsWithoutRef<'div'>, 'children' | 'onChange'> {
  value: T
  options: readonly Option<T>[]
  onValueChange: (value: T) => void
  itemClassName?: string
  indicatorClassName?: string
}

export function SegmentedControl<T extends string>({ value, options, onValueChange, className, itemClassName, indicatorClassName, ...props }: SegmentedControlProps<T>) {
  const refs = React.useRef<Array<HTMLButtonElement | null>>([])
  const selected = options.findIndex(option => option.value === value)
  const enabled = options.map((option, index) => option.disabled ? -1 : index).filter(index => index >= 0)
  const active = enabled.includes(selected) ? selected : enabled[0]
  return (
    <div {...props} role="radiogroup" className={cn('flex h-10 items-stretch rounded-2xl border border-border/50 bg-muted p-1', className)}>
      <div className="relative grid w-full gap-1" style={{ gridTemplateColumns: `repeat(${Math.max(1, options.length)}, minmax(0, 1fr))` }}>
        {selected >= 0 && <span aria-hidden="true" className={cn('pointer-events-none absolute inset-y-0 left-0 rounded-xl bg-card shadow-sm transition-transform duration-300 ease-out motion-reduce:transition-none', indicatorClassName)}
          style={{ width: `calc((100% - ${(options.length - 1) * .25}rem) / ${options.length})`, transform: `translateX(calc(${selected * 100}% + ${selected * .25}rem))` }} />}
        {options.map((option, index) => <button key={option.value} ref={element => { refs.current[index] = element }} type="button" role="radio" aria-checked={selected === index} disabled={option.disabled} tabIndex={active === index ? 0 : -1}
          className={cn('relative z-10 flex min-w-0 items-center justify-center gap-1.5 rounded-xl px-1.5 py-1 text-sm font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50', selected === index ? 'text-foreground' : 'text-muted-foreground hover:text-foreground', itemClassName)}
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
