import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import type { PermissionAction, PermissionSettingsDestination } from '@ocean/core/permission-policy';
import type { PermissionPolicy, PanelRule, PanelDirectory } from '../../utils/permission-policy.js';
import type { OceanInputHandler } from '../../hooks/useOceanInput.js';
import { cliColors } from '../design/tokens.js';
import { selectionMarker } from '../design/symbols.js';
import { resolveWorkingDirectory } from '../../utils/permissions/sessionContext.js';
import { homedir } from 'node:os';
import type { RecentDenial } from '../../utils/permissions/recentDenials.js';
import { describeRule, shadowingRule } from '../../utils/permissions/permissionRuleDetails.js';

const tabs = ['Allow', 'Ask', 'Deny', 'Workspace', 'Recently denied'] as const;
const tabOrder = [4, 0, 1, 2, 3];
const behavior = ['allow', 'ask', 'deny'] as const;
const descriptions = [
  'Ocean will not ask before using allowed tools.',
  'Ocean will ask for confirmation before using these tools.',
  'Ocean will reject requests to use denied tools.',
];
const destinations: { value: PermissionSettingsDestination; label: string; description: string }[] = [
  { value: 'localSettings', label: 'Project settings (local)', description: '.ocean/settings.local.json' },
  { value: 'projectSettings', label: 'Project settings', description: '.ocean/settings.json' },
  { value: 'userSettings', label: 'User settings', description: '~/.ocean/settings.json' },
];

type Stage = 'list' | 'input' | 'destination' | 'detail' | 'directory' | 'directoryConfirm' | 'denialDetail' | 'retryConfirm';
type State = { tab: number; index: number; query: string; stage: Stage; input: string; rule?: PanelRule; directory?: PanelDirectory; denial?: RecentDenial; version?: string; error?: string };

