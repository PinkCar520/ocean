// FullscreenLayout host adaptation of restored-src/src/components/FullscreenLayout.tsx.
// Preserve the reference two-mode composition, sticky prompt and unseen-divider
// lifecycle. Ocean currently mounts the bounded viewport for history browsing;
// its normal terminal remains native scrollback. Private renderer click,
// portal and selection features require actual host support, not fake events.
import React, {createContext,useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore,type ReactNode,type RefObject} from 'react';
import {Box,Text} from 'ink';
import ScrollBox,{type ScrollBoxHandle} from '../terminal/ScrollBox.js';
import type {StickyPrompt,RenderableMessage} from './VirtualMessageList.js';

export const ScrollChromeContext=createContext<{setStickyPrompt:(p:StickyPrompt|null)=>void}>({setStickyPrompt:()=>{}});
export function useUnseenDivider(messageCount: number): {
  /** Index into messages[] where the divider line renders. Cleared on
   *  sticky-resume (scroll back to bottom) so the "N new" line doesn't
   *  linger once everything is visible. */
  dividerIndex: number | null;
  /** scrollHeight snapshot at first scroll-away — the divider's y-position.
   *  FullscreenLayout subscribes to ScrollBox and compares viewport bottom
   *  against this for pillVisible. Ref so writes don't re-render REPL. */
  dividerYRef: RefObject<number | null>;
  onScrollAway: (handle: ScrollBoxHandle) => void;
  onRepin: () => void;
  /** Scroll the handle so the divider line is at the top of the viewport. */
  jumpToNew: (handle: ScrollBoxHandle | null) => void;
  /** Shift dividerIndex and dividerYRef when messages are prepended
   *  (infinite scroll-back). indexDelta = number of messages prepended;
   *  heightDelta = content height growth in rows. */
  shiftDivider: (indexDelta: number, heightDelta: number) => void;
} {
  const [dividerIndex, setDividerIndex] = useState<number | null>(null);
  // Ref holds the current count for onScrollAway to snapshot. Written in
  // the render body (not useEffect) so wheel events arriving between a
  // message-append render and its effect flush don't capture a stale
  // count (off-by-one in the baseline). React Compiler bails out here —
  // acceptable for a hook instantiated once in REPL.
  const countRef = useRef(messageCount);
  countRef.current = messageCount;
  // scrollHeight snapshot — the divider's y in content coords. Ref-only:
  // read synchronously in onScrollAway (setState is batched, can't
  // read-then-write in the same callback) AND by FullscreenLayout's
  // pillVisible subscription. null = pinned to bottom.
  const dividerYRef = useRef<number | null>(null);
  const onRepin = useCallback(() => {
    // Don't clear dividerYRef here — a trackpad momentum wheel event
    // racing in the same stdin batch would see null and re-snapshot,
    // overriding the setDividerIndex(null) below. The useEffect below
    // clears the ref after React commits the null dividerIndex, so the
    // ref stays non-null until the state settles.
    setDividerIndex(null);
  }, []);
  const onScrollAway = useCallback((handle: ScrollBoxHandle) => {
    // Nothing below the viewport → nothing to jump to. Covers both:
    // • empty/short session: scrollUp calls scrollTo(0) which breaks sticky
    //   even at scrollTop=0 (wheel-up on fresh session showed the pill)
    // • click-to-select at bottom: useDragToScroll.check() calls
    //   scrollTo(current) to break sticky so streaming content doesn't shift
    //   under the selection, then onScroll(false, …) — but scrollTop is still
    //   at max (Sarah Deaton, #claude-code-feedback 2026-03-15)
    // pendingDelta: scrollBy accumulates without updating scrollTop. Without
    // it, wheeling up from max would see scrollTop==max and suppress the pill.
    const max = Math.max(0, handle.getScrollHeight() - handle.getViewportHeight());
    if (handle.getScrollTop() + handle.getPendingDelta() >= max) return;
    // Snapshot only on the FIRST scroll-away. onScrollAway fires on EVERY
    // scroll action (not just the initial break from sticky) — this guard
    // preserves the original baseline so the count doesn't reset on the
    // second PageUp. Subsequent calls are ref-only no-ops (no REPL re-render).
    if (dividerYRef.current === null) {
      dividerYRef.current = handle.getScrollHeight();
      // New scroll-away session → move the divider here (replaces old one)
      setDividerIndex(countRef.current);
    }
  }, []);
  const jumpToNew = useCallback((handle_0: ScrollBoxHandle | null) => {
    if (!handle_0) return;
    // scrollToBottom (not scrollTo(dividerY)): sets stickyScroll=true so
    // useVirtualScroll mounts the tail and render-node-to-output pins
    // scrollTop=maxScroll. scrollTo sets stickyScroll=false → the clamp
    // (still at top-range bounds before React re-renders) pins scrollTop
    // back, stopping short. The divider stays rendered (dividerIndex
    // unchanged) so users see where new messages started; the clear on
    // next submit/explicit scroll-to-bottom handles cleanup.
    handle_0.scrollToBottom();
  }, []);

  // Sync dividerYRef with dividerIndex. When onRepin fires (submit,
  // scroll-to-bottom), it sets dividerIndex=null but leaves the ref
  // non-null — a wheel event racing in the same stdin batch would
  // otherwise see null and re-snapshot. Deferring the ref clear to
  // useEffect guarantees the ref stays non-null until React has committed
  // the null dividerIndex, blocking the if-null guard in onScrollAway.
  //
  // Also handles /clear, rewind, teammate-view swap — if the count drops
  // below the divider index, the divider would point at nothing.
  useEffect(() => {
    if (dividerIndex === null) {
      dividerYRef.current = null;
    } else if (messageCount < dividerIndex) {
      dividerYRef.current = null;
      setDividerIndex(null);
    }
  }, [messageCount, dividerIndex]);
  const shiftDivider = useCallback((indexDelta: number, heightDelta: number) => {
    setDividerIndex(idx => idx === null ? null : idx + indexDelta);
    if (dividerYRef.current !== null) {
      dividerYRef.current += heightDelta;
    }
  }, []);
  return {
    dividerIndex,
    dividerYRef,
    onScrollAway,
    onRepin,
    jumpToNew,
    shiftDivider
  };
}


