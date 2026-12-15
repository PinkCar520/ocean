import { FrameListeners } from './liveViewport.js';
import React, { useImperativeHandle, useRef, useState, useLayoutEffect, type PropsWithChildren, type Ref, type ComponentProps } from 'react';
import { Box, measureElement, type DOMElement } from 'ink';

// Full-file adaptation of restored-src/src/ink/components/ScrollBox.tsx.
// The reference public handle is retained in full. Ink 6.8.0 has no private
// scrollTop/stickyScroll DOM attributes, overflow:scroll, markDirty or
// scheduleRenderFrom. Keep that state here and use an explicitly clipped
// viewport plus translated content. No direct terminal escape writes.
export type ScrollBoxHandle = {
  scrollTo: (y: number) => void;
  scrollBy: (dy: number) => void;
  /**
   * Scroll so `el`'s top is at the viewport top (plus `offset`). Unlike
   * scrollTo which bakes a number that's stale by the time the throttled
   * render fires, this defers the position read to render time —
   * render-node-to-output reads `el.yogaNode.getComputedTop()` in the
   * SAME Yoga pass that computes scrollHeight. Deterministic. One-shot.
   */
  scrollToElement: (el: DOMElement, offset?: number) => void;
  scrollToBottom: () => void;
  getScrollTop: () => number;
  getPendingDelta: () => number;
  getScrollHeight: () => number;
  /**
   * Like getScrollHeight, but reads Yoga directly instead of the cached
   * value written by render-node-to-output (throttled, up to 16ms stale).
   * Use when you need a fresh value in useLayoutEffect after a React commit
   * that grew content. Slightly more expensive (native Yoga call).
   */
  getFreshScrollHeight: () => number;
  getViewportHeight: () => number;
  /**
   * Absolute screen-buffer row of the first visible content line (inside
   * padding). Used for drag-to-scroll edge detection.
   */
  getViewportTop: () => number;
  /**
   * True when scroll is pinned to the bottom. Set by scrollToBottom, the
   * initial stickyScroll attribute, and by the renderer when positional
   * follow fires (scrollTop at prevMax, content grows). Cleared by
   * scrollTo/scrollBy. Stable signal for "at bottom" that doesn't depend on
   * layout values (unlike scrollTop+viewportH >= scrollHeight).
   */
  isSticky: () => boolean;
  /**
   * Subscribe to imperative scroll changes (scrollTo/scrollBy/scrollToBottom).
   * Does NOT fire for stickyScroll updates done by the Ink renderer — those
   * happen during Ink's render phase after React has committed. Callers that
   * care about the sticky case should treat "at bottom" as a fallback.
   */
  subscribe: (listener: () => void) => () => void;
  /**
   * Set the render-time scrollTop clamp to the currently-mounted children's
   * coverage span. Called by useVirtualScroll after computing its range;
   * render-node-to-output clamps scrollTop to [min, max] so burst scrollTo
   * calls that race past React's async re-render show the edge of mounted
   * content instead of blank spacer. Pass undefined to disable (sticky,
   * cold start).
   */
  setClampBounds: (min: number | undefined, max: number | undefined) => void;
};

export type ScrollBoxProps = Omit<ComponentProps<typeof Box>, 'ref' | 'overflow' | 'overflowX' | 'overflowY' | 'height'> & {
  ref?: Ref<ScrollBoxHandle>;
  height: number;
  stickyScroll?: boolean;
};

/** The position requested by input is separate from the position actually
 * painted: clamps protect against blank spacers while a virtual range settles.
 * The next virtual commit can widen the clamp without losing the request.
 */
type ScrollState = {
  top:number; target:number; pending:number; sticky:boolean; direct:boolean;
  min:number|undefined; max:number|undefined;
  anchor?:{el:DOMElement;offset:number};
};

function relativeTop(el:DOMElement,ancestor:DOMElement):number|undefined {
  let node:DOMElement|undefined=el;
  let top=0;
  while(node&&node!==ancestor){
    if(!node.yogaNode)return undefined;
    top+=node.yogaNode.getComputedTop();
    node=node.parentNode;
  }
  return node===ancestor?top:undefined;
}

