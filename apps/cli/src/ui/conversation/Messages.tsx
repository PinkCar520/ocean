// Whole-file Messages migration from restored-src/src/components/Messages.tsx
// (original TypeScript recovered from the embedded source map).
// Ocean host boundary: AI SDK messages and observed tool receipts are projected
// before grouping. Do not import vendor-only runtime, reasoning payloads,
// provider proposal rows, private Ink screen APIs, or Bun feature flags.
// The Ocean StatusBar and RunStatus remain owned by App.
import { cliSymbols } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React from 'react';
import { Box, Text } from 'ink';
import { useTerminalWindowSize } from '../terminal/useTerminalStdout.js';
import type { ModelMessage } from 'ai';
import { createMessageIdentity } from './messageIdentity.js';
import { FullscreenLayout, useUnseenDivider, computeUnseenDivider } from './FullscreenLayout.js';
import { VirtualMessageList, type RenderableMessage, type JumpHandle } from './VirtualMessageList.js';
import type { ScrollBoxHandle } from '../terminal/ScrollBox.js';
import { referencePromptForHistory, referenceSummaries } from '../references/contextReferences.js';
import { ToolCallDisplay, projectToolHistory, groupReadSearchHistory, type DisplayToolCall, type DisplayToolResult } from './ToolCallDisplay.js';
import { Markdown, StreamingMarkdown } from '../markdown/Markdown.js';
export { RunStatus } from './RunStatus.js';
import { projectAssistantContent, projectLiveAssistantContent } from './assistantContent.js';


/**
 * In brief-only mode, filter messages to show ONLY Brief tool_use blocks,
 * their tool_results, and real user input. All assistant text is dropped —
 * if the model forgets to call Brief, the user sees nothing for that turn.
 * That's on the model to get right; the filter does not second-guess it.
 */
export function filterForBriefTool<
  T extends {
    type: string
    subtype?: string
    isMeta?: boolean
    isApiErrorMessage?: boolean
    message?: {
      content: Array<{
        type: string
        name?: string
        tool_use_id?: string
      }>
    }
    attachment?: {
      type: string
      isMeta?: boolean
      origin?: unknown
      commandMode?: string
    }
  },
>(messages: T[], briefToolNames: string[]): T[] {
  const nameSet = new Set(briefToolNames)
  // tool_use always precedes its tool_result in the array, so we can collect
  // IDs and match against them in a single pass.
  const briefToolUseIDs = new Set<string>()
  return messages.filter(msg => {
    // System messages (attach confirmation, remote errors, compact boundaries)
    // must stay visible — dropping them leaves the viewer with no feedback.
    // Exception: api_metrics is per-turn debug noise (TTFT, config writes,
    // hook timing) that defeats the point of brief mode. Still visible in
    // transcript mode (ctrl+o) which bypasses this filter.
    if (msg.type === 'system') return msg.subtype !== 'api_metrics'
    const block = msg.message?.content[0]
    if (msg.type === 'assistant') {
      // API error messages (auth failures, rate limits, etc.) must stay visible
      if (msg.isApiErrorMessage) return true
      // Keep Brief tool_use blocks (renders with standard tool call chrome,
      // and must be in the list so buildMessageLookups can resolve tool results)
      if (block?.type === 'tool_use' && block.name && nameSet.has(block.name)) {
        if ('id' in block) {
          briefToolUseIDs.add((block as { id: string }).id)
        }
        return true
      }
      return false
    }
    if (msg.type === 'user') {
      if (block?.type === 'tool_result') {
        return (
          block.tool_use_id !== undefined &&
          briefToolUseIDs.has(block.tool_use_id)
        )
      }
      // Real user input only — drop meta/tick messages.
      return !msg.isMeta
    }
    if (msg.type === 'attachment') {
      // Human input drained mid-turn arrives as a queued_command attachment
      // (query.ts mid-chain drain → getQueuedCommandAttachments). Keep it —
      // it's what the user typed. commandMode === 'prompt' positively
      // identifies human-typed input; task-notification callers set
      // mode: 'task-notification' but not origin/isMeta, so the positive
      // commandMode check is required to exclude them.
      const att = msg.attachment
      return (
        att?.type === 'queued_command' &&
        att.commandMode === 'prompt' &&
        !att.isMeta &&
        att.origin === undefined
      )
    }
    return false
  })
}

