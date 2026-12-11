import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import type { OceanInputHandler } from '../../hooks/useOceanInput.js';
import { useCliHighlight } from '../../utils/cli-highlight.js';
import { cliColors } from '../design/tokens.js';
import { Ansi } from '../markdown/Ansi.js';
import { formatHistoryMarkdown } from '../markdown/Markdown.js';
import { createHistoryLayoutCache, captureHistoryAnchor, resolveHistoryAnchor, historyViewport, pageHistoryWindow, scrollHistoryWindow, type HistoryEntry, type HistoryPosition, type HistoryAnchor } from './historyNavigation.js';

/** Main conversation's historical viewport. Reuse transcript layout and
 * identity anchors, without the modal, filter or separate keyboard focus. */
export function ConversationHistory({entries,inputRouter,onLatest}:{entries:readonly HistoryEntry[];inputRouter:MutableRefObject<OceanInputHandler|null>;onLatest:()=>void}){
  const {stdout}=useStdout();
  const readSize=()=>({columns:stdout.columns||80,rows:stdout.rows||24});
  const [size,setSize]=useState(readSize);
  useEffect(()=>{const resize=()=>setSize(readSize());stdout.on('resize',resize);return()=>{stdout.off('resize',resize);};},[stdout]);
  const highlight=useCliHighlight();
  const layout=useMemo(()=>createHistoryLayoutCache(8000,512000,(entry,width)=>entry.format==='markdown'?formatHistoryMarkdown(entry.text,width,highlight):entry.text),[highlight]);
  const width=Math.max(2,size.columns-4),page=Math.max(1,size.rows-14);
  const [cursor,setCursor]=useState<HistoryAnchor>(()=>{
    const latest=resolveHistoryAnchor({entry:Math.max(0,entries.length-1),line:0,followLatest:true},entries,width,page,layout);
    return captureHistoryAnchor(pageHistoryWindow(latest,entries,width,page,-1,layout),entries,width,layout);
  });
  const anchor=useRef(cursor);
  const select=(position:HistoryPosition)=>{
    const next=captureHistoryAnchor(position,entries,width,layout);
    anchor.current=next;setCursor(next);
  };
  useLayoutEffect(()=>{
    const handle:OceanInputHandler=(input,key)=>{
      const current=resolveHistoryAnchor(anchor.current,entries,width,page,layout);
      if(key.ctrl&&key.home){select({entry:0,line:0});return;}
      if(key.ctrl&&key.end){onLatest();return;}
      if(key.pageUp){select(pageHistoryWindow(current,entries,width,page,-1,layout));return;}
      if(key.pageDown){
        const next=pageHistoryWindow(current,entries,width,page,1,layout);
        const latest=resolveHistoryAnchor({entry:0,line:0,followLatest:true},entries,width,page,layout);
        if(next.entry===latest.entry&&next.line>=latest.line){onLatest();return;}
        select(next);return;
      }
      if(key.shift&&(key.upArrow||key.downArrow)){
        select(scrollHistoryWindow(current,entries,width,page,key.upArrow?-1:1,layout));
      }
    };
    inputRouter.current=handle;
    return()=>{if(inputRouter.current===handle)inputRouter.current=null;};
  });
  const position=resolveHistoryAnchor(cursor,entries,width,page,layout);
  const entry=entries[position.entry];
  const visible=historyViewport(entries,position,width,page,layout);
  return <Box flexDirection="column" width="100%">
    <Text dimColor>Earlier conversation · {entries.length?position.entry+1:0}/{entries.length} · PageUp/Down · Ctrl+End latest</Text>
    {entry&&<Text bold color={entry.user?cliColors.success:cliColors.accent} wrap="truncate-end">{entry.title}</Text>}
    {visible.map(row=><Box key={row.entry+':'+row.line} paddingLeft={2} overflow="hidden">
      {row.heading||row.metadata?<Text bold={row.heading} dimColor={row.metadata} color={row.heading?cliColors.accent:undefined} wrap="truncate-end">{row.text||' '}</Text>
      :entries[row.entry]?.format==='markdown'?<Ansi>{row.text||' '}</Ansi>:<Text wrap="truncate-end">{row.text||' '}</Text>}
    </Box>)}
  </Box>;
}
