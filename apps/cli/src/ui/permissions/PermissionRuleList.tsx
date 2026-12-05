import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import type { PermissionAction, PermissionSettingsDestination } from '@ocean/core/permission-policy';
import type { PermissionPolicy, PanelRule, PanelDirectory } from '../../utils/permission-policy.js';
import type { OceanInputHandler } from '../../hooks/useOceanInput.js';
import { cliColors } from '../design/tokens.js';
import { selectionMarker } from '../design/symbols.js';
import { getDirectoryCompletions, validateNewWorkspaceDirectory, type DirectorySuggestion } from '../../utils/permissions/directoryCompletion.js';
import { PromptInputFooterSuggestions } from '../PromptInputFooterSuggestions.js';
import type { RecentDenial } from '../../utils/permissions/recentDenials.js';
import { describeRule, shadowingRule } from '../../utils/permissions/permissionRuleDetails.js';
import { permissionRuleValueFromString, permissionRuleValueToString } from '../../utils/permissions/permissionRuleParser.js';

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
type State = { tab: number; index: number; query: string; stage: Stage; headerFocused?: boolean; searchFocused?: boolean; searchCursor?: number; returnIndex?: number; retryIds?: string[]; retryBatch?: RecentDenial[]; input: string; cursor?: number; completionIndex?: number; rule?: PanelRule; directory?: PanelDirectory; denial?: RecentDenial; version?: string; error?: string };