export function countUnseenAssistantTurns(messages:readonly RenderableMessage[],dividerIndex:number):number{
  let count=0,prevWasAssistant=false;
  for(let i=dividerIndex;i<messages.length;i++){
    const m=messages[i]!;
    if(m.type==='assistant'&&!m.blocks?.some(b=>b.kind==='text'&&b.text.trim()!==''))continue;
    const isAssistant=m.type==='assistant';
    if(isAssistant&&!prevWasAssistant)count++;
    prevWasAssistant=isAssistant;
  }
  return count;
}
export function computeUnseenDivider(messages:readonly RenderableMessage[],dividerIndex:number|null){
  if(dividerIndex===null)return undefined;
  const uuid=messages[dividerIndex]?.uuid;
  return uuid?{firstUnseenUuid:uuid,count:Math.max(1,countUnseenAssistantTurns(messages,dividerIndex))}:undefined;
}
type Props={
  scrollable:ReactNode;bottom?:ReactNode;overlay?:ReactNode;modal?:ReactNode;bottomFloat?:ReactNode;
  fullscreen:boolean;viewportHeight:number;scrollRef:RefObject<ScrollBoxHandle|null>;
  dividerYRef?:RefObject<number|null>;hidePill?:boolean;hideSticky?:boolean;newMessageCount?:number;
};
const noop=()=>{};
export function FullscreenLayout({scrollable,bottom,overlay,modal,bottomFloat,fullscreen,viewportHeight,scrollRef,dividerYRef,hidePill=false,hideSticky=false,newMessageCount=0}:Props){
  const [stickyPrompt,setStickyPrompt]=useState<StickyPrompt|null>(null);
  const chromeCtx=useMemo(()=>({setStickyPrompt}),[]);
  const subscribe=useCallback((listener:()=>void)=>scrollRef.current?.subscribe(listener)??noop,[scrollRef]);
  const pillVisible=useSyncExternalStore(subscribe,()=>{
    const s=scrollRef.current;
    return !!s&&dividerYRef?.current!=null&&s.getScrollTop()+s.getPendingDelta()+s.getViewportHeight()<dividerYRef.current;
  });
  if(!fullscreen)return <>{scrollable}{bottom}{overlay}{modal}</>;
  const headerPrompt=!hideSticky&&stickyPrompt&&stickyPrompt!=='clicked'&&overlay==null?stickyPrompt:null;
  return <Box flexDirection="column" width="100%">
    <Text dimColor wrap="truncate-end">{headerPrompt?'❯ '+headerPrompt.text:'Earlier conversation · PageUp/Down · Ctrl+End latest'}</Text>
    <ScrollBox ref={scrollRef} height={Math.max(1,viewportHeight)} stickyScroll>
      <ScrollChromeContext.Provider value={chromeCtx}>{scrollable}</ScrollChromeContext.Provider>
      {overlay}
    </ScrollBox>
    {!hidePill&&pillVisible&&overlay==null&&<Box justifyContent="center"><Text dimColor>{newMessageCount>0?newMessageCount+' new '+(newMessageCount===1?'message':'messages'):'Jump to bottom'} · Ctrl+End</Text></Box>}
    {bottomFloat}
    <Box flexDirection="column" flexShrink={0}>{bottom}{modal}</Box>
  </Box>;
}