export function PermissionRuleList({ policy, workspace, sessionId, onClose, onChange, inputRouter, denials = [], onRetry }: {
  policy: PermissionPolicy; workspace: string; sessionId: string; onClose: () => void; onChange?: () => void;
  inputRouter?: React.MutableRefObject<OceanInputHandler | null>;
  denials?: readonly RecentDenial[]; onRetry?: (entries: readonly RecentDenial[]) => void;
}) {
  const [state, setState] = useState<State>({ tab: denials.length ? 4 : 0, index: 0, query: '', stage: 'list', input: '' });
  const live = useRef(state);
  const busy = useRef(false);
  const done = useRef(false);
  const [working, setWorking] = useState(false);
  const displayedVersion = useRef('');
  const publish = (next: State) => { live.current = next; setState(next); };
  const back = (s: State, error?: string) => publish({ ...s, stage: 'list', input: '', index: 0, query: '', rule: undefined, directory: undefined, denial: undefined, error });
  function rows(s: State, snapshot: ReturnType<PermissionPolicy['getPermissionPanelSnapshot']>): { label: string; source: string; rule?: PanelRule; directory?: PanelDirectory; denial?: RecentDenial }[] {
    if (s.tab === 4) return denials.map(denial => ({ label: '✗ ' + denial.display, source: denial.reason, denial }));
    if (s.tab === 3) return [
      ...(snapshot.editable ? [{ label: 'Add directory…', source: '', directory: undefined as PanelDirectory | undefined, rule: undefined as PanelRule | undefined }] : []),
      ...snapshot.directories.map(d => ({ label: d.path, source: d.source, directory: d, rule: undefined })),
    ];
    return [
      ...(snapshot.editable && !s.query ? [{ label: 'Add a new rule…', source: '', rule: undefined as PanelRule | undefined, directory: undefined as PanelDirectory | undefined }] : []),
      ...snapshot.rules.filter(r => r.action === behavior[s.tab] && r.pattern.toLowerCase().includes(s.query.toLowerCase()))
        .sort((a, b) => a.pattern.localeCompare(b.pattern)).map(rule => ({ label: rule.pattern, source: rule.source, rule, directory: undefined })),
    ];
  }
  function mutate(s: State, task: () => void | Promise<void>) {
    if (busy.current) return;
    busy.current = true; setWorking(true);
    void Promise.resolve().then(task).then(() => { back(s); try { onChange?.(); } catch (error) { back(s, String(error)); } }).catch(error => {
      publish({ ...s, error: error instanceof Error ? error.message : String(error) });
    }).finally(() => { busy.current = false; setWorking(false); });
  }
  const handle: OceanInputHandler = (input, key) => {
    if (busy.current || done.current) return;
    const s = live.current;
    const snap = policy.getPermissionPanelSnapshot();
    const cancel = key.escape || (key.ctrl && input === 'c');
    if (cancel) {
      if (s.stage !== 'list' || s.query) back(s);
      else { done.current = true; onClose(); }
      return;
    }
    if (s.stage === 'denialDetail') {
      if (input === 'r' && s.denial?.retryCommand && onRetry) publish({ ...s, stage: 'retryConfirm', index: 0 });
      else if (key.return) back(s);
      return;
    }
    if (s.stage === 'retryConfirm') {
      if (key.upArrow || key.downArrow) publish({ ...s, index: 1 - s.index });
      else if (key.return) {
        if (s.index === 1 && s.denial?.retryCommand && onRetry) { done.current = true; onRetry([s.denial]); }
        else back(s);
      }
      return;
    }
    if (s.stage === 'list' && displayedVersion.current !== snap.version) { back(s, 'Permissions changed; review the refreshed list.'); return; }
    if (s.stage === 'input' || s.stage === 'directory') {
      if (key.return) {
        const value = s.input.trim();
        if (!value) return;
        if (s.stage === 'input') {
          if (!/^[A-Za-z0-9_.:*?-]+(?:\([^\u0000-\u001f\u007f]+\))?$/.test(value) || value.length > 512) {
            publish({ ...s, error: 'Enter a tool name or Tool(specifier).' }); return;
          }
          publish({ ...s, stage: 'destination', index: 0, input: value, version: snap.version, error: undefined });
        } else {
          try {
            const directory = resolveWorkingDirectory(value, workspace, homedir());
            if (snap.directories.some(d => d.path === directory) || directory === resolveWorkingDirectory(workspace, workspace, homedir())) throw new Error('Directory is already in the workspace.');
            publish({ ...s, stage: 'directoryConfirm', index: 2, input: directory, error: undefined });
          } catch (err) { publish({ ...s, error: err instanceof Error ? err.message : String(err) }); }
        }
      } else if (key.backspace || key.delete) publish({ ...s, input: [...s.input].slice(0, -1).join(''), error: undefined });
      else if (!key.ctrl && !key.meta && !key.tab && input && !/[\u0000-\u001f\u007f]/.test(input)) publish({ ...s, input: (s.input + input).slice(0, 4096), error: undefined });
      return;
    }
    if (s.stage === 'directoryConfirm') {
      if (key.upArrow || key.downArrow) publish({ ...s, index: (s.index + (key.upArrow ? -1 : 1) + 3) % 3 });
      else if (key.return) {
        if (s.index === 2) back(s);
        else if (s.index === 0) mutate(s, () => policy.applySessionUpdates([{ type: 'addDirectories', destination: 'session', directories: [s.input] }], { sessionId, policyVersion: s.version ?? snap.version }));
        else mutate(s, () => policy.editPanelDirectory('addDirectories', s.input, 'localSettings', s.version ?? snap.version));
      }
      return;
    }
    if (s.stage === 'destination' || s.stage === 'detail') {
      const count = s.stage === 'destination' ? destinations.length : 2;
      if (key.upArrow || key.downArrow) publish({ ...s, index: (s.index + (key.upArrow ? -1 : 1) + count) % count });
      else if (key.return) {
        if (s.stage === 'destination') {
          mutate(s, () => policy.editPanelRule('addRules', behavior[s.tab] as PermissionAction, s.input, destinations[s.index].value, s.version ?? snap.version));
        } else if (s.index === 0) back(s);
        else if (s.rule?.destination) {
          mutate(s, () => policy.editPanelRule('removeRules', s.rule!.action, s.rule!.pattern, s.rule!.destination!, s.version ?? snap.version));
        } else if (s.directory?.destination) {
          mutate(s, () => policy.editPanelDirectory('removeDirectories', s.directory!.path, s.directory!.destination!, s.version ?? snap.version, s.directory!.configuredValue));
        } else if (s.directory?.source === 'session' && snap.editable) {
          mutate(s, () => policy.applySessionUpdates([{ type: 'removeDirectories', destination: 'session', directories: [s.directory!.path] }], { sessionId, policyVersion: s.version ?? snap.version }));
        } else back(s);
      }
      return;
    }
    if (key.leftArrow || key.rightArrow || key.tab) {
      const delta = key.leftArrow || key.shift ? -1 : 1;
      publish({ ...s, tab: tabOrder[(tabOrder.indexOf(s.tab) + delta + tabs.length) % tabs.length], query: '', index: 0, error: undefined });
      return;
    }
    const options = rows(s, snap);
    if (key.upArrow || key.downArrow) {
      publish({ ...s, index: options.length ? (s.index + (key.upArrow ? -1 : 1) + options.length) % options.length : 0 }); return;
    }
    if (s.tab === 4 && input === 'r' && options[s.index]?.denial?.retryCommand && onRetry) {
      publish({ ...s, stage: 'retryConfirm', index: 0, denial: options[s.index].denial }); return;
    }
    if (key.return) {
      const option = options[s.index];
      if (!option) return;
      if (option.denial) publish({ ...s, stage: 'denialDetail', denial: option.denial, error: undefined });
      else if (option.rule || option.directory) publish({ ...s, stage: 'detail', index: 0, rule: option.rule, directory: option.directory, version: snap.version, error: undefined });
      else if (snap.editable) publish({ ...s, stage: s.tab === 3 ? 'directory' : 'input', input: '', version: snap.version, error: undefined });
      return;
    }
    if (s.tab < 3) {
      if (key.backspace || key.delete) publish({ ...s, index: 0, query: [...s.query].slice(0, -1).join('') });
      else if (!key.ctrl && !key.meta && input && !/[\u0000-\u001f\u007f]/.test(input)) publish({ ...s, index: 0, query: s.query + input });
    }
  };
  const latest = useRef(handle);
  useLayoutEffect(() => { latest.current = handle; });
  const stable = useCallback<OceanInputHandler>((input, key) => latest.current(input, key), []);
  useLayoutEffect(() => {
    if (!inputRouter) return;
    inputRouter.current = stable;
    return () => { if (inputRouter.current === stable) inputRouter.current = null; };
  }, [inputRouter, stable]);
  useInput(stable, { isActive: !inputRouter });
  const { stdout } = useStdout();
  const snap = policy.getPermissionPanelSnapshot();
  useLayoutEffect(() => { displayedVersion.current = snap.version; }, [snap.version]);
  const options = rows(state, snap);
  const visible = Math.max(1, Math.min(10, (stdout.rows || 24) - 10));
  const start = Math.max(0, Math.min(state.index - Math.floor(visible / 2), options.length - visible));
  const optionLine = (label: string, i: number, source?: string) => <Text key={i} wrap="truncate-end">
    <Text color={i === state.index ? cliColors.accent : undefined} bold={i === state.index}>{selectionMarker(i === state.index)}{label}</Text>
    {source && <Text dimColor>  {source}</Text>}
  </Text>;
  const shadow = state.rule && shadowingRule(state.rule, snap.rules);
  const pendingShadow = state.stage === 'destination' && shadowingRule({ action: behavior[state.tab], pattern: state.input, source: 'new rule' }, snap.rules);
  const canRemove = snap.editable && (!!state.rule?.destination || !!state.directory?.destination || state.directory?.source === 'session');
  return <Box flexDirection="column">
    <Box borderStyle="round" borderColor={cliColors.permission} flexDirection="column" paddingX={1}>
      <Text bold color={cliColors.permission}>Permissions:</Text>
      {state.stage === 'list' && <>
        <Text>{tabOrder.map((i, position) => <Text key={tabs[i]} color={i === state.tab ? cliColors.accent : undefined} bold={i === state.tab} dimColor={i !== state.tab}>{position ? '  ' : ''}{tabs[i]}</Text>)}</Text>
        <Text dimColor>Permission mode: {snap.mode}</Text>
        <Box marginTop={1} flexDirection="column">
          <Text>{state.tab === 4 ? 'Tools recently denied by Ocean permission checks or the user.' : state.tab === 3 ? 'Ocean can read files in the workspace and edit when permitted.' : descriptions[state.tab]}</Text>
          {!snap.editable && <Text color={cliColors.warning}>Settings are managed or invalid. Rules are read-only.</Text>}
          {state.tab === 3 && <Text>-  {workspace} <Text dimColor>(Original working directory)</Text></Text>}
          {state.query && <Text>Filter: {state.query}</Text>}
          <Box marginTop={1} flexDirection="column">
            {options.slice(start, start + visible).map((row, i) => optionLine(row.label, start + i, row.source))}
            {!options.length && <Text dimColor>{state.tab === 4 ? 'No recent denials.' : state.query ? 'No matching rules' : 'No configured entries'}</Text>}
          </Box>
        </Box>
      </>}
      {state.stage === 'input' && <>
        <Text bold>Add {behavior[state.tab]} permission rule</Text>
        <Text>Permission rules are a tool name, optionally followed by a specifier in parentheses.</Text>
        <Text dimColor>e.g., Read or Bash(ls:*)</Text>
        <Text>Enter permission rule: {state.input}<Text inverse> </Text></Text>
      </>}
      {state.stage === 'directory' && <>
        <Text bold>Add workspace directory</Text>
        <Text>Enter directory: {state.input}<Text inverse> </Text></Text>
      </>}
      {state.stage === 'directoryConfirm' && <>
        <Text bold>Add workspace directory</Text>
        <Text>{state.input}</Text>
        <Text dimColor>Ocean may read files in this directory and edit when permitted.</Text>
        {optionLine('Yes, for this session', 0)}
        {optionLine('Yes, and remember this directory', 1, '.ocean/settings.local.json')}
        {optionLine('No', 2)}
      </>}
      {state.stage === 'destination' && <>
        <Text bold>Add {behavior[state.tab]} permission rule</Text>
        <Text>{state.input}</Text>
        <Text dimColor>{describeRule(state.input)}</Text>
        {pendingShadow && <Text color={cliColors.warning}>Overridden by {pendingShadow.action} rule {pendingShadow.pattern} ({pendingShadow.source})</Text>}
        <Text>Where should this rule be saved?</Text>
        {destinations.map((d, i) => optionLine(d.label, i, d.description))}
      </>}
      {state.stage === 'detail' && <>
        <Text bold>Rule details</Text>
        <Text>{state.rule?.pattern ?? state.directory?.path}</Text>
        {state.rule && <Text dimColor>{state.rule.action} · {state.rule.source}</Text>}
        {state.rule && <Text dimColor>{describeRule(state.rule.pattern)}</Text>}
        {shadow && <Text color={cliColors.warning}>Overridden by {shadow.action} rule {shadow.pattern} ({shadow.source})</Text>}
        {state.directory && <Text dimColor>{state.directory.source}</Text>}
        {canRemove ? <><Text>Are you sure you want to delete this {state.rule ? 'permission rule' : 'directory grant'}?</Text>
          {optionLine('Cancel', 0)}{optionLine('Delete', 1)}</> : <Text dimColor>This entry is read-only in Ocean. Esc to return.</Text>}
      </>}
      {state.stage === 'denialDetail' && state.denial && <>
        <Text bold>Denied tool details</Text>
        <Text>{state.denial.display}</Text>
        <Text dimColor>{state.denial.toolName} · {new Date(state.denial.timestamp).toLocaleString()}</Text>
        <Text color={cliColors.warning}>{state.denial.reason}</Text>
        <Text dimColor>{state.denial.retryCommand && onRetry ? 'r to request a retry · Enter to return' : 'Enter to return'}</Text>
      </>}
      {state.stage === 'retryConfirm' && state.denial && <>
        <Text bold>Retry denied command?</Text>
        <Text>{state.denial.retryCommand}</Text>
        <Text dimColor>Retry through the agent with current permissions. No permission rule is added or bypassed.</Text>
        {optionLine('Cancel', 0)}{optionLine('Request retry', 1)}
      </>}
      {working && <Text dimColor>Saving…</Text>}
      {state.error && <Text color={cliColors.warning}>{state.error}</Text>}
    </Box>
    <Text dimColor>{state.stage === 'list' ? state.tab === 4 ? '↑↓ navigate · Enter details · r retry · ←/→ switch · Esc cancel' : '↑↓ navigate · Enter select · Type to search · ←/→ switch · Esc cancel' : 'Enter confirm · Esc cancel'}</Text>
  </Box>;
}
