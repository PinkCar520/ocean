import React, { useEffect, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import { useOceanInput, type OceanInputHandler } from '../../hooks/useOceanInput.js';
import type { SessionStore, ResumeCatalogEntry } from '../../utils/session-store.js';
import { crossProjectResumeCommand, currentGitBranch, filterResumeCatalog, isRelatedResumeWorkspace, relatedWorktrees, safeSessionText } from '../../utils/resumeSessions.js';
import { resolve } from 'node:path';
import { cliColors } from '../design/tokens.js';
import { cliSymbols, selectionMarker } from '../design/symbols.js';
import { moveFocus } from '../components/CustomSelect.js';

type Mode = 'list' | 'preview' | 'rename' | 'tag' | 'handoff';
type View = { sessions: ResumeCatalogEntry[]; mode: Mode; index: number; query: string; busy: boolean; error: string; all: boolean; branch?: string; worktree?: string; tag?: string; command?: string };
export function ResumePicker({ store, workspace, currentId, verifyTrust, onSelect, onWorktreeSelect, onCancel, inputRouter }: {
  store: SessionStore; workspace: string; currentId: string; verifyTrust?: () => void;
  onSelect: (id: string) => Promise<void>; onCancel: () => void;
  onWorktreeSelect?: (id: string, workspace: string) => Promise<void>;
  inputRouter?: React.MutableRefObject<OceanInputHandler | null>;
}) {
  const { stdout } = useStdout();
  const [view, setView] = useState<View>({ sessions: [], mode: 'list', index: 0, query: '', busy: true, error: '', all: false });
  const live = useRef(view);
  const mounted = useRef(true);
  const done = useRef(false);
  const gitInfo = useRef<{ paths: string[]; branch?: string }>({ paths: [] });
  const resultsFor = (state: View) => filterResumeCatalog(state.sessions, state.query, state.branch, state.worktree, state.tag);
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
        const paths = await relatedWorktrees(workspace);
        gitInfo.current = { paths, branch: await currentGitBranch(workspace) };
        const sessions = await store.listResumeCatalog(workspace, paths, false, currentId);
        verifyTrust?.();
        if (!cancelled && !done.current) publish({ sessions, busy: false });
      } catch (error) {
        if (!cancelled && !done.current) publish({ busy: false, error: safeSessionText(String(error)) });
      }
    })();
    return () => { cancelled = true; mounted.current = false; };
  }, [store, workspace, currentId, verifyTrust]);

  const selected = () => resultsFor(live.current)[live.current.index];
  const local = (entry: ResumeCatalogEntry) => entry.workspace === resolve(workspace);
  const reload = async () => {
    const all = !live.current.all;
    publish({ busy: true, error: '', all, branch: undefined, worktree: undefined, tag: undefined, index: 0 });
    try {
      verifyTrust?.();
      const sessions = await store.listResumeCatalog(workspace, gitInfo.current.paths, all, currentId);
      verifyTrust?.();
      if (!done.current) publish({ sessions, busy: false });
    } catch (error) { if (!done.current) publish({ all: !all, busy: false, error: safeSessionText(String(error)) }); }
  };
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
      if (!local(session)) {
        if (onWorktreeSelect && await isRelatedResumeWorkspace(workspace, session.workspace)) {
          verifyTrust?.();
          await onWorktreeSelect(session.id, session.workspace);
        } else {
          publish({ mode: 'handoff', command: crossProjectResumeCommand(session.workspace, session.id), busy: false });
          return;
        }
      } else await onSelect(session.id);
      done.current = true;
    } catch (error) {
      publish({ busy: false, error: safeSessionText(String(error)) });
    }
  };
  const rename = async (value: string) => {
    const session = selected();
    if (!session || !local(session) || live.current.busy || done.current) return;
    publish({ busy: true, error: '' });
    try {
      verifyTrust?.();
      const updated = live.current.mode === 'tag' ? await store.tagForResume(session.id, workspace, value) : await store.renameForResume(session.id, workspace, value);
      publish({ sessions: live.current.sessions.map(item => item.id === updated.id ? { ...item, title: updated.title, tag: updated.tag } : item), busy: false, query: '', tag: undefined, index: 0 });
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
        if (current.mode === 'rename' || current.mode === 'tag') void rename(text);
        else if (current.mode === 'handoff') leaveDetail();
        else void submit();
        return true;
      }
      if (current.mode === 'preview' || current.mode === 'handoff') return true;
      if (current.mode === 'rename' || current.mode === 'tag') return false;
      if (key.ctrl && input === 'a') { void reload(); return true; }
      if (key.ctrl && input === 'b') {
        if (gitInfo.current.branch) publish({ branch: current.branch ? undefined : gitInfo.current.branch, index: 0 });
        return true;
      }
      if (key.ctrl && input === 'w') {
        publish({ worktree: current.worktree ? undefined : resolve(workspace), index: 0 }); return true;
      }
      if (key.tab) {
        const tags = [undefined, ...new Set(current.sessions.map(item => item.tag).filter((tag): tag is string => !!tag))].sort((a,b) => (a ?? '').localeCompare(b ?? ''));
        publish({ tag: tags[moveFocus(tags.indexOf(current.tag), key.shift ? -1 : 1, tags.length)], index: 0 }); return true;
      }
      if (key.upArrow || key.downArrow || (key.ctrl && (input === 'p' || input === 'n'))) {
        const delta = key.upArrow || input === 'p' && key.ctrl ? -1 : 1;
        publish({ index: moveFocus(current.index, delta, resultsFor(current).length) });
        return true;
      }
      const session = selected();
      if (key.ctrl && input === 'v' && session && local(session)) {
        publish({ mode: 'preview', error: '' }); return true;
      }
      if (key.ctrl && input === 't' && session && local(session)) {
        publish({ mode: 'tag', error: '' });
        setValue(session.tag ?? ''); setCursorOffset((session.tag ?? '').length); return true;
      }
      if (key.ctrl && input === 'r' && session && local(session)) {
        publish({ mode: 'rename', error: '' });
        const title = safeSessionText(session.title);
        setValue(title); setCursorOffset(title.length); return true;
      }
      return false;
    },
  });
  const results = resultsFor(view);
  const focus = results[view.index];
  const count = Math.max(1, Math.min(10, Math.floor(((stdout.rows || 24) - 13) / 2)));
  const start = Math.max(0, Math.min(view.index - count + 1, results.length - count));
  const rows = results.slice(start, start + count);
  return <Box flexDirection="column">
    <Text bold color={cliColors.accent}>Resume</Text>
    {view.mode === 'handoff' ? <>
      <Text bold>This conversation is from a different directory.</Text>
      <Text>To resume, run:</Text>
      <Text>{view.command}</Text>
      <Text dimColor>Open a new terminal; Ocean will recheck workspace trust. Esc to go back.</Text>
    </> : view.mode === 'rename' || view.mode === 'tag' ? <>
      <Text>{view.mode === 'tag' ? 'Tag session (empty to remove):' : 'Rename session:'} {safeSessionText(value)}<Text color={cliColors.accent}>{cliSymbols.cursor}</Text></Text>
      <Text dimColor>Enter to save · Esc to cancel</Text>
    </> : view.mode === 'preview' && focus ? <>
      <Text bold>Session preview: {safeSessionText(focus.title)}</Text>
      {(focus.messages ?? []).filter(message => message.role === 'user' || message.role === 'assistant').slice(-6).map((message, i) => {
        const content = typeof message.content === 'string' ? message.content : Array.isArray(message.content)
          ? message.content.map(part => 'text' in part && typeof part.text === 'string' ? part.text : '').filter(Boolean).join(' ') : '';
        return <Text key={i} wrap="truncate-end"><Text bold>{message.role}: </Text>{safeSessionText(content).slice(0, 240)}</Text>;
      })}
      <Text dimColor>Enter to resume · Esc to go back</Text>
    </> : <>
      <Text><Text dimColor>{cliSymbols.search} </Text>{view.query ? safeSessionText(view.query) : <Text dimColor>Search conversations…</Text>}<Text color={cliColors.accent}>{cliSymbols.cursor}</Text></Text>
      <Text dimColor>{view.all ? 'All projects' : 'Current repository'}{view.branch ? ' · Branch: ' + safeSessionText(view.branch) : ''}{view.worktree ? ' · Current worktree' : ''}{view.tag ? ' · Tag: ' + safeSessionText(view.tag) : ''}</Text>
      <Box flexDirection="column" marginTop={1}>
        {rows.map((session, offset) => {
          const active = start + offset === view.index;
          return <Box key={session.id} flexDirection="column">
            <Text bold={active} color={active ? cliColors.accent : undefined} wrap="truncate-end">{selectionMarker(active)}{safeSessionText(session.title)}</Text>
            <Text dimColor wrap="truncate-end">  {safeSessionText(String(session.updatedAt))}{session.worktree?.branch || session.gitBranch ? ' · ' + safeSessionText(session.worktree?.branch ?? session.gitBranch ?? '') : ''}{session.tag ? ' · #' + safeSessionText(session.tag) : ''} · {session.messageCount} messages{!local(session) ? ' · ' + safeSessionText(session.workspace) : ''}</Text>
          </Box>;
        })}
        {!view.busy && !rows.length && <Text dimColor>{view.query ? 'No matching conversations' : 'No conversations found to resume'}</Text>}
        {results.length > count && <Text dimColor>Showing {start + 1}-{start + rows.length} of {results.length}</Text>}
      </Box>
      <Text dimColor>↑/↓ to navigate · Enter to resume · Esc to cancel</Text>
      <Text dimColor>Ctrl+V preview · Ctrl+R rename · Ctrl+T tag</Text>
      <Text dimColor>Ctrl+A all projects · Ctrl+B branch · Ctrl+W worktree · Tab tags</Text>
    </>}
    {view.busy && <Text dimColor>{cliSymbols.working} {view.sessions.length ? 'Updating conversation…' : 'Loading conversations…'}</Text>}
    {view.error && <Text color={cliColors.danger}>{view.error}</Text>}
  </Box>;
}
