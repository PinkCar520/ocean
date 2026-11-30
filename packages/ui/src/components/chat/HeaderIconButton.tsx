import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/utils';

export const HeaderIconButton = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<'button'>>(
  ({ className, type = 'button', ...props }, ref) => (
    <button
      {...props}
      ref={ref}
      type={type}
      className={cn(
        'titlebar-no-drag pointer-events-auto inline-flex h-7 w-8 shrink-0 items-center justify-center rounded-lg text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0',
        className,
      )}
    />
  ),
);

HeaderIconButton.displayName = 'HeaderIconButton';
