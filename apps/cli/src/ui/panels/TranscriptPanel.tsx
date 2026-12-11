import React, { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Box, Text, useStdout } from 'ink';
import { filterHistory, historyLines, historyMatchLine, clampHistoryPosition, moveHistory, nextHistoryMatch, type HistoryPosition } from '../conversation/historyNavigation.js';
import { useOceanInput, type OceanInputHandler } from '../../hooks/useOceanInput.js';
import { CursorText } from '../terminal/CursorText.js';
import { cliColors } from '../design/tokens.js';
import { referencePromptForHistory } from '../references/contextReferences.js';
import { visibleAssistantText } from '../../llm/messages.js';
import type { MessageView } from '../conversation/messageView.js';
import { detailedToolText, projectToolHistory, sanitizeTerminalText, toolTitle } from '../conversation/ToolCallDisplay.js';

const approvalLabels: Record<string, string> = {
  once: 'Approved once', session: 'Approved for this session',
  permissionUpdates: 'Approved with session permission updates',
  command: 'Approved for this Skill run', skill: 'Approved Skill activation',
  rejected: 'Approval declined',
};

export type TranscriptEntry = { title: string; text: string; user?: boolean; metadata?: string };

const recordedEntryCache = new WeakMap<readonly import('ai').ModelMessage[], readonly TranscriptEntry[]>();
function recordedEntries(messages: readonly import('ai').ModelMessage[]): readonly TranscriptEntry[] {
  const cached = recordedEntryCache.get(messages);
  if (cached) return cached;
  const entries: TranscriptEntry[] = [];
  const history = projectToolHistory(messages);
  messages.forEach((message, index) => {
    if (message.role === 'user') {
      entries.push({ title: 'You', text: sanitizeTerminalText(referencePromptForHistory(message.content)), user: true });
    }
    if (message.role !== 'assistant') return;
    const { modelId, completedAt, toolApproval } = message.providerOptions?.ocean ?? {};
    const metadata = [modelId, completedAt].filter(value => typeof value === 'string').join(' · ');
    const detail = metadata ? sanitizeTerminalText(metadata) : undefined;
    if (typeof message.content === 'string') {
      if (message.content.trim()) entries.push({ title: 'Ocean', text: sanitizeTerminalText(message.content), metadata: detail });
      return;
    }
    const group = history.get(index);
    let hasThinking = false;
    let text = '';
    const flushText = () => {
      if (text.trim()) entries.push({ title: 'Ocean', text: sanitizeTerminalText(text), metadata: detail });
      text = '';
    };
    for (const part of message.content) {
      if (part.type === 'text') { text += part.text; continue; }
      if (part.type === 'reasoning' && !hasThinking) {
        flushText();
        hasThinking = true;
        entries.push({ title: 'Thinking', text: 'Model reasoning completed.', metadata: detail });
      }
      if (part.type === 'tool-call') {
        flushText();
        const call = group?.calls.find(candidate => candidate.id === part.toolCallId && candidate.name === part.toolName);
        if (call) {
          const output = detailedToolText(call, group?.results.find(result => result.id === call.id));
          const approval = typeof toolApproval === 'string' && Object.hasOwn(approvalLabels, toolApproval) ? approvalLabels[toolApproval] : undefined;
          entries.push({ title: toolTitle(call.name), text: approval ? approval + '\n' + output : output, metadata: detail });
        }
      }
    }
    flushText();
  });
  recordedEntryCache.set(messages, entries);
  return entries;
}

export function transcriptEntries(view: MessageView): TranscriptEntry[] {
  const entries = [...recordedEntries(view.messages)];
  for (const call of view.toolCalls) {
    entries.push({ title: toolTitle(call.name), text: detailedToolText(call, view.toolResults.find(result => result.id === call.id), true) });
  }
  const draft = visibleAssistantText(view.pendingAssistant) || view.streamingText || view.uncommittedReply;
  if (draft.trim()) entries.push({ title: 'Ocean · Incomplete', text: sanitizeTerminalText(draft) });
  return entries;
}

