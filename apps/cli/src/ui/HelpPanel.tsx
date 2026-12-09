import React, { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Box, Text, useStdout } from 'ink';
import wrapAnsi from 'wrap-ansi';
import { useOceanInput, type OceanInputHandler } from '../hooks/useOceanInput.js';
import { builtinCommandName, commandCatalog, commandSuggestions, type CommandDescriptor } from './slashCommands.js';
import { truncateToWidth } from './PromptInputFooterSuggestions.js';
import { stringWidth } from './markdown/format.js';
import { CursorText } from './input/CursorText.js';
import { selectionMarker, terminalRule } from './design/symbols.js';
import { cliColors } from './design/tokens.js';

const sections = ['Overview', 'Commands', 'Extensions'] as const;
const gettingStarted = [
  ['@', 'Reference files', 'Include files and directories in your conversation.'],
  ['/', 'Explore commands', 'Find and run built-in commands or skills.'],
  ['↑ / ↓', 'Input history', 'Navigate previous messages.'],
  ['/resume', 'Resume work', 'Return to an existing conversation.'],
] as const;
const shortcuts = [
  ['?', 'Open help from an empty prompt'],
  ['!', 'Run a shell command'],
  ['Ctrl+R', 'Search prompt history'],
  ['Shift+Tab', 'Cycle permission modes'],
  ['Ctrl+O', 'Open conversation record'],
  ['Ctrl+X', 'Start voice input'],
  ['Esc', 'Stop a running response'],
  ['Ctrl+D', 'Exit from an empty prompt'],
] as const;
const sourceLabels = { builtin: 'Built-in', user: 'User skill', project: 'Project skill', plugin: 'Plugin', mcp: 'MCP prompt' };
const builtinGroups: readonly [string, readonly string[]][] = [
  ['Sessions', ['/new', '/resume', '/clear', '/compact', '/tasks']],
  ['Configuration', ['/model', '/permissions', '/mode', '/voice']],
  ['Workspace', ['/add-dir', '/remove-dir']],
  ['Tools & extensions', ['/skills', '/tools', '/mcp']],
  ['Account', ['/login', '/logout', '/whoami']],
  ['General', ['/help', '/exit', '/quit']],
];
const extensionGroups = ['Project skills', 'User skills', 'Plugins', 'MCP prompts'] as const;
function helpGroup(command: CommandDescriptor, section: number): string {
  if (section === 1) return builtinGroups.find(([, names]) => names.includes(command.name))?.[0] ?? 'General';
  switch (command.source) {
    case 'user': return 'User skills';
    case 'plugin': return 'Plugins';
    case 'mcp': return 'MCP prompts';
    default: return 'Project skills';
  }
}
function groupHelpCommands(items: CommandDescriptor[], section: number): CommandDescriptor[] {
  const groups = section === 1 ? builtinGroups.map(([label]) => label) : extensionGroups;
  return groups.flatMap(group => items.filter(item => helpGroup(item, section) === group));
}

// Page boundaries are stable while navigating; group headings count towards
// the terminal row budget, but never participate in keyboard selection.
function helpWindow(items: readonly CommandDescriptor[], selected: number, budget: number, section: number, grouped: boolean, compact: boolean) {
  let start = 0;
  while (start < items.length) {
    let end = start;
    let used = 0;
    while (end < items.length && end - start < 8) {
      const heading = grouped && (end === start || helpGroup(items[end], section) !== helpGroup(items[end - 1], section));
      const cost = 2 + (compact ? 0 : 1) + (heading ? 1 : 0);
      if (end > start && used + cost > budget) break;
      used += cost;
      end++;
    }
    if (selected < end) return { start, end };
    start = end;
  }
  return { start: 0, end: 0 };
}

function helpSummary(command: CommandDescriptor): string {
  const description = command.desc.replace(/\s+/g, ' ').trim();
  // Skill descriptions often contain invocation instructions. Keep the
  // directory scannable; the selected item retains the original description.
  const firstSentence = description.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? description;
  return truncateToWidth(firstSentence, 64);
}

