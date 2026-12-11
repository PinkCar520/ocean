/** Renderer-independent subset consumed by the reference virtual-scroll hook.
 * A scrollable host must implement actual viewport clipping and clamp bounds.
 * The native terminal tail adapter below is sticky-only; it does not simulate
 * scrolling or claim to implement the reference renderer. */
export interface VirtualScrollHandle {
  scrollTo(y: number): void;
  getScrollTop(): number;
  getPendingDelta(): number;
  getViewportHeight(): number;
  isSticky(): boolean;
  subscribe(listener: () => void): () => void;
  setClampBounds(min: number | undefined, max: number | undefined): void;
}
export function createNativeTailHandle(readViewportHeight:()=>number):VirtualScrollHandle {
  return {
    scrollTo:()=>{}, getScrollTop:()=>0, getPendingDelta:()=>0,
    getViewportHeight:readViewportHeight, isSticky:()=>true,
    subscribe:()=>()=>{}, setClampBounds:()=>{},
  };
}