/**
 * Full-transcript companion to filterForBriefTool. When the Brief tool is
 * in use, the model's text output is redundant with the SendUserMessage
 * content it wrote right after — drop the text so only the SendUserMessage
 * block shows. Tool calls and their results stay visible.
 *
 * Per-turn: only drops text in turns that actually called Brief. If the
 * model forgets, text still shows — otherwise the user would see nothing.
 */
export function dropTextInBriefTurns<
  T extends {
    type: string
    isMeta?: boolean
    message?: { content: Array<{ type: string; name?: string }> }
  },
>(messages: T[], briefToolNames: string[]): T[] {
  const nameSet = new Set(briefToolNames)
  // First pass: find which turns (bounded by non-meta user messages) contain
  // a Brief tool_use. Tag each assistant text block with its turn index.
  const turnsWithBrief = new Set<number>()
  const textIndexToTurn: number[] = []
  let turn = 0
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!
    const block = msg.message?.content[0]
    if (msg.type === 'user' && block?.type !== 'tool_result' && !msg.isMeta) {
      turn++
      continue
    }
    if (msg.type === 'assistant') {
      if (block?.type === 'text') {
        textIndexToTurn[i] = turn
      } else if (
        block?.type === 'tool_use' &&
        block.name &&
        nameSet.has(block.name)
      ) {
        turnsWithBrief.add(turn)
      }
    }
  }
  if (turnsWithBrief.size === 0) return messages
  // Second pass: drop text blocks whose turn called Brief.
  return messages.filter((_, i) => {
    const t = textIndexToTurn[i]
    return t === undefined || !turnsWithBrief.has(t)
  })
}


export interface MessagesProps {
  messages: ModelMessage[];
  streamingText: string;
  pendingAssistant?: ModelMessage;
  uncommittedReply?: string;
  isThinking: boolean;
  toolCalls: DisplayToolCall[];
  toolResults: DisplayToolResult[];
  shellProgress?: import('./messageView.js').MessageView['shellProgress'];
  expandToolResults?: boolean;
  approvalCallId?: string;
  commandOutput: string | null;
  commandType: 'help' | 'model' | 'skills' | 'tools' | 'mcp' | 'tasks' | 'error' | null;
  error: string | null;
  historyViewport?: { height:number; scrollRef:React.RefObject<ScrollBoxHandle|null> };
  /** Headless rendering may bypass the native scrollback cap. */
  disableRenderCap?: boolean;
  /** Chunked rendering is applied after complete transcript grouping. */
  renderRange?: readonly [start:number,end:number];
  jumpRef?: React.RefObject<JumpHandle|null>;
  onSearchMatchesChange?: (count:number,current:number)=>void;
}


// Safety cap for the non-virtualized render path (fullscreen off or
// explicitly disabled). Ink mounts a full fiber tree per message (~250 KB
// RSS each); yoga layout height grows unbounded; the screen buffer is sized
// to fit every line. At ~2000 messages this is ~3000-line screens, ~500 MB
// of fibers, and per-frame write costs that push the process into a GC
// death spiral (observed: 59 GB RSS, 14k mmap/munmap/sec). Content dropped
// from this slice has already been printed to terminal scrollback — users
// can still scroll up natively. VirtualMessageList (the default ant path)
// bypasses this cap entirely. Headless one-shot renders (e.g. /export)
// pass disableRenderCap to opt out — they have no scrollback and the
// memory concern doesn't apply to renderToString.
//
// The slice boundary is tracked as a UUID anchor, not a count-derived
// index. Count-based slicing (slice(-200)) drops one message from the
// front on every append, shifting scrollback content and forcing a full
// terminal reset per turn (CC-941). Quantizing to 50-message steps
// (CC-1154) helped but still shifted on compaction and collapse regrouping
// since those change collapsed.length without adding messages. The UUID
// anchor only advances when rendered count genuinely exceeds CAP+STEP —
// immune to length churn from grouping/compaction (CC-1174).
//
// The anchor stores BOTH uuid and index. Some uuids are unstable between
// renders: collapseHookSummaries derives the merged uuid from the first
// summary in a group, but reorderMessagesInUI reshuffles hook adjacency
// as tool results stream in, changing which summary is first. When the
// uuid vanishes, falling back to the stored index (clamped) keeps the
// slice roughly where it was instead of resetting to 0 — which would
// jump from ~200 rendered messages to the full history, orphaning
// in-progress badge snapshots in scrollback.
const MAX_MESSAGES_WITHOUT_VIRTUALIZATION = 200
const MESSAGE_CAP_STEP = 50

