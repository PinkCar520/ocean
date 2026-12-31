/**
 * Anchored popovers and menus are mutually exclusive: opening one closes
 * every other registered overlay, so a permission popover and an approval
 * menu never cover each other. Registration returns an unregister function.
 */
type Close = () => void;

const overlays = new Map<string, Close>();

export function registerOverlay(id: string, close: Close): () => void {
  overlays.set(id, close);
  return () => {
    if (overlays.get(id) === close) overlays.delete(id);
  };
}

/** Announce that `id` is opening; every other overlay closes. */
export function openOverlay(id: string): void {
  for (const [other, close] of overlays) {
    if (other !== id) close();
  }
}
