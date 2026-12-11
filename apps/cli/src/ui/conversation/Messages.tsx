import { cliSymbols } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import type { ModelMessage } from 'ai';
import { computeSliceStart, type SliceAnchor } from './nativeMessageWindow.js';
import { createMessageIdentity } from './messageIdentity.js';
import { FullscreenLayout, useUnseenDivider, computeUnseenDivider } from './FullscreenLayout.js';
import { VirtualMessageList, type RenderableMessage } from './VirtualMessageList.js';
import type { ScrollBoxHandle } from '../terminal/ScrollBox.js';
import { referencePromptForHistory, referenceSummaries } from '../references/contextReferences.js';
import { ToolCallDisplay, projectToolHistory, groupReadSearchHistory, type DisplayToolCall, type DisplayToolResult } from './ToolCallDisplay.js';
import { Markdown, StreamingMarkdown } from '../markdown/Markdown.js';
export { RunStatus } from './RunStatus.js';
import { projectAssistantContent, projectLiveAssistantContent, type AssistantContentBlock } from './assistantContent.js';

interface MessageListProps {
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
}

export function Messages({
  messages,
  streamingText,
  pendingAssistant,
  uncommittedReply,
  isThinking,
  toolCalls,
  toolResults,
  shellProgress,
  expandToolResults = false,
  approvalCallId,
  commandOutput,
  commandType,
  error,
  historyViewport,
}: MessageListProps) {
  const history = React.useMemo(() => projectToolHistory(messages), [messages]);
  const {stdout} = useStdout();
  const [size,setSize] = React.useState(() => ({columns:stdout.columns || 80,rows:stdout.rows || 24}));
  React.useEffect(() => {
    const resize=()=>setSize({columns:stdout.columns || 80,rows:stdout.rows || 24});
    stdout.on('resize',resize);return ()=>{stdout.off('resize',resize);};
  },[stdout]);
  // Normalize/group BEFORE slicing, as in the reference Messages component.
  // Grouping over the complete transcript avoids splitting read/search groups
  // at the edge of the mounted window.
  const grouped = React.useMemo(() => groupReadSearchHistory(messages, history, 0), [messages, history]);
  type Row = { key: number; message?: ModelMessage; blocks?: AssistantContentBlock[]; historical?: boolean; streaming?: boolean };
  const historicalRows = React.useMemo(() => {
    const result:Row[]=[];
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
  const sliceAnchor=React.useRef<SliceAnchor>(null);
  const start=computeSliceStart(keys.map(uuid=>({uuid})),sliceAnchor);
  const rows=historicalRows.slice(start);
  const liveGroup = { calls: toolCalls, results: toolResults };
  const liveBlocks = projectLiveAssistantContent(pendingAssistant, liveGroup, streamingText);
  if (liveBlocks.length) rows.push({ key: messages.length, blocks: liveBlocks, streaming: !!streamingText && !pendingAssistant });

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

  const fullRows=React.useMemo<RenderableMessage[]>(()=>historicalRows.map((row,index)=>({
    ...row,uuid:keys[index]!,type:row.message?.role==='user'?'user':'assistant',
    prompt:row.message?.role==='user'?referencePromptForHistory(row.message.content):undefined,
    searchText:row.message?.role==='user'?referencePromptForHistory(row.message.content):(row.blocks??[]).map(block=>block.kind==='text'?block.text:block.group.calls.map(call=>call.name).join(' ')).join('\n'),
  })),[historicalRows,keys]);
  const scrollRows=React.useMemo<RenderableMessage[]>(()=>liveBlocks.length?[...fullRows,{
    uuid:'live:'+messages.length,key:messages.length,type:'assistant',blocks:liveBlocks,
    streaming:!!streamingText&&!pendingAssistant,searchText:streamingText,
  }]:fullRows,[fullRows,liveBlocks,messages.length,streamingText,pendingAssistant]);
  const itemKey=React.useCallback((row:RenderableMessage)=>row.uuid,[]);
  // The full-screen-compatible list is mounted only when the user browses.
  // Keep the same row renderer and live content on both paths.
  return historyViewport ? <HistoryMessageViewport height={historyViewport.height} scrollRef={historyViewport.scrollRef} columns={size.columns} messages={scrollRows} itemKey={itemKey} renderItem={row=>renderRow(row,row.uuid)} footer={footer}/>:
    <FullscreenLayout fullscreen={false} scrollable={<Box flexDirection="column" flexGrow={1}>
      {start > 0 && <Text dimColor>PageUp for earlier conversation · Ctrl+O for details</Text>}
      {rows.map((row,index)=>renderRow(row,keys[start+index]??'live:'+messages.length))}
      {footer}
    </Box>}/>;
}

function HistoryMessageViewport({height,scrollRef,columns,messages,itemKey,renderItem,footer}:{
  height:number;scrollRef:React.RefObject<ScrollBoxHandle|null>;columns:number;messages:RenderableMessage[];
  itemKey:(row:RenderableMessage)=>string;renderItem:(row:RenderableMessage)=>React.ReactNode;footer:React.ReactNode;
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
    scrollable={<><VirtualMessageList messages={messages} scrollRef={scrollRef} columns={columns} itemKey={itemKey} trackStickyPrompt renderItem={(row,index)=><>
      {divider?.firstUnseenUuid===row.uuid&&<Text dimColor>── {divider.count} new {divider.count===1?'message':'messages'} ──</Text>}
      {renderItem(row)}
    </>}/>{footer}</>}/>;
}
