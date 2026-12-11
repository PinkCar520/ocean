import { cliSymbols } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React from 'react';
import { Box, Text, useStdout, measureElement, type DOMElement } from 'ink';
import { stringWidth } from '../markdown/format.js';
import type { ModelMessage } from 'ai';
import { resolveMessageWindow, type MessageWindowAnchor } from './messageWindow.js';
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
}

export function MessageList({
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
}: MessageListProps) {
  const history = React.useMemo(() => projectToolHistory(messages), [messages]);
  const anchor = React.useRef<MessageWindowAnchor | undefined>(undefined);
  const {stdout} = useStdout();
  const [size,setSize] = React.useState(() => ({columns:stdout.columns || 80,rows:stdout.rows || 24}));
  React.useEffect(() => {
    const resize=()=>setSize({columns:stdout.columns || 80,rows:stdout.rows || 24});
    stdout.on('resize',resize);return ()=>{stdout.off('resize',resize);};
  },[stdout]);
  const measurements=React.useMemo(()=>new WeakMap<ModelMessage,number>(),[size.columns]);
  const mounted=React.useRef(new Map<ModelMessage,DOMElement>());
  const [,refreshMeasurements]=React.useState(0);
  const textHeight=(text:string)=>text.split('\n').reduce((sum,line)=>sum+Math.max(1,Math.ceil(stringWidth(line)/Math.max(2,size.columns-4))),0);
  const height=(index:number):number=>{
    const message=messages[index]!;
    const actual=measurements.get(message);
    if(actual!==undefined)return actual;
    if(message.role==='user')return 1+textHeight(referencePromptForHistory(message.content))+referenceSummaries(message.content).length;
    if(message.role!=='assistant')return 0;
    const blocks=projectAssistantContent(message,history.get(index));
    return blocks.length ? 1+blocks.reduce((sum,block)=>sum+(block.kind==='text'?textHeight(block.text):block.group.calls.length*3),0):0;
  };
  const window = resolveMessageWindow(messages, anchor.current, size.rows * 3 + 80, height, size.rows);
  React.useEffect(()=>{
    let changed=false;
    for(const [message,element] of mounted.current){
      const rows=measureElement(element).height+1;
      if(rows>1 && measurements.get(message)!==rows){measurements.set(message,rows);changed=true;}
    }
    if(changed)refreshMeasurements(value=>value+1);
  });
  React.useLayoutEffect(() => { anchor.current = window.anchor; }, [window.anchor]);
  const start = window.start;
  const grouped = React.useMemo(() => groupReadSearchHistory(messages, history, start), [messages, history, start]);
  // Use absolute transcript positions, rather than the shifting viewport
  // index. Pending, streaming and committed assistant rows share identity
  // as the observed transcript grows. Advance the anchored fallback in batches.
  const rows: Array<{ key: number; message?: ModelMessage; blocks?: AssistantContentBlock[]; historical?: boolean; streaming?: boolean }> = [];
  for (let index = start; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === 'user') rows.push({ key: index, message });
    if (message.role === 'assistant' && (expandToolResults || !grouped.hidden.has(index))) {
      const blocks = projectAssistantContent(message, expandToolResults ? history.get(index) : grouped.groups.get(index));
      if (blocks.length) rows.push({ key: index, blocks, historical: true });
    }
  }
  const liveGroup = { calls: toolCalls, results: toolResults };
  const liveBlocks = projectLiveAssistantContent(pendingAssistant, liveGroup, streamingText);
  if (liveBlocks.length) rows.push({ key: messages.length, blocks: liveBlocks, streaming: !!streamingText && !pendingAssistant });

  return (
    <Box flexDirection="column" flexGrow={1}>
      {start > 0 && <Text dimColor>PageUp for earlier conversation · Ctrl+O for details</Text>}
      {rows.map(row => row.message?.role === 'user'
        ? <Box key={row.key} ref={element=>{if(element)mounted.current.set(row.message!,element);else mounted.current.delete(row.message!);}} flexDirection="column" marginBottom={1}>
            <Box>
              <Text bold color={cliColors.success}>{cliSymbols.selection + ' '}</Text>
              <Text bold>{referencePromptForHistory(row.message.content)}</Text>
            </Box>
            {referenceSummaries(row.message.content).map((summary, index) => <Box key={index} paddingLeft={2}><Text dimColor>{'└ ' + summary}</Text></Box>)}
          </Box>
        : <Box key={row.key} ref={row.historical ? element=>{const message=messages[row.key]!;if(element)mounted.current.set(message,element);else mounted.current.delete(message);} : undefined} flexDirection="column" marginBottom={1}>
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
          </Box>)}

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
    </Box>
  );
}
