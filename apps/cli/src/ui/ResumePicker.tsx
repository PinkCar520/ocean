import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useStdout } from 'ink';
import { useOceanInput, type OceanInputHandler } from '../hooks/useOceanInput.js';
import type { SessionStore, StoredSession } from '../utils/session-store.js';
import { resumableSessions, safeSessionText, searchResumeSessions } from '../utils/resumeSessions.js';
import { cliColors } from './design/tokens.js';
import { cliSymbols, selectionMarker } from './design/symbols.js';
import { moveFocus } from './CustomSelect.js';

type Mode = 'list' | 'preview' | 'rename';
type View = { sessions: StoredSession[]; mode: Mode; index: number; query: string; busy: boolean; error: string };
export function ResumePicker({ store, workspace, currentId, verifyTrust, onSelect, onCancel, inputRouter }: {
  store: SessionStore; workspace: string; currentId: string; verifyTrust?: () => void;
  onSelect: (id: string) => Promise<void>; onCancel: () => void;
  inputRouter?: React.MutableRefObject<OceanInputHandler | null>;
}) {
  const { stdout } = useStdout();
  const [view, setView] = useState<View>({ sessions: [], mode: 'list', index: 0, query: '', busy: true, error: '' });
  const live = useRef(view);
  const mounted = useRef(true);
  const done = useRef(false);
  const publish = (patch: Partial<View>) => {
    live.current = { ...live.current, ...patch };
    if (mounted.current) setView(live.current);
  };
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    void (async () => {
      try {
        verifyTrust?.();
        const sessions = resumableSessions(await store.list(workspace), currentId);
        verifyTrust?.();
        if (!cancelled && !done.current) publish({ sessions, busy: false });
      } catch (error) {
        if (!cancelled && !done.current) publish({ busy: false, error: safeSessionText(String(error)) });
      }
    })();
    return () => { cancelled = true; mounted.current = false; };
  }, [store, workspace, currentId, verifyTrust]);

  const selected = () => searchResumeSessions(live.current.sessions, live.current.query)[live.current.index];
  const leaveDetail = () => {
    publish({ mode: 'list', error: '' });
    setValue(live.current.query);
    setCursorOffset(live.current.query.length);
  };
  const submit = async () => {
    const session = selected();
    if (!session || live.current.busy || done.current) return;
    publish({ busy: true, error: '' });
    try {
      verifyTrust?.();
      await onSelect(session.id);
      done.current = true;
    } catch (error) {
      publish({ busy: false, error: safeSessionText(String(error)) });
    }
  };
  const rename = async (value: string) => {
    const session = selected();
    if (!session || live.current.busy || done.current) return;
    publish({ busy: true, error: '' });
    try {
      verifyTrust?.();
      const updated = await store.renameForResume(session.id, workspace, value);
      publish({ sessions: live.current.sessions.map(item => item.id === updated.id ? updated : item), busy: false, query: '', index: 0 });
      leaveDetail();
    } catch (error) {
      publish({ busy: false, error: safeSessionText(String(error)) });
    }
  };
  const { value, setValue, setCursorOffset } = useOceanInput({
    inputRouter, columns: Math.max(10, (stdout.columns || 80) - 12), multiline: false,
    onChange: next => { if (live.current.mode === 'list') publish({ query: next, index: 0, error: '' }); },
    onKey: (input, key, text) => {
      if (done.current) return true;
      const current = live.current;
      if (key.escape || (key.ctrl && input === 'c')) {
        // Selection/rename holds the modal until the durable operation settles.
        if (current.busy && current.sessions.length) return true;
        if (current.mode !== 'list') leaveDetail();
        else { done.current = true; onCancel(); }
        return true;
      }
      if (current.busy) return true;
      if (key.return) {
        if (current.mode === 'rename') void rename(text);
        else void submit();
        return true;
      }
      if (current.mode === 'preview') return true;
      if (current.mode === 'rename') return false;
      if (key.upArrow || key.downArrow || (key.ctrl && (input === 'p' || input === 'n'))) {
        const delta = key.upArrow || input === 'p' && key.ctrl ? -1 : 1;
        publish({ index: moveFocus(current.index, delta, searchResumeSessions(current.sessions, current.query).length) });
        return true;
      }
      const session = selected();
      if (key.ctrl && input === 'v' && session) {
        publish({ mode: 'preview', error: '' }); return true;
      }
      if (key.ctrl && input === 'r' && session) {
        publish({ mode: 'rename', error: '' });
        const title = safeSessionText(session.title);
        setValue(title); setCursorOffset(title.length); return true;
      }
      return false;
    },
  });
  const results = searchResumeSessions(view.sessions, view.query);
  const focus = results[view.index];
  const count = Math.max(1, Math.min(10, Math.floor(((stdout.rows || 24) - 11) / 2)));
  const start = Math.max(0, Math.min(view.index - count + 1, results.length - count));
  const rows = results.slice(start, start + count);
  return <Box flexDirection="column">
    <Text bold color={cliColors.accent}>Resume</Text>
    {view.mode === 'rename' ? <>
      <Text>Rename session: {safeSessionText(value)}<Text color={cliColors.accent}>{cliSymbols.cursor}</Text></Text>
      <Text dimColor>Enter to save · Esc to cancel</Text>
    </> : view.mode === 'preview' && focus ? <>
      <Text bold>Session preview: {safeSessionText(focus.title)}</Text>
      {focus.messages.filter(message => message.role === 'user' || message.role === 'assistant').slice(-6).map((message, i) => {
        const content = typeof message.content === 'string' ? message.content : Array.isArray(message.content)
          ? message.content.map(part => 'text' in part && typeof part.text === 'string' ? part.text : '').filter(Boolean).join(' ') : '';
        return <Text key={i} wrap="truncate-end"><Text bold>{message.role}: </Text>{safeSessionText(content).slice(0, 240)}</Text>;
      })}
      <Text dimColor>Enter to resume · Esc to go back</Text>
    </> : <>
      <Text><Text dimColor>{cliSymbols.search} </Text>{view.query ? safeSessionText(view.query) : <Text dimColor>Search conversations…</Text>}<Text color={cliColors.accent}>{cliSymbols.cursor}</Text></Text>
      <Box flexDirection="column" marginTop={1}>
        {rows.map((session, offset) => {
          const active = start + offset === view.index;
          return <Box key={session.id} flexDirection="column">
            <Text bold={active} color={active ? cliColors.accent : undefined} wrap="truncate-end">{selectionMarker(active)}{safeSessionText(session.title)}</Text>
            <Text dimColor wrap="truncate-end">  {safeSessionText(String(session.updatedAt))}{session.worktree?.branch ? ' · ' + safeSessionText(session.worktree.branch) : ''} · {session.messages.length} messages</Text>
          </Box>;
        })}
        {!view.busy && !rows.length && <Text dimColor>{view.query ? 'No matching conversations' : 'No conversations found to resume'}</Text>}
        {results.length > count && <Text dimColor>Showing {start + 1}-{start + rows.length} of {results.length}</Text>}
      </Box>
      <Text dimColor>↑/↓ to navigate · Enter to resume · Esc to cancel</Text>
      <Text dimColor>Ctrl+V preview · Ctrl+R rename</Text>
    </>}
    {view.busy && <Text dimColor>{cliSymbols.working} {view.sessions.length ? 'Updating conversation…' : 'Loading conversations…'}</Text>}
    {view.error && <Text color={cliColors.danger}>{view.error}</Text>}
  </Box>;
}
