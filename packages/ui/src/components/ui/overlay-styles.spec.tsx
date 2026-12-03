import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { cn } from '../../lib/utils';
import { Dialog, DialogTitle } from './dialog';
import { CHAT_OVERLAY_SURFACE, CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, OVERLAY_TITLE, CONFIRM_CANCEL, CONFIRM_DELETE } from './overlay-styles';
import { HeaderIconButton } from '../chat/HeaderIconButton';
import { Card } from './card';
import { PopoverSurface } from './popover';
import { UI_LAYER, UI_LAYER_INDEX } from './layers';
import { Button } from './button';
import { Input } from './input';

describe('Ocean overlay design contract', () => {
  it('renders canonical cards, anchored surfaces and controls without legacy styles', () => {
    const card = renderToStaticMarkup(<Card data-testid="card">Card</Card>);
    const popover = renderToStaticMarkup(<PopoverSurface data-testid="popover">Popover</PopoverSurface>);
    for (const markup of [card, popover]) {
      expect(markup).toContain('rounded-2xl');
      expect(markup).toContain('bg-card');
      expect(markup).toContain('border-border');
      expect(markup).not.toContain('bg-card/');
    }
    expect(popover).toContain(UI_LAYER.popover);
    for (const markup of [renderToStaticMarkup(<Button>Save</Button>), renderToStaticMarkup(<Input />)]) {
      expect(markup).toContain('rounded-lg');
      expect(markup).toContain('h-9');
    }
  });

  it('preserves the approved stacking order for Tailwind and imperative overlays', () => {
    expect(UI_LAYER_INDEX).toEqual({ navigation: 200, popover: 300, modal: 400, modalPopover: 450, tooltip: 500, toast: 600 });
    expect(Object.keys(UI_LAYER_INDEX)).toEqual(Object.keys(UI_LAYER));
    for (const key of Object.keys(UI_LAYER) as Array<keyof typeof UI_LAYER>) {
      expect(UI_LAYER[key]).toBe(`z-[${UI_LAYER_INDEX[key]}]`);
    }
  });

  it('defines a single opaque surface and neutral row design', () => {
    expect(CHAT_OVERLAY_SURFACE.split(' ')).toEqual(expect.arrayContaining(['bg-card', 'rounded-2xl', 'border-border']));
    expect(CHAT_OVERLAY_SURFACE).not.toContain('bg-card/');
    expect(CHAT_OVERLAY_ROW.split(' ')).toEqual(expect.arrayContaining(['rounded-xl', 'hover:bg-muted', 'focus:bg-muted']));
  });

  it('renders the canonical medium weight dialog title', () => {
    const markup = renderToStaticMarkup(<Dialog><DialogTitle>Confirm</DialogTitle></Dialog>);
    expect(markup).toContain(OVERLAY_TITLE);
    expect(markup).not.toContain('font-semibold');
  });

  it('retains compact overrides for icon-only menu items', () => {
    const classes = cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, 'size-7 min-h-0 p-0');
    expect(classes).toContain('min-h-0');
    expect(classes).not.toContain('min-h-9');
    expect(classes).toContain('hover:bg-muted');
  });

  it('keeps confirmation actions equal in size and destructive action semantic', () => {
    for (const styles of [CONFIRM_CANCEL, CONFIRM_DELETE]) {
      expect(styles.split(' ')).toEqual(expect.arrayContaining(['h-9', 'rounded-lg', 'font-medium', 'focus-visible:outline-primary']));
    }
    expect(CONFIRM_DELETE).toContain('bg-destructive');
    expect(CONFIRM_CANCEL).toContain('bg-card');
  });

  it('keeps the approved header button geometry and native disabled semantics', () => {
    const markup = renderToStaticMarkup(<HeaderIconButton disabled aria-label="Share" />);
    expect(markup).toContain('h-7 w-8');
    expect(markup).toContain('[&amp;&gt;svg]:size-4');
    expect(markup).toContain('disabled=""');
    expect(markup).toContain('aria-label="Share"');
  });
});