export function TranscriptPanel({ entries, inputRouter, active, onClose }: {
  entries: readonly TranscriptEntry[];
  inputRouter: MutableRefObject<OceanInputHandler | null>;
  active: boolean;
  onClose: () => void;
}) {
  const { stdout } = useStdout();
  const readSize = () => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
  const [size, setSize] = useState(readSize);
  useEffect(() => {
    const resize = () => setSize(readSize());
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);

  const [cursor, setCursor] = useState({ entry: Math.max(0, entries.length - 1), line: 0 });
  const position = useRef(cursor);
  const setPosition = (entry: number, line: number) => {
    position.current = { entry, line };
    setCursor(position.current);
  };
  const width = Math.max(2, size.columns - 6);
  const page = Math.max(1, size.rows - 17);
  const matches = (query: string) => filterHistory(entries,query);
  const linesFor = (entry?: TranscriptEntry) => historyLines(entry,width);
  const lineCount = (entry: TranscriptEntry) => linesFor(entry).length;
  const select = (next: HistoryPosition) => setPosition(next.entry,next.line);
  const { value, cursorOffset } = useOceanInput({
    inputRouter, isActive: active, multiline: false, killRing: false, columns: Math.max(2, width - 8),
    onChange: query => {
      const filtered = matches(query);
      select({entry:0,line:historyMatchLine(filtered[0],query,width,page)});
    },
    onKey: (input, key, query) => {
      if (key.escape || (key.ctrl && (input === 'o' || input === 'c'))) { onClose(); return true; }
      const matchStep = key.ctrl && (input === 'n' || input === 'p');
      const navigate = key.leftArrow || key.rightArrow || input === '{' || input === '}';
      const scroll = key.upArrow || key.downArrow || key.pageUp || key.pageDown;
      if (!navigate && !scroll && !matchStep) return false;
      const filtered = matches(query);
      const current = clampHistoryPosition(position.current,filtered,lineCount,page);
      if (matchStep) {
        select(nextHistoryMatch(current,filtered,query,width,page,input === 'p' ? -1 : 1));
      } else if (navigate) {
        const step = key.leftArrow || input === '{' ? -1 : 1;
        const toPrompt = input === '{' || input === '}';
        for (let target = current.entry + step; target >= 0 && target < filtered.length; target += step) {
          if (!toPrompt || filtered[target]!.user) {
            select({entry:target,line:historyMatchLine(filtered[target],query,width,page)});
            break;
          }
        }
      } else {
        const delta = key.pageUp ? -page : key.pageDown ? page : key.upArrow ? -1 : 1;
        select(moveHistory(current,filtered,lineCount,page,delta));
      }
      return true;
    },
    onEnter: () => true,
  });
  const filtered = useMemo(() => filterHistory(entries,value), [entries,value]);
  const index = Math.max(0,Math.min(cursor.entry,filtered.length-1));
  const entry = filtered[index];
  const lines = useMemo(() => historyLines(entry,width), [entry,width]);
  const start = Math.min(cursor.line, Math.max(0, lines.length - page));

  return <Box flexDirection="column" width="100%" borderStyle="round" borderColor={cliColors.muted} paddingX={1}>
    <Text bold color={cliColors.brand}>Conversation record</Text>
    <Box><Text>Find </Text><CursorText value={value} offset={cursorOffset} columns={Math.max(2, width - 8)}
      active={active} maxLines={1} placeholder="Filter entries" /></Box>
    {entry ? <>
      <Text bold color={cliColors.accent} wrap="truncate-end">{entry.title}  ·  {index + 1}/{filtered.length}</Text>
      {entry.metadata && <Text dimColor wrap="truncate-end">{entry.metadata}</Text>}
      {lines.slice(start, start + page).map((line, row) => <Text key={row} wrap="truncate-end">{line || ' '}</Text>)}
      {lines.length > page && <Text dimColor>Lines {start + 1}–{Math.min(start + page, lines.length)} of {lines.length}</Text>}
    </> : <Text dimColor>{value ? 'No matching entries' : 'No conversation entries yet'}</Text>}
    <Text dimColor>←/→ Entry  ·  ↑/↓ Scroll  ·  {'{ }'} User prompts  ·  Esc Close</Text>
    {value.trim() && <Text dimColor>Ctrl+N/P Next/previous matching entry</Text>}
  </Box>;
}
