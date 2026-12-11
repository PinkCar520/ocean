import React, { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import { filterHistory, historyMatchLine, nextHistoryMatch, createHistoryLayoutCache, captureHistoryAnchor, resolveHistoryAnchor, historyViewport, scrollHistoryWindow, pageHistoryWindow, type HistoryAnchor, type HistoryPosition } from '../conversation/historyNavigation.js';
import { useOceanInput, type OceanInputHandler } from '../../hooks/useOceanInput.js';
import { CursorText } from '../terminal/CursorText.js';
import { cliColors } from '../design/tokens.js';
import { Ansi } from '../markdown/Ansi.js';
import { formatHistoryMarkdown } from '../markdown/Markdown.js';
import { useCliHighlight } from '../../utils/cli-highlight.js';
import { referencePromptForHistory } from '../references/contextReferences.js';
import type { MessageView } from '../conversation/messageView.js';
import { projectAssistantContent, projectLiveAssistantContent } from '../conversation/assistantContent.js';
import { detailedToolText, projectToolHistory, sanitizeTerminalText, toolTitle, liveShellLines } from '../conversation/ToolCallDisplay.js';

const approvalLabels: Record<string, string> = {
  once: 'Approved once', session: 'Approved for this session',
  permissionUpdates: 'Approved with session permission updates',
  command: 'Approved for this Skill run', skill: 'Approved Skill activation',
  rejected: 'Approval declined',
};

export type TranscriptEntry = { id?: string; title: string; text: string; user?: boolean; metadata?: string; format?: 'markdown' };
const toolEntryId = (turn:number,call:{id:string;name:string}) => 'tool:' + turn + ':' + JSON.stringify([call.name,call.id]);

const recordedEntryCache = new WeakMap<readonly import('ai').ModelMessage[], readonly TranscriptEntry[]>();
function recordedEntries(messages: readonly import('ai').ModelMessage[]): readonly TranscriptEntry[] {
  const cached = recordedEntryCache.get(messages);
  if (cached) return cached;
  const entries: TranscriptEntry[] = [];
  const history = projectToolHistory(messages);
  let turn = -1;
  messages.forEach((message, index) => {
    if (message.role === 'user') {
      turn = index;
      entries.push({ id: 'user:' + index, title: 'You', text: sanitizeTerminalText(referencePromptForHistory(message.content)), user: true });
    }
    if (message.role !== 'assistant') return;
    const { modelId, completedAt, toolApproval } = message.providerOptions?.ocean ?? {};
    const metadata = [modelId, completedAt].filter(value => typeof value === 'string').join(' · ');
    const detail = metadata ? sanitizeTerminalText(metadata) : undefined;
    let block = 0;
    const approval = typeof toolApproval === 'string' && Object.hasOwn(approvalLabels, toolApproval) ? approvalLabels[toolApproval] : undefined;
    for (const item of projectAssistantContent(message, history.get(index), true)) {
      if (item.kind === 'text') {
        entries.push({ id: 'message:' + index + ':' + block++, title: 'Ocean', text: sanitizeTerminalText(item.text), metadata: detail, format: 'markdown' });
      } else if (item.kind === 'thinking') {
        entries.push({ id: 'thinking:' + index, title: 'Thinking', text: 'Model reasoning completed.', metadata: detail });
      } else {
        for (const call of item.group.calls) {
          const receipt = item.group.results.find(result => result.id === call.id && result.name === call.name);
          const output = detailedToolText(call, receipt);
          entries.push({ id: toolEntryId(turn,call), title: toolTitle(call.name), text: approval ? approval + '\n' + output : output, metadata: detail });
        }
      }
    }
  });
  recordedEntryCache.set(messages, entries);
  return entries;
}

export function transcriptEntries(view: MessageView): TranscriptEntry[] {
  const entries = [...recordedEntries(view.messages)];
  let turn = view.messages.length - 1;
  while (turn >= 0 && view.messages[turn]?.role !== 'user') turn--;
  const appendCall = (call: MessageView['toolCalls'][number]) => {
    const receipt = view.toolResults.find(result => result.id === call.id && result.name === call.name);
    const progress = !receipt ? view.shellProgress?.get(call.id) : undefined;
    const text = detailedToolText(call,receipt,true);
    const tail = progress?.name === call.name ? liveShellLines(progress.progress,true).map(line=>line.text).join('\n') : '';
    entries.push({ id: toolEntryId(turn,call), title: toolTitle(call.name), text: tail ? text + '\n' + tail : text });
  };
  let block=0;
  const appendDraft = (text:string) => {
    if(text.trim())entries.push({id:'message:'+view.messages.length+':'+block++,title:'Ocean · Incomplete',text:sanitizeTerminalText(text),format:'markdown'});
  };
  const blocks = projectLiveAssistantContent(view.pendingAssistant, {calls:view.toolCalls,results:view.toolResults}, view.streamingText || view.uncommittedReply, true);
  for (const item of blocks) {
    if (item.kind === 'text') appendDraft(item.text);
    else if (item.kind === 'thinking') entries.push({id:'thinking:'+view.messages.length,title:'Thinking',text:'Model reasoning completed.'});
    else for (const call of item.group.calls) appendCall(call);
  }
  return entries;
}

export function TranscriptPanel({ entries, inputRouter, active, onClose, initialPageUp = false }: {
  entries: readonly TranscriptEntry[];
  inputRouter: MutableRefObject<OceanInputHandler | null>;
  active: boolean;
  onClose: () => void;
  initialPageUp?: boolean;
}) {
  const { stdout } = useStdout();
  const readSize = () => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
  const [size, setSize] = useState(readSize);
  useEffect(() => {
    const resize = () => setSize(readSize());
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);

  const highlight = useCliHighlight();
  const layout = useMemo(() => createHistoryLayoutCache(8000,512000,(entry,width) =>
    entry.format === 'markdown' ? formatHistoryMarkdown(entry.text,width,highlight) : entry.text), [highlight]);
  const width = Math.max(2, size.columns - 6);
  const page = Math.max(1, size.rows - 17);
  const [cursor, setCursor] = useState<HistoryAnchor>(() => {
    const latest: HistoryAnchor = {entry:Math.max(0,entries.length-1),line:0,followLatest:true};
    if (!initialPageUp || !entries.length) return latest;
    const tail = resolveHistoryAnchor(latest,entries,width,page,layout);
    return captureHistoryAnchor(pageHistoryWindow(tail,entries,width,page,-1,layout),entries,width,layout);
  });
  const position = useRef(cursor);
  const matches = (query: string) => filterHistory(entries,query);
  const select = (next: HistoryPosition, filtered:readonly TranscriptEntry[], followLatest=false) => {
    const anchor = captureHistoryAnchor(next,filtered,width,layout,followLatest);
    position.current=anchor;
    setCursor(anchor);
  };
  const { value, cursorOffset } = useOceanInput({
    inputRouter, isActive: active, multiline: false, killRing: false, columns: Math.max(2, width - 8),
    onChange: query => {
      const filtered = matches(query);
      select({entry:0,line:historyMatchLine(filtered[0],query,width,page,layout)},filtered);
    },
    onKey: (input, key, query) => {
      if (key.escape || (key.ctrl && (input === 'o' || input === 'c'))) { onClose(); return true; }
      const matchStep = key.ctrl && (input === 'n' || input === 'p');
      const jump = key.ctrl && (key.home || key.end);
      const navigate = key.leftArrow || key.rightArrow || input === '{' || input === '}';
      const scroll = key.upArrow || key.downArrow || key.pageUp || key.pageDown;
      if (!navigate && !scroll && !matchStep && !jump) return false;
      const filtered = matches(query);
      const current = resolveHistoryAnchor(position.current,filtered,width,page,layout);
      if (jump) {
        const tail=!!key.end;
        const entry=tail?Math.max(0,filtered.length-1):0;
        const line=tail && filtered[entry]?Math.max(0,layout(filtered[entry]!,width).rows.length-page):0;
        select({entry,line},filtered,tail && !query.trim());
      } else if (matchStep) {
        select(nextHistoryMatch(current,filtered,query,width,page,input === 'p' ? -1 : 1,layout),filtered);
      } else if (navigate) {
        const step = key.leftArrow || input === '{' ? -1 : 1;
        const toPrompt = input === '{' || input === '}';
        for (let target = current.entry + step; target >= 0 && target < filtered.length; target += step) {
          if (!toPrompt || filtered[target]!.user) {
            select({entry:target,line:historyMatchLine(filtered[target],query,width,page,layout)},filtered);
            break;
          }
        }
      } else {
        const delta = key.pageUp ? -page : key.pageDown ? page : key.upArrow ? -1 : 1;
        const next=key.pageUp || key.pageDown
          ? pageHistoryWindow(current,filtered,width,page,key.pageUp?-1:1,layout)
          : scrollHistoryWindow(current,filtered,width,page,delta,layout);
        const tail=filtered.length>0 && next.entry===filtered.length-1 &&
          next.line===Math.max(0,layout(filtered[next.entry]!,width).rows.length-page);
        select(next,filtered,delta>0 && tail && !query.trim());
      }
      return true;
    },
    onEnter: () => true,
  });
  const filtered = useMemo(() => filterHistory(entries,value), [entries,value]);
  const resolved = resolveHistoryAnchor(cursor,filtered,width,page,layout);
  const index = resolved.entry, start=resolved.line;
  const entry = filtered[index];
  const lines = entry ? layout(entry,width).rows : [];
  const visible=historyViewport(filtered,resolved,width,page,layout);

  return <Box flexDirection="column" width="100%" borderStyle="round" borderColor={cliColors.muted} paddingX={1}>
    <Text bold color={cliColors.brand}>Conversation record</Text>
    <Box><Text>Find </Text><CursorText value={value} offset={cursorOffset} columns={Math.max(2, width - 8)}
      active={active} maxLines={1} placeholder="Filter entries" /></Box>
    {entry ? <>
      <Text bold color={cliColors.accent} wrap="truncate-end">{entry.title}  ·  {index + 1}/{filtered.length}</Text>
      {entry.metadata && <Text dimColor wrap="truncate-end">{entry.metadata}</Text>}
      {visible.map(row => !row.heading && !row.metadata && filtered[row.entry]?.format === 'markdown'
        ? <Ansi key={row.entry + ':' + row.line}>{row.text || ' '}</Ansi>
        : <Text key={row.entry + ':' + row.line} bold={row.heading} dimColor={row.metadata} color={row.heading ? cliColors.accent : undefined} wrap="truncate-end">{row.text || ' '}</Text>)}
      {lines.length > page && <Text dimColor>Lines {start + 1}–{Math.min(start + page, lines.length)} of {lines.length}</Text>}
    </> : <Text dimColor>{value ? 'No matching entries' : 'No conversation entries yet'}</Text>}
    <Text dimColor>←/→ Entry  ·  ↑/↓ Scroll  ·  {'{ }'} User prompts  ·  Esc Close</Text>
    {value.trim() ? <Text dimColor>Ctrl+N/P Next/previous matching entry</Text> : <Text dimColor>Ctrl+Home/End First/latest</Text>}
  </Box>;
}
