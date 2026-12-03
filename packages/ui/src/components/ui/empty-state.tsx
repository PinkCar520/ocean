import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { cn } from '../../lib/utils'

export function EmptyState({ icon, title, description, action, className, ...props }: Omit<ComponentPropsWithoutRef<'div'>, 'title' | 'children'> & { icon?: ReactNode; title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  return <div {...props} className={cn('flex flex-col items-center justify-center gap-2 py-16 text-center text-muted-foreground', className)}>
    {icon && <span aria-hidden="true" className="mb-1 [&_svg]:size-8">{icon}</span>}
    <p className="text-sm font-medium text-foreground">{title}</p>
    {description && <p className="max-w-sm text-sm leading-relaxed">{description}</p>}
    {action && <div className="mt-2">{action}</div>}
  </div>
}