export type SliceAnchor = { uuid: string; idx: number } | null

/** Exported for testing. Mutates anchorRef when the window needs to advance. */
export function computeSliceStart(
  collapsed: ReadonlyArray<{ uuid: string }>,
  anchorRef: { current: SliceAnchor },
  cap = MAX_MESSAGES_WITHOUT_VIRTUALIZATION,
  step = MESSAGE_CAP_STEP,
): number {
  const anchor = anchorRef.current
  const anchorIdx = anchor
    ? collapsed.findIndex(m => m.uuid === anchor.uuid)
    : -1
  // Anchor found → use it. Anchor lost → fall back to stored index
  // (clamped) so collapse-regrouping uuid churn doesn't reset to 0.
  let start =
    anchorIdx >= 0
      ? anchorIdx
      : anchor
        ? Math.min(anchor.idx, Math.max(0, collapsed.length - cap))
        : 0
  if (collapsed.length - start > cap + step) {
    start = collapsed.length - cap
  }
  // Refresh anchor from whatever lives at the current start — heals a
  // stale uuid after fallback and captures a new one after advancement.
  const msgAtStart = collapsed[start]
  if (
    msgAtStart &&
    (anchor?.uuid !== msgAtStart.uuid || anchor.idx !== start)
  ) {
    anchorRef.current = { uuid: msgAtStart.uuid, idx: start }
  } else if (!msgAtStart && anchor) {
    anchorRef.current = null
  }
  return start
}


type Row = RenderableMessage;

/** Projection for the existing Ocean message protocol. The reference
 * normalizes and groups the complete transcript before windowing. */