interface HelpPanelProps {
  initialQuery?: string;
  skills: readonly CommandDescriptor[];
  listMcpCommands?: (signal: AbortSignal) => Promise<CommandDescriptor[]>;
  usage?: ReadonlyMap<string, number>;
  active?: boolean;
  inputRouter: MutableRefObject<OceanInputHandler | null>;
  onClose: () => void;
  onSelect: (command: string) => void;
}

export function HelpPanel({ initialQuery = '', skills, listMcpCommands, usage, active = true, inputRouter, onClose, onSelect }: HelpPanelProps) {
  const { stdout } = useStdout();
  const [size, setSize] = useState(() => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 }));
  useEffect(() => {
    const resize = () => setSize({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);

  const sectionRef = useRef(initialQuery ? 1 : 0);
  const [section, setSection] = useState(sectionRef.current);
  const selectedName = useRef<string | undefined>(undefined);
  const [, setSelection] = useState<string | undefined>();
  const select = (name?: string) => {
    selectedName.current = name;
    setSelection(name);
  };
  const [mcp, setMcp] = useState<{ commands: CommandDescriptor[]; status: 'idle' | 'loading' | 'ready' | 'unavailable' }>({
    commands: [], status: 'idle',
  });
  const shouldLoadMcp = section === 2;
  useEffect(() => {
    if (!shouldLoadMcp || !listMcpCommands) return;
    const controller = new AbortController();
    setMcp(current => ({ ...current, status: 'loading' }));
    void listMcpCommands(controller.signal).then(commands => {
      if (!controller.signal.aborted) setMcp({ commands, status: 'ready' });
    }, () => {
      if (!controller.signal.aborted) setMcp({ commands: [], status: 'unavailable' });
    });
    return () => controller.abort();
  }, [shouldLoadMcp, listMcpCommands]);

  const extensions = useMemo(() => [...skills, ...mcp.commands], [skills, mcp.commands]);
  const matchesFor = (text: string, tab: number) => {
    const query = text.trim().replace(/^\//, '').toLowerCase();
    const catalog = query && !/\s/.test(query)
      ? commandSuggestions('/' + query, extensions, false, usage)
      : commandCatalog(extensions);
    const terms = query.split(/\s+/).filter(Boolean);
    const matches = catalog.filter(command => {
      if (command.hidden || (tab === 1) !== Boolean(builtinCommandName(command.name))) return false;
      if (terms.length < 2) return true;
      const searchable = [command.name, command.desc, command.argumentHint, ...(command.aliases ?? [])].join(' ').toLowerCase();
      return terms.every(term => searchable.includes(term));
    });
    return query ? matches : groupHelpCommands(matches, tab);
  };
  const selectedIndex = (items: readonly CommandDescriptor[]) => Math.max(0, items.findIndex(command => command.name === selectedName.current));

  // Reserve physical terminal rows for the chrome, search, footer and detail.
  // In a short terminal keep both lines of every command; reduce the page
  // size and spacing instead of dropping its description.
  const columns = Math.max(2, size.columns - 4);
  const compact = size.rows < 30;
  const detailLines = compact ? 2 : 4;
  const listBudget = Math.max(2, size.rows - (compact ? 15 : 19) - detailLines);
  const searchColumns = Math.max(2, columns - (compact ? 0 : 4));
  const windowFor = (items: readonly CommandDescriptor[], text: string, tab: number) =>
    helpWindow(items, selectedIndex(items), listBudget, tab, !text.trim().replace(/^\//, ''), compact);

  const moveSelection = (text: string, amount: number) => {
    const items = matchesFor(text, sectionRef.current);
    const next = Math.max(0, Math.min(items.length - 1, selectedIndex(items) + amount));
    select(items[next]?.name);
  };
  const { value, cursorOffset, setValue, setCursorOffset } = useOceanInput({
    inputRouter, isActive: active, initialValue: initialQuery, multiline: false, killRing: false, columns: searchColumns,
    onChange: () => select(),
    onUp: text => { if (sectionRef.current) moveSelection(text, -1); },
    onDown: text => { if (sectionRef.current) moveSelection(text, 1); },
    onEnter: text => {
      if (sectionRef.current) {
        const items = matchesFor(text, sectionRef.current);
        const command = items[selectedIndex(items)];
        if (command) onSelect(command.name);
      } else {
        sectionRef.current = 1;
        setSection(1);
        select();
        setValue('');
        setCursorOffset(0);
      }
      return true;
    },
    onKey: (input, key, text) => {
      if (key.escape || (key.ctrl && input === 'c')) { onClose(); return true; }
      if (key.tab || (sectionRef.current === 0 && (key.leftArrow || key.rightArrow))) {
        const direction = key.leftArrow || key.shift ? -1 : 1;
        const next = (sectionRef.current + direction + sections.length) % sections.length;
        sectionRef.current = next;
        setSection(next);
        select();
        setValue('');
        setCursorOffset(0);
        return true;
      }
      if (sectionRef.current && (key.pageDown || key.pageUp)) {
        const items = matchesFor(text, sectionRef.current);
        const { start, end } = windowFor(items, text, sectionRef.current);
        select(items[Math.max(0, Math.min(items.length - 1, key.pageDown ? end : start - 1))]?.name);
        return true;
      }
      return sectionRef.current === 0;
    },
  });
  const matches = section ? matchesFor(value, section) : [];
  const selected = selectedIndex(matches);
  const { start, end } = windowFor(matches, value, section);
  const grouped = !value.trim().replace(/^\//, '');
  const current = matches[selected];
  const usageText = current && current.name + (current.argumentHint ? ' ' + current.argumentHint : '');
  const details = current && [
    current.aliases?.length ? 'Aliases ' + current.aliases.join(', ') : '',
    sourceLabels[current.source ?? (section === 1 ? 'builtin' : 'project')],
  ].filter(Boolean).join(' · ');

  const rule = <Text color={cliColors.muted}>{terminalRule(columns)}</Text>;
  const sourceTag = (item: CommandDescriptor) => {
    if (section !== 2) return '';
    switch (item.source) {
      case 'user': return 'User';
      case 'plugin': return 'Plugin';
      case 'mcp': return 'MCP';
      default: return 'Project';
    }
  };
  const listLabel = section === 1 ? 'Built-in commands' : 'Available extensions';

  return <Box flexDirection="column" width="100%" borderStyle="round" borderColor={cliColors.muted} paddingX={1} marginBottom={1}>
    <Box justifyContent="space-between">
      <Text bold>Ocean help</Text>
      {columns >= 28 && <Text color={cliColors.muted}>Esc to close</Text>}
    </Box>
    <Box gap={2} flexWrap="wrap" marginTop={compact ? 0 : 1}>
      {sections.map((label, index) => <Box key={label} flexDirection="column">
        <Text bold={index === section} color={index === section ? cliColors.accent : cliColors.muted}>{label}</Text>
        <Text color={index === section ? cliColors.accent : undefined}>{index === section ? '─'.repeat(label.length) : ' '}</Text>
      </Box>)}
    </Box>
    {rule}
    {section === 0 ? <>
      <Box flexDirection="column" marginTop={compact ? 0 : 1}>
        <Text bold>Get started with Ocean Code</Text>
        <Text color={cliColors.muted}>Your AI coding agent, right in your terminal.</Text>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {gettingStarted.map(([key, title, description]) => <Box key={key} marginBottom={compact ? 0 : 1}>
          <Box width={10} flexShrink={0}><Text bold>{key}</Text></Box>
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            <Text wrap="truncate-end">{title}</Text>
            <Text color={cliColors.muted} wrap="truncate-end">{description}</Text>
          </Box>
        </Box>)}
      </Box>
      <Text bold>Keyboard shortcuts</Text>
      {shortcuts.map(([key, description]) => <Text key={key} wrap="truncate-end"><Text bold>{key.padEnd(11)}</Text><Text color={cliColors.muted}>{description}</Text></Text>)}
      <Box marginTop={compact ? 0 : 1} flexDirection="column">
        {rule}
        <Box justifyContent="space-between">
          <Text color={cliColors.muted}>Explore more</Text>
          <Text color={cliColors.accent}>Commands ›</Text>
        </Box>
      </Box>
    </> : <>
      <Box marginTop={compact ? 0 : 1} marginBottom={compact ? 0 : 1}
        borderStyle={compact ? undefined : 'round'} borderColor={cliColors.muted} paddingX={compact ? 0 : 1}>
        <CursorText value={value} offset={cursorOffset} columns={searchColumns}
          active={active} maxLines={1} placeholder={truncateToWidth(section === 1 ? 'Search commands…' : 'Search extensions…', searchColumns - 2)} />
      </Box>
      <Text color={cliColors.muted} bold wrap="truncate-end">{listLabel} · {matches.length}</Text>
      {matches.slice(start, end).map((item, index) => {
        const absolute = start + index;
        const focused = absolute === selected;
        const group = helpGroup(item, section);
        const heading = grouped && (index === 0 || helpGroup(matches[absolute - 1], section) !== group);
        const tag = sourceTag(item);
        const showTag = Boolean(tag) && columns >= 32 && stringWidth(item.name) + stringWidth(tag) + 5 <= columns;
        const nameCells = Math.max(1, columns - 2 - (showTag ? stringWidth(tag) + 2 : 0));
        return <React.Fragment key={item.name}>
          {heading && <Text color={cliColors.muted} wrap="truncate-end">{group}</Text>}
          <Box flexDirection="column" marginBottom={compact ? 0 : 1}>
            <Box justifyContent="space-between">
              <Text wrap="truncate-end" bold={focused} color={focused ? cliColors.accent : undefined}>{selectionMarker(focused)}{truncateToWidth(item.name, nameCells)}</Text>
              {showTag && <Text color={cliColors.muted}>{tag}</Text>}
            </Box>
            <Box paddingLeft={2}>
              <Text color={cliColors.muted} wrap="truncate-end">{truncateToWidth(helpSummary(item), columns - 2)}</Text>
            </Box>
          </Box>
        </React.Fragment>;
      })}
      {matches.length === 0 && <Text color={cliColors.muted}>{value.trim() ? 'No matching commands' : section === 1 ? 'No commands available' : 'No extension commands available'}</Text>}
      {matches.length > 0 && (matches.length > end - start) && <Text color={cliColors.muted}>Showing {start + 1}–{end} of {matches.length}</Text>}
      {section === 2 && mcp.status === 'loading' && <Text color={cliColors.muted}>Loading MCP prompts…</Text>}
      {section === 2 && mcp.status === 'unavailable' && <Text color={cliColors.muted}>MCP prompts unavailable</Text>}
      {current && <Box flexDirection="column" marginTop={compact ? 0 : 1}>
        {rule}
        <Text bold wrap="truncate-end">{usageText}</Text>
        {details && <Text color={cliColors.muted} wrap="truncate-end">{details}</Text>}
        {(() => {
          const lines = wrapAnsi(current.desc.replace(/\s+/g, ' ').trim(), columns, { hard: true }).split('\n');
          return lines.slice(0, detailLines).map((line, index) =>
            <Text wrap="truncate-end" key={index}>{index === detailLines - 1 && lines.length > detailLines ? truncateToWidth(line + '…', columns) : line}</Text>);
        })()}
      </Box>}
    </>}
    <Box flexDirection="column" marginTop={compact ? 0 : 1}>
      {rule}
      <Text color={cliColors.muted}>{section ? '↑↓ Navigate · Enter Insert · Tab Switch · Esc Close' : 'Enter Commands · Tab Switch · Esc Close'}</Text>
    </Box>
  </Box>;
}
