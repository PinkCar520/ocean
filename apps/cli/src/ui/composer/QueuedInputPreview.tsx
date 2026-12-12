import React from 'react';
import {Box,Text} from 'ink';
import {cliColors} from '../design/tokens.js';
import {sanitizeTerminalText} from '../conversation/ToolCallDisplay.js';
import type {QueuedInput} from './inputQueue.js';

/** Reference queued-command presentation: separate pending input from
 * the durable conversation. Do not render it as an executed user message. */
export function QueuedInputPreview({entries,sessionId,paused}:{
  entries:readonly QueuedInput[];sessionId:string;paused:boolean;
}){
  if(!entries.length)return null;
  const current=entries.filter(entry=>entry.sessionId===sessionId);
  const held=entries.length-current.length;
  const ordered=[...current].sort((a,b)=>({now:0,next:1,later:2}[a.priority]-{now:0,next:1,later:2}[b.priority]));
  return <Box flexDirection="column" marginTop={1}>
    {current.length>0 && <>
      <Text dimColor>{paused?'Queue paused':'Queued'} · {current.length} pending</Text>
      {ordered.map(entry=><Text key={entry.id} color={cliColors.muted}>{'  › '+sanitizeTerminalText(entry.value)}</Text>)}
      <Text dimColor>↑ Recall queued input · Ctrl+G {paused?'Resume':'Pause'}</Text>
    </>}
    {held>0 && <Text dimColor>{held} queued in other sessions (not dispatched here)</Text>}
  </Box>;
}