function ScrollBox({children,ref,stickyScroll=false,height,...style}:PropsWithChildren<ScrollBoxProps>):React.ReactNode {
  const domRef=useRef<DOMElement>(null);
  const contentRef=useRef<DOMElement>(null);
  const state=useRef<ScrollState>({top:0,target:0,pending:0,sticky:stickyScroll,direct:false,min:undefined,max:undefined});
  const geometry=useRef({height:0,viewport:Math.max(1,Math.floor(height)),viewportTop:0});
  const [,forceRender]=useState(0);
  const listenersRef=useRef(new Set<()=>void>());
  const renderQueuedRef=useRef(false);
  const mounted=useRef(false);
  const notify=()=>{for(const listener of [...listenersRef.current])listener();};
  const schedule=()=>{
    if(renderQueuedRef.current)return;
    renderQueuedRef.current=true;
    queueMicrotask(()=>{
      renderQueuedRef.current=false;
      if(mounted.current)forceRender(n=>n+1);
    });
  };
  const scrollMutated=()=>{notify();schedule();};
  const freshHeight=()=>contentRef.current ? measureElement(contentRef.current).height : geometry.current.height;
  const maxTop=()=>Math.max(0,geometry.current.height-geometry.current.viewport);
  const request=(value:number,direct=false)=>{
    if(!Number.isFinite(value))return;
    const s=state.current;
    s.sticky=false;s.direct=direct;s.anchor=undefined;s.target=Math.max(0,Math.floor(value));
    s.pending=s.target-s.top;
    scrollMutated();
  };
  useImperativeHandle(ref,():ScrollBoxHandle=>({
    scrollTo(y){request(y,true);},
    scrollToElement(el,offset=0){
      const content=contentRef.current;
      if(!content||relativeTop(el,content)===undefined)return;
      state.current.sticky=false;
      state.current.anchor={el,offset};
      scrollMutated();
    },
    scrollBy(dy){
      if(!Number.isFinite(dy))return;
      const s=state.current;
      // A sticky tail can grow between input events. Use current painted
      // position as the starting point, then accumulate pending wheel deltas.
      request((s.sticky?s.top:s.target)+Math.floor(dy));
    },
    scrollToBottom(){
      const s=state.current;
      s.anchor=undefined;s.pending=0;s.sticky=true;s.direct=false;s.target=maxTop();
      scrollMutated();
    },
    getScrollTop(){const s=state.current;return s.direct?s.target:s.top;},
    getPendingDelta(){const s=state.current;return s.direct?0:s.pending;},
    getScrollHeight(){return geometry.current.height;},
    getFreshScrollHeight(){return freshHeight();},
    getViewportHeight(){return geometry.current.viewport;},
    getViewportTop(){return geometry.current.viewportTop;},
    isSticky(){return state.current.sticky;},
    subscribe(listener){listenersRef.current.add(listener);return()=>{listenersRef.current.delete(listener);};},
    setClampBounds(min,max){
      const s=state.current;
      if(s.min===min&&s.max===max)return;
      s.min=min;s.max=max;schedule();
    },
  }),[]);
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  // Ink calculates Yoga before its output pass. Read measurements after
  // commit, then schedule a coalesced update only if geometry or position
  // changed. A detached element anchor is ignored, never dereferenced later.
  const frames = React.useContext(FrameListeners);
  useLayoutEffect(()=>{
    const measure = () => {
    const el=domRef.current,content=contentRef.current;
    if(!el||!content)return;
    const measured=measureElement(el);
    let viewportTop=0;
    for(let node:DOMElement|undefined=el;node;node=node.parentNode)viewportTop+=node.yogaNode?.getComputedTop()??0;
    const nextGeometry={height:freshHeight(),viewport:Math.max(1,measured.height||height),viewportTop};
    const prev=geometry.current;
    const geometryChanged=nextGeometry.height!==prev.height||nextGeometry.viewport!==prev.viewport||nextGeometry.viewportTop!==prev.viewportTop;
    geometry.current=nextGeometry;
    const s=state.current;
    if(s.anchor){
      const top=relativeTop(s.anchor.el,content);
      if(top!==undefined){s.target=Math.max(0,top+s.anchor.offset);s.direct=true;}
      s.anchor=undefined;
    }
    const limit=maxTop();
    const target=s.sticky?limit:Math.max(0,Math.min(s.target,limit));
    const lo=Math.min(limit,Math.max(0,s.min??0));
    const hi=Math.max(lo,Math.min(limit,s.max??limit));
    const next=s.sticky?limit:Math.max(lo,Math.min(target,hi));
    const changed=next!==s.top;
    s.target=target;s.top=next;s.pending=target-next;if(next===target)s.direct=false;
    if(geometryChanged||changed){notify();schedule();}
    };
    measure();
    frames?.add(measure);
    return () => { frames?.delete(measure); };
  });

  return <Box {...style} ref={domRef} flexDirection="column" height={Math.max(1,Math.floor(height))}
    flexShrink={style.flexShrink ?? 0} overflow="hidden">
    <Box ref={contentRef} flexDirection="column" flexShrink={0} width="100%" marginTop={-state.current.top}>
      {children}
    </Box>
  </Box>;
}
export default ScrollBox;
