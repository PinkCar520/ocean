import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { cn } from '../../lib/utils';
import { Dialog, DialogTitle } from './dialog';
import { CHAT_OVERLAY_SURFACE, CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, OVERLAY_TITLE, CONFIRM_CANCEL, CONFIRM_DELETE } from './overlay-styles';
import { HeaderIconButton } from '../chat/HeaderIconButton';

describe('Ocean overlay design contract', () => {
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