export function PermissionRuleList({ policy, workspace, sessionId, onClose, onChange, inputRouter, denials = [], onRetry }: {
  policy: PermissionPolicy; workspace: string; sessionId: string; onClose: (changes?: readonly string[]) => void; onChange?: () => void;
  inputRouter?: React.MutableRefObject<OceanInputHandler | null>;
  denials?: readonly RecentDenial[]; onRetry?: (entries: readonly RecentDenial[]) => void;
}) {
  const [state, setState] = useState<State>({ tab: denials.length ? 4 : 0, index: 0, query: '', stage: 'list', input: '', headerFocused: !denials.length });
  const live = useRef(state);
  const busy = useRef(false);
  const done = useRef(false);
  const [working, setWorking] = useState(false);
  const displayedVersion = useRef('');
  const changes = useRef<string[]>([]);
  const [completion, setCompletion] = useState<{ input: string; items: DirectorySuggestion[] }>({ input: '', items: [] });
  const completionItems = state.stage === 'directory' && completion.input === state.input ? completion.items : [];
  useEffect(() => {
    if (state.stage !== 'directory') return;
    let cancelled = false;
    const timer = setTimeout(() => { void getDirectoryCompletions(state.input, workspace).then(items => { if (!cancelled) setCompletion({ input: state.input, items }); }); }, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [state.stage, state.input, workspace]);
  const publish = (next: State) => { live.current = next; setState(next); };
  const back = (s: State, error?: string) => {
    const next: State = { ...s, stage: 'list', input: '', index: s.returnIndex ?? 0, headerFocused: false, searchFocused: false, returnIndex: undefined, retryBatch: undefined, rule: undefined, directory: undefined, denial: undefined, error };
    next.index = Math.min(next.index, Math.max(0, rows(next, policy.getPermissionPanelSnapshot()).length - 1));
    publish(next);
  };
  const retryBatch = (s: State, fallback?: RecentDenial) => {
    const selected = denials.filter(d => !!d.retryCommand && s.retryIds?.includes(d.id));
    return selected.length ? selected : fallback?.retryCommand ? [fallback] : [];
  };
  const beginRetry = (s: State, fallback?: RecentDenial) => {
    const batch = retryBatch(s, fallback);
    if (batch.length && onRetry) publish({ ...s, stage: 'retryConfirm', index: 0, returnIndex: s.returnIndex ?? s.index, retryBatch: batch });
  };
  function rows(s: State, snapshot: ReturnType<PermissionPolicy['getPermissionPanelSnapshot']>): { label: string; source: string; rule?: PanelRule; directory?: PanelDirectory; denial?: RecentDenial }[] {
    if (s.tab === 4) return denials.map(denial => ({ label: (s.retryIds?.includes(denial.id) ? '✓ ' : '✗ ') + denial.display + (s.retryIds?.includes(denial.id) ? ' (retry)' : ''), source: denial.reason, denial }));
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
  function mutate(s: State, task: () => void | Promise<void>, summary: string) {
    if (busy.current) return;
    busy.current = true; setWorking(true);
    void Promise.resolve().then(task).then(() => { changes.current.push(summary); back(s); try { onChange?.(); } catch (error) { back(s, String(error)); } }).catch(error => {
      publish({ ...s, error: error instanceof Error ? error.message : String(error) });
    }).finally(() => { busy.current = false; setWorking(false); });
  }
  const handle: OceanInputHandler = (input, key) => {
    if (busy.current || done.current) return;
    const s = live.current;
    const snap = policy.getPermissionPanelSnapshot();
    const cancel = key.escape || (key.ctrl && input === 'c');
    if (cancel) {
      if (s.stage !== 'list') back(s);
      else if (s.query || s.searchFocused) publish({ ...s, query: '', searchCursor: 0, searchFocused: false, index: 0 });
      else { done.current = true; onClose(changes.current.slice()); }
      return;
    }
    if (s.stage === 'denialDetail') {
      if (input === 'r') beginRetry(s, s.denial);
      else if (key.return) back(s);
      return;
    }
    if (s.stage === 'retryConfirm') {
      if (key.upArrow || key.downArrow) publish({ ...s, index: 1 - s.index });
      else if (key.return) {
        if (s.index === 1 && s.retryBatch?.length && onRetry) { done.current = true; onRetry(s.retryBatch); }
        else back(s);
      }
      return;
    }
    if (s.stage === 'list' && displayedVersion.current !== snap.version) { back({ ...s, query: '', returnIndex: 0 }, 'Permissions changed; review the refreshed list.'); return; }
    if (s.stage === 'input' || s.stage === 'directory') {
      const offset = s.cursor ?? s.input.length;
      const matches = s.stage === 'directory' && completion.input === s.input ? completion.items : [];
      if (s.stage === 'directory' && matches.length && (key.upArrow || key.downArrow)) {
        publish({ ...s, completionIndex: ((s.completionIndex ?? 0) + (key.upArrow ? -1 : 1) + matches.length) % matches.length }); return;
      }
      if (s.stage === 'directory' && key.tab && matches.length) {
        const value = matches[(s.completionIndex ?? 0) % matches.length].path;
        publish({ ...s, input: value, cursor: value.length, completionIndex: 0, error: undefined }); return;
      }
      if (key.leftArrow || key.rightArrow) {
        const amount = key.leftArrow ? -([...s.input.slice(0, offset)].at(-1)?.length ?? 0) : ([...s.input.slice(offset)][0]?.length ?? 0);
        publish({ ...s, cursor: offset + amount }); return;
      }
      if (key.ctrl && (input === 'a' || input === 'e')) { publish({ ...s, cursor: input === 'a' ? 0 : s.input.length }); return; }
      if (key.return) {
        const value = s.input.trim();
        if (!value) return;
        if (s.stage === 'input') {
          try {
            const pattern = permissionRuleValueToString(permissionRuleValueFromString(value));
            publish({ ...s, stage: 'destination', index: 0, input: pattern, version: snap.version, error: undefined });
          } catch (error) { publish({ ...s, error: error instanceof Error ? error.message : String(error) }); }
        } else {
          try {
            const directory = validateNewWorkspaceDirectory(value, workspace, snap.directories.map(d => d.path));
            publish({ ...s, stage: 'directoryConfirm', index: 2, input: directory, error: undefined });
          } catch (err) { publish({ ...s, error: err instanceof Error ? err.message : String(err) }); }
        }
      } else if (key.backspace || key.delete) {
        const count = [...s.input.slice(0, offset)].at(-1)?.length ?? 0;
        publish({ ...s, input: s.input.slice(0, offset - count) + s.input.slice(offset), cursor: offset - count, completionIndex: 0, error: undefined });
      } else if (!key.ctrl && !key.meta && !key.tab && input && !/[\u0000-\u001f\u007f]/.test(input)) {
        const inserted = input.slice(0, Math.max(0, 4096 - s.input.length));
        publish({ ...s, input: s.input.slice(0, offset) + inserted + s.input.slice(offset), cursor: offset + inserted.length, completionIndex: 0, error: undefined });
      }
      return;
    }
    if (s.stage === 'directoryConfirm') {
      if (key.upArrow || key.downArrow) publish({ ...s, index: (s.index + (key.upArrow ? -1 : 1) + 3) % 3 });
      else if (key.return) {
        if (s.index === 2) back(s);
        else if (s.index === 0) mutate(s, () => {
          const current = policy.getPermissionPanelSnapshot();
          const canonical = validateNewWorkspaceDirectory(s.input, workspace, current.directories.map(d => d.path));
          if (canonical !== s.input) throw new Error('Directory identity changed; review the path again.');
          policy.applySessionUpdates([{ type: 'addDirectories', destination: 'session', directories: [canonical] }], { sessionId, policyVersion: s.version ?? snap.version });
        }, 'Added directory ' + s.input + ' for this session');
        else mutate(s, () => policy.editPanelDirectory('addDirectories', s.input, 'localSettings', s.version ?? snap.version), 'Added directory ' + s.input + ' and saved to local settings');
      }
      return;
    }
    if (s.stage === 'destination' || s.stage === 'detail') {
      const count = s.stage === 'destination' ? destinations.length : 2;
      if (key.upArrow || key.downArrow) publish({ ...s, index: (s.index + (key.upArrow ? -1 : 1) + count) % count });
      else if (key.return) {
        if (s.stage === 'destination') {
          mutate(s, () => policy.editPanelRule('addRules', behavior[s.tab] as PermissionAction, s.input, destinations[s.index].value, s.version ?? snap.version), 'Added ' + behavior[s.tab] + ' rule ' + s.input);
        } else if (s.index === 0) back(s);
        else if (s.rule?.destination) {
          mutate(s, () => policy.editPanelRule('removeRules', s.rule!.action, s.rule!.pattern, s.rule!.destination!, s.version ?? snap.version), 'Deleted ' + s.rule.action + ' rule ' + s.rule.pattern);
        } else if (s.directory?.destination) {
          mutate(s, () => policy.editPanelDirectory('removeDirectories', s.directory!.path, s.directory!.destination!, s.version ?? snap.version, s.directory!.configuredValue), 'Removed directory ' + s.directory.path);
        } else if (s.directory?.source === 'session' && snap.editable) {
          mutate(s, () => policy.applySessionUpdates([{ type: 'removeDirectories', destination: 'session', directories: [s.directory!.path] }], { sessionId, policyVersion: s.version ?? snap.version }), 'Removed directory ' + s.directory.path);
        } else back(s);
      }
      return;
    }
    if (s.searchFocused) {
      const cursor = s.searchCursor ?? s.query.length;
      if (key.return || key.downArrow) { publish({ ...s, searchFocused: false, index: 0 }); return; }
      if (key.upArrow) { publish({ ...s, searchFocused: false, headerFocused: true }); return; }
      if (key.leftArrow || key.rightArrow) {
        const amount = key.leftArrow ? -([...s.query.slice(0, cursor)].at(-1)?.length ?? 0) : ([...s.query.slice(cursor)][0]?.length ?? 0);
        publish({ ...s, searchCursor: cursor + amount }); return;
      }
      if (key.ctrl && (input === 'a' || input === 'e')) { publish({ ...s, searchCursor: input === 'a' ? 0 : s.query.length }); return; }
      if (key.backspace || key.delete) {
        const count = [...s.query.slice(0, cursor)].at(-1)?.length ?? 0;
        publish({ ...s, query: s.query.slice(0, cursor - count) + s.query.slice(cursor), searchCursor: cursor - count, index: 0 }); return;
      }
      if (!key.ctrl && !key.meta && !key.tab && input && !/[\u0000-\u001f\u007f]/.test(input)) {
        const inserted = input.slice(0, Math.max(0, 512 - s.query.length));
        publish({ ...s, query: s.query.slice(0, cursor) + inserted + s.query.slice(cursor), searchCursor: cursor + inserted.length, index: 0 }); return;
      }
    }
    if (key.leftArrow || key.rightArrow || key.tab) {
      const delta = key.leftArrow || key.shift ? -1 : 1;
      publish({ ...s, tab: tabOrder[(tabOrder.indexOf(s.tab) + delta + tabs.length) % tabs.length], query: '', index: 0, searchFocused: false, error: undefined });
      return;
    }
    const options = rows(s, snap);
    if (key.upArrow || key.downArrow) {
      if (s.headerFocused) { if (key.downArrow) publish({ ...s, headerFocused: false, index: 0 }); return; }
      if (key.upArrow && s.index === 0) { publish({ ...s, headerFocused: true }); return; }
      publish({ ...s, index: Math.max(0, Math.min(s.index + (key.upArrow ? -1 : 1), options.length - 1)) }); return;
    }
    if (s.headerFocused && key.return) { publish({ ...s, headerFocused: false, index: 0 }); return; }
    if (s.headerFocused && s.tab === 4) return;
    if (s.tab === 4 && input === ' ' && options[s.index]?.denial?.retryCommand) {
      const id = options[s.index].denial!.id;
      const ids = s.retryIds ?? [];
      publish({ ...s, headerFocused: false, retryIds: ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id] }); return;
    }
    if (s.tab === 4 && input === 'r') { beginRetry(s, options[s.index]?.denial); return; }
    if (key.return) {
      const option = options[Math.min(s.index, Math.max(0, options.length - 1))];
      if (!option) return;
      if (option.denial) publish({ ...s, stage: 'denialDetail', returnIndex: s.index, denial: option.denial, error: undefined });
      else if (option.rule || option.directory) publish({ ...s, stage: 'detail', index: 0, returnIndex: s.index, rule: option.rule, directory: option.directory, version: snap.version, error: undefined });
      else if (snap.editable) publish({ ...s, stage: s.tab === 3 ? 'directory' : 'input', returnIndex: s.index, input: '', cursor: 0, completionIndex: 0, version: snap.version, error: undefined });
      return;
    }
    if (s.tab < 3) {
      if (key.backspace || key.delete) {
        const query = [...s.query].slice(0, -1).join('');
        publish({ ...s, index: 0, query, searchCursor: query.length, headerFocused: false, searchFocused: true });
      } else if (!key.ctrl && !key.meta && input && !/[\u0000-\u001f\u007f]/.test(input)) {
        const query = (s.query + input).slice(0, 512);
        publish({ ...s, index: 0, query, searchCursor: query.length, headerFocused: false, searchFocused: true });
      }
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
  const focusedIndex = state.stage === 'list' ? Math.min(state.index, Math.max(0, options.length - 1)) : state.index;
  const start = Math.max(0, Math.min(focusedIndex - Math.floor(visible / 2), options.length - visible));
  const isFocused = (i: number) => i === focusedIndex && (state.stage !== 'list' || (!state.headerFocused && !state.searchFocused));
  const optionLine = (label: string, i: number, source?: string) => <Text key={i} wrap="truncate-end">
    <Text color={isFocused(i) ? cliColors.accent : undefined} bold={isFocused(i)}>{selectionMarker(isFocused(i))}{label}</Text>
    {source && <Text dimColor>  {source}</Text>}
  </Text>;
  const offset = state.cursor ?? state.input.length;
  const cursorText = [...state.input.slice(offset)][0] ?? ' ';
  const inputText = <>{state.input.slice(0, offset)}<Text inverse>{cursorText}</Text>{state.input.slice(offset + (offset < state.input.length ? cursorText.length : 0))}</>;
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
          {(state.query || state.searchFocused) && <Text>Filter: {state.searchFocused ? <>{state.query.slice(0, state.searchCursor ?? state.query.length)}<Text inverse>{[...state.query.slice(state.searchCursor ?? state.query.length)][0] ?? ' '}</Text>{[...state.query.slice(state.searchCursor ?? state.query.length)].slice(1).join('')}</> : state.query}</Text>}
          {state.tab === 4 && !!state.retryIds?.length && <Text dimColor>{state.retryIds.length} selected for retry</Text>}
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
        <Text>Enter permission rule: {inputText}</Text>
      </>}
      {state.stage === 'directory' && <>
        <Text bold>Add workspace directory</Text>
        <Text>Enter directory: {inputText}</Text>
        {completionItems.length > 0 && <PromptInputFooterSuggestions items={completionItems.map(item => ({ name: item.name, desc: 'directory' }))} selected={state.completionIndex ?? 0} columns={Math.max(1, (stdout.columns || 80) - 4)} rows={stdout.rows || 24} />}
        <Text dimColor>Tab complete · ↑↓ select directory · Enter confirm path</Text>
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
      {state.stage === 'retryConfirm' && !!state.retryBatch?.length && <>
        <Text bold>{state.retryBatch.length === 1 ? 'Retry denied command?' : 'Retry denied commands?'}</Text>
        {state.retryBatch.map(entry => <Text key={entry.id}>{entry.retryCommand}</Text>)}
        <Text dimColor>Retry through the agent with current permissions. No permission rule is added or bypassed.</Text>
        {optionLine('Cancel', 0)}{optionLine('Request retry', 1)}
      </>}
      {working && <Text dimColor>Saving…</Text>}
      {state.error && <Text color={cliColors.warning}>{state.error}</Text>}
    </Box>
    <Text dimColor>{state.stage === 'list' ? state.searchFocused ? 'Type to filter · Enter/↓ select · ↑ tabs · Esc clear' : state.headerFocused ? '←/→ tab switch · ↓ return · Esc cancel' : state.tab === 4 ? '↑↓ navigate · Enter details · Space select · r retry · Esc cancel' : '↑↓ navigate · Enter select · Type to search · ←/→ switch · Esc cancel' : 'Enter confirm · Esc cancel'}</Text>
  </Box>;
}
