import { cliSymbols, selectionMarker, terminalRule, cliHints } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React, { useState, useEffect, useRef, useLayoutEffect, useCallback } from 'react';
import { Box, Text, useInput } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import type { McpClientManager } from '../../mcp/client.js';

export type McpPanelInput = Parameters<typeof useInput>[0];

export function McpPanel({ manager, onClose, inputRouter }: {
  manager: McpClientManager; onClose: () => void;
  /** The app keeps a single raw input owner across panel transitions. */
  inputRouter?: React.MutableRefObject<McpPanelInput | null>;
}) {
  type PanelState = { servers: ReturnType<McpClientManager['getManagedServers']>; busy: boolean; index: number; detail: boolean; showTools: boolean; action: number; error: string };
  const [screen, setScreen] = useState<PanelState>(() => ({ servers: manager.getManagedServers(), busy: false, index: 0, detail: false, showTools: false, action: 0, error: '' }));
  // A single state owner for input, async connection work and rendering.
  // Ink can write the screen before a layout effect runs. Update the input
  // state synchronously, before asking React to publish the same snapshot.
  const live = useRef(screen);
  const publish = useCallback((update: Partial<PanelState>) => {
    live.current = { ...live.current, ...update };
    setScreen(live.current);
  }, []);
  const { servers, busy, index, detail, showTools, action, error } = screen;
  const { stdout } = useStdout();
  const rowsFor = (state: PanelState) => [...state.servers].sort((a,b) => a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name));
  const actionsFor = (selected: PanelState['servers'][number] | undefined) => selected ? ['View tools', ...(selected.trusted ? [selected.status === 'disabled' ? 'Enable server' : 'Disable server', ...(selected.status === 'disabled' ? [] : ['Reconnect'])] : [])] : [];
  useEffect(() => {
    const timer = setInterval(() => {
      if (live.current.busy) return;
      const servers = manager.getManagedServers();
      // Do not repaint an identical terminal frame every polling interval.
      if (JSON.stringify(servers) !== JSON.stringify(live.current.servers)) publish({ servers });
    }, 500);
    return () => clearInterval(timer);
  }, [manager, publish]);
  const rows = rowsFor(screen);
  const selected = rows[index];
  const actions = actionsFor(selected);
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);
  const handleInput = useCallback<McpPanelInput>((_input, key) => {
    const state = live.current;
    if (state.busy) return;
    const currentRows = rowsFor(state);
    const currentServer = currentRows[state.index];
    const currentActions = actionsFor(currentServer);
    if (key.escape) {
      if (state.showTools) publish({ showTools: false });
      else if (state.detail) publish({ detail: false, error: '' });
      else closeRef.current();
      return;
    }
    if (state.showTools) return;
    if (key.upArrow || key.downArrow) {
      const delta = key.upArrow ? -1 : 1;
      if (state.detail && currentActions.length) publish({ action: (state.action + delta + currentActions.length) % currentActions.length });
      else if (!state.detail && currentRows.length) publish({ index: (state.index + delta + currentRows.length) % currentRows.length });
    } else if (key.return && currentServer) {
      if (!state.detail) { publish({ detail: true, action: 0 }); return; }
      const choice = currentActions[state.action];
      if (choice === 'View tools') { publish({ showTools: true }); return; }
      if (!choice) return;
      publish({ busy: true, error: '' });
      void (async () => {
        let error = '';
        try {
          await manager.configureServer(currentServer.name, choice === 'Reconnect' ? undefined : choice === 'Enable server');
          await manager.getAllTools();
        } catch (e) { error = e instanceof Error ? e.message : String(e); }
        finally { publish({ servers: manager.getManagedServers(), action: 0, busy: false, error }); }
      })();
    }
  }, [manager, publish]);
  useLayoutEffect(() => {
    if (!inputRouter) return;
    inputRouter.current = handleInput;
    return () => { if (inputRouter.current === handleInput) inputRouter.current = null; };
  }, [inputRouter, handleInput]);
  useInput(handleInput, { isActive: !inputRouter });
  const width = Math.max(8, Math.min(36, ...rows.map(s => s.name.length + 2), (stdout.columns || 80)-25));
  const visible = Math.max(1, Math.floor(((stdout.rows || 24)-8)/2));
  const start = Math.max(0, index-visible+1);
  const window = rows.slice(start,start+visible);
  return <Box flexDirection="column">
    <Text color={cliColors.accent}>{terminalRule(stdout.columns || 80)}</Text>
    <Box flexDirection="column" paddingX={1}>
      <Text color={cliColors.accent} bold>{detail && selected ? selected.name : 'Manage MCP servers'}</Text>
      {!detail && <>
        <Text dimColor>{rows.length} servers</Text>
        {window.map((s,i) => <Box key={s.name} flexDirection="column">
          {(i===0 || window[i-1].scope!==s.scope) && <Box marginTop={1}><Text bold>{s.scope} MCPs </Text><Text dimColor wrap="truncate-end">({s.file || 'SDK'})</Text></Box>}
          <Box><Text color={cliColors.accent}>{selectionMarker(start+i===index)}</Text><Text color={s.status==='connected'?cliColors.success:s.status==='needs-auth'?cliColors.warning:s.status==='failed'?cliColors.danger:cliColors.muted}>{(s.status==='connected'?cliSymbols.success:s.status==='needs-auth'?cliSymbols.warning:s.status==='failed'?cliSymbols.danger:cliSymbols.inactive)+' '}</Text>
          <Box width={width}><Text color={start+i===index?cliColors.accent:undefined} wrap="truncate-end">{s.name}</Text></Box>
          <Text dimColor wrap="truncate-end">{s.status==='connected'?s.tools.length+' tools':s.status==='needs-auth'?'needs authentication':!s.trusted?'untrusted':s.status}</Text></Box>
        </Box>)}
        {!rows.length && <Text dimColor>No MCP servers configured</Text>}
      </>}
      {detail && selected && <>
        <Text dimColor>Status: {selected.status}</Text><Text dimColor>Scope: {selected.scope}</Text><Text dimColor>Transport: {selected.transport}</Text>
        {!selected.trusted && <Text color={cliColors.warning}>Untrusted workspace configuration. Enable from a trusted personal configuration.</Text>}
        {selected.status==='needs-auth' && <Text color={cliColors.warning}>Authentication required. Interactive OAuth is not yet supported.</Text>}
        {showTools ? selected.tools.length ? selected.tools.slice(0,Math.max(1,(stdout.rows||24)-9)).map(name=><Text key={name} wrap="truncate-end">{name}</Text>) : <Text dimColor>No available tools</Text> : actions.map((name,i)=><Text key={name} color={i===action?cliColors.accent:undefined}>{selectionMarker(i===action)}{name}</Text>)}
      </>}
      {busy && <Text dimColor>Updating connection…</Text>}
      {error && <Text color={cliColors.danger}>{error}</Text>}
      <Box marginTop={1}><Text dimColor italic>{showTools?'Esc to go back':cliHints.select}</Text></Box>
    </Box>
  </Box>;
}