const MessagesImpl = ({
  messages, streamingText, pendingAssistant, uncommittedReply, isThinking,
  toolCalls, toolResults, shellProgress, expandToolResults = false,
  approvalCallId, commandOutput, commandType, error, historyViewport,
  disableRenderCap = false, renderRange, jumpRef, onSearchMatchesChange,
}: MessagesProps): React.ReactNode => {
  const {columns} = useTerminalWindowSize();
  const history = React.useMemo(() => projectToolHistory(messages), [messages]);
  // Normalize/group BEFORE slicing, as in the reference Messages component.
  // Grouping over the complete transcript avoids splitting read/search groups
  // at the edge of the mounted window.
  const grouped = React.useMemo(() => groupReadSearchHistory(messages, history, 0), [messages, history]);
  type ProjectedRow = Omit<Row,'uuid'|'type'|'searchText'>;
  const historicalRows = React.useMemo(() => {
    const result:ProjectedRow[]=[];
    for (let index=0;index<messages.length;index++) {
      const message=messages[index]!;
      if(message.role==='user')result.push({key:index,message});
      if(message.role==='assistant'&&(expandToolResults||!grouped.hidden.has(index))){
        const blocks=projectAssistantContent(message,expandToolResults?history.get(index):grouped.groups.get(index));
        if(blocks.length)result.push({key:index,blocks,historical:true});
      }
    }
    return result;
  },[messages,history,grouped,expandToolResults]);
  // Object identity changes on compaction/reload. Preserve keys for actual
  // immutable message objects, rather than reusing measured heights for
  // unrelated rows at the same array index.
  const [identify] = React.useState(() => createMessageIdentity<ModelMessage>());
  const keys = React.useMemo(() => identify(historicalRows.map(row => messages[row.key]!)), [identify, historicalRows, messages]);

  const liveBlocks = React.useMemo(() => projectLiveAssistantContent(
    pendingAssistant, {calls:toolCalls,results:toolResults}, streamingText
  ), [pendingAssistant,toolCalls,toolResults,streamingText]);
  const fullRows=React.useMemo<RenderableMessage[]>(()=>historicalRows.map((row,index)=>({
    ...row,uuid:keys[index]!,type:row.message?.role==='user'?'user':'assistant',
    prompt:row.message?.role==='user'?referencePromptForHistory(row.message.content):undefined,
    searchText:row.message?.role==='user'?referencePromptForHistory(row.message.content):(row.blocks??[]).map(block=>block.kind==='text'?block.text:block.group.calls.map(call=>call.name).join(' ')).join('\n'),
  })),[historicalRows,keys]);
  const scrollRows=React.useMemo<RenderableMessage[]>(()=>liveBlocks.length?[...fullRows,{
    uuid:'live:'+messages.length,key:messages.length,type:'assistant',blocks:liveBlocks,
    streaming:!!streamingText&&!pendingAssistant,searchText:streamingText,
  }]:fullRows,[fullRows,liveBlocks,messages.length,streamingText,pendingAssistant]);

  const virtualScrollRuntimeGate = historyViewport != null;
  const sliceAnchorRef = React.useRef<SliceAnchor>(null);
  // Cheap slice: virtual scroll sees every projected row. Native scrollback
  // uses the reference UUID-anchored cap. Headless range is post-grouping.
  const {renderableMessages,sliceStart} = React.useMemo(() => {
    const capApplies = !virtualScrollRuntimeGate && !disableRenderCap;
    const start = capApplies ? computeSliceStart(fullRows,sliceAnchorRef) : 0;
    return {
      renderableMessages: renderRange
        ? scrollRows.slice(renderRange[0],renderRange[1])
        : start > 0 ? scrollRows.slice(start) : scrollRows,
      sliceStart:start,
    };
  },[fullRows,scrollRows,renderRange,virtualScrollRuntimeGate,disableRenderCap]);
  const messageKey = React.useCallback((msg:RenderableMessage)=>msg.uuid,[]);
  const renderRow=(row:Row, identity:string)=>row.message?.role === 'user'
        ? <Box key={identity} flexDirection="column" marginBottom={1}>
            <Box>
              <Text bold color={cliColors.success}>{cliSymbols.selection + ' '}</Text>
              <Text bold>{referencePromptForHistory(row.message.content)}</Text>
            </Box>
            {referenceSummaries(row.message.content).map((summary, index) => <Box key={index} paddingLeft={2}><Text dimColor>{'└ ' + summary}</Text></Box>)}
          </Box>
        : <Box key={identity} flexDirection="column" marginBottom={1}>
            {row.blocks?.map((block, index) => block.kind === 'text'
              ? <Box key={'text:' + index}>
                  <Text bold color={cliColors.accent}>{cliSymbols.assistant + ' '}</Text>
                  <Box flexDirection="column" flexShrink={1}>
                    {row.streaming && index === row.blocks!.length - 1
                      ? <StreamingMarkdown>{block.text}</StreamingMarkdown>
                      : <Markdown>{block.text}</Markdown>}
                  </Box>
                </Box>
              : <ToolCallDisplay key={'tools:' + index} toolCalls={block.group.calls} toolResults={block.group.results}
                  historical={row.historical} expanded={expandToolResults} approvalCallId={row.historical ? undefined : approvalCallId} shellProgress={row.historical ? undefined : shellProgress} />)}
          </Box>;

  const footer=(<>


      {!isThinking && !approvalCallId && (history.size > 0 || toolResults.length > 0) &&
        <Text dimColor>Ctrl+O for conversation details</Text>}

      {/* Command output */}
      {commandOutput && (
        <Box flexDirection="column" marginBottom={1}>
          <Box>
            <Text bold
              color={
                commandType === 'error'
                  ? cliColors.warning
                  : commandType === 'help'
                    ? cliColors.foreground
                    : cliColors.success
              }
            >
              {commandOutput}
            </Text>
          </Box>
        </Box>
      )}

      {uncommittedReply && <Box flexDirection="column" marginBottom={1}>
        <Text color={cliColors.warning}>Generated reply — not committed to the session</Text>
        <Markdown>{uncommittedReply}</Markdown>
      </Box>}

      {/* Error */}
      {error && (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold color={cliColors.danger}>{`${cliSymbols.danger} ${error}`}</Text>
        </Box>
      )}
    </>);


  // Search indexing follows the reference per-row lowered cache. Only
  // user-visible projected text and observed tool names enter the index.
  const searchTextCache = React.useRef(new WeakMap<RenderableMessage,string>());
  const extractSearchText = React.useCallback((msg:RenderableMessage) => {
    const cached=searchTextCache.current.get(msg);
    if(cached!==undefined)return cached;
    const lowered=msg.searchText.toLowerCase();
    searchTextCache.current.set(msg,lowered);
    return lowered;
  },[]);
  const renderMessageRow = (msg:RenderableMessage) => renderRow(msg,messageKey(msg));
  return virtualScrollRuntimeGate && historyViewport
    ? <HistoryMessageViewport height={historyViewport.height} scrollRef={historyViewport.scrollRef}
        columns={columns} messages={renderableMessages} itemKey={messageKey}
        renderItem={renderMessageRow} footer={footer} jumpRef={jumpRef}
        extractSearchText={extractSearchText} onSearchMatchesChange={onSearchMatchesChange}/>
    : <FullscreenLayout fullscreen={false} scrollable={<Box flexDirection="column" flexGrow={1}>
        {sliceStart > 0 && !renderRange && <Text dimColor>PageUp for earlier conversation · Ctrl+O for details</Text>}
        {renderableMessages.map(renderMessageRow)}
        {footer}
      </Box>}/>;
};

