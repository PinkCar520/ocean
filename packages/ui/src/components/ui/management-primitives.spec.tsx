import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Textarea, Switch, SegmentedControl, Status, Skeleton, EmptyState, Toast, Popover, PopoverContent, AsyncConfirmDialog } from '../../index'
import { Textarea as InternalTextarea } from './textarea'
import { Switch as InternalSwitch } from './switch'
import { SegmentedControl as InternalSegmentedControl } from './segmented-control'
import { Popover as InternalPopover, PopoverContent as InternalPopoverContent } from './popover'
import { AsyncConfirmDialog as InternalAsyncConfirmDialog } from './async-confirm-dialog'

describe('management primitives', () => {
  it('exports a single canonical identity', () => {
    expect(Textarea).toBe(InternalTextarea)
    expect(Switch).toBe(InternalSwitch)
    expect(SegmentedControl).toBe(InternalSegmentedControl)
    expect(Popover).toBe(InternalPopover)
    expect(PopoverContent).toBe(InternalPopoverContent)
    expect(AsyncConfirmDialog).toBe(InternalAsyncConfirmDialog)
  })
  it('preserves native textarea attributes and configurable sizing', () => {
    const html = renderToStaticMarkup(<Textarea aria-label="Description" rows={4} disabled defaultValue="markdown" className="resize-none min-h-48" />)
    expect(html).toContain('aria-label="Description"')
    expect(html).toContain('rows="4"')
    expect(html).toContain('disabled=""')
    expect(html).toContain('resize-none')
    expect(html).not.toContain('resize-y')
    expect(html).toContain('markdown')
  })
  it('preserves switch state and native disabled semantics', () => {
    const html = renderToStaticMarkup(<Switch checked disabled onCheckedChange={() => {}} aria-label="Enabled" />)
    expect(html).toContain('role="switch"')
    expect(html).toContain('aria-checked="true"')
    expect(html).toContain('disabled=""')
    expect(html).toContain('h-5 w-10')
    expect(html).toContain('translate-x-5')
  })
  it('exposes a single selected segment and skips disabled choices in the tab order', () => {
    const html = renderToStaticMarkup(<SegmentedControl value="light" options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark', disabled: true }]} onValueChange={() => {}} aria-label="Appearance" />)
    expect(html).toContain('role="radiogroup"')
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1)
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1)
    expect(html).toContain('duration-300')
    expect(html).toContain('motion-reduce:transition-none')
  })
  it('renders semantic states, decorative skeletons and readable empty messages', () => {
    expect(renderToStaticMarkup(<Status tone="danger">Failed</Status>)).toContain('text-status-danger')
    expect(renderToStaticMarkup(<Skeleton />)).toContain('aria-hidden="true"')
    expect(renderToStaticMarkup(<Skeleton />)).toContain('motion-reduce:animate-none')
    expect(renderToStaticMarkup(<EmptyState title="No results" description="Try another search" />)).toContain('Try another search')
    const toast = renderToStaticMarkup(<Toast tone="error" onDismiss={() => {}}>Save failed</Toast>)
    expect(toast).toContain('role="alert"')
    expect(toast).toContain('aria-label="Dismiss notification"')
    const warning = renderToStaticMarkup(
      <Toast tone="warning" title="Unable to start desktop" onDismiss={() => {}}>
        Port 5174 is in use by &quot;node&quot; (PID 7744).
      </Toast>,
    )
    expect(warning).toContain('Unable to start desktop')
    expect(warning).toContain('Port 5174 is in use by')
    expect(warning).toContain('text-status-warning')
    expect(warning).toContain('rounded-xl')
    expect(warning).toContain('px-3 py-2')
    expect(warning).not.toContain('rounded-3xl')
  })
})