// Use complete prop comparison. In Ocean, the history viewport changes
// while mounted and callback/approval transitions must not be skipped.
export const Messages = React.memo(MessagesImpl);

function HistoryMessageViewport({height,scrollRef,columns,messages,itemKey,renderItem,footer,jumpRef,extractSearchText,onSearchMatchesChange}:{
  height:number;scrollRef:React.RefObject<ScrollBoxHandle|null>;columns:number;messages:RenderableMessage[];
  itemKey:(row:RenderableMessage)=>string;renderItem:(row:RenderableMessage)=>React.ReactNode;footer:React.ReactNode;
  jumpRef?:React.RefObject<JumpHandle|null>;extractSearchText:(row:RenderableMessage)=>string;
  onSearchMatchesChange?:(count:number,current:number)=>void;
}){
  const unseen=useUnseenDivider(messages.length);
  const initial=React.useRef(true);
  React.useEffect(()=>{
    const scroll=scrollRef.current;
    if(!scroll)return;
    const track=()=>{
      if(initial.current&&scroll.getScrollHeight()>0&&scroll.isSticky()){
        // Wait until the sticky initial viewport has real layout.
        initial.current=false;
        queueMicrotask(()=>{if(scrollRef.current===scroll)scroll.scrollBy(-Math.max(1,scroll.getViewportHeight()));});
        return;
      }
      if(scroll.isSticky())unseen.onRepin();else unseen.onScrollAway(scroll);
    };
    const unsubscribe=scroll.subscribe(track);track();
    return unsubscribe;
  },[scrollRef,unseen.onRepin,unseen.onScrollAway]);
  const divider=computeUnseenDivider(messages,unseen.dividerIndex);
  return <FullscreenLayout fullscreen viewportHeight={height} scrollRef={scrollRef} dividerYRef={unseen.dividerYRef} newMessageCount={divider?.count??0}
    scrollable={<><VirtualMessageList messages={messages} scrollRef={scrollRef} columns={columns} itemKey={itemKey} trackStickyPrompt jumpRef={jumpRef} extractSearchText={extractSearchText} onSearchMatchesChange={onSearchMatchesChange} renderItem={(row)=><>
      {divider?.firstUnseenUuid===row.uuid&&<Text dimColor>── {divider.count} new {divider.count===1?'message':'messages'} ──</Text>}
      {renderItem(row)}
    </>}/>{footer}</>}/>;
}
