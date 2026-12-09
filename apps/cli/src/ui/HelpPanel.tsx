import React, { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Box, Text, useStdout } from 'ink';
import wrapAnsi from 'wrap-ansi';
import { useOceanInput, type OceanInputHandler } from '../hooks/useOceanInput.js';
import { builtinCommandName, commandCatalog, commandSuggestions, type CommandDescriptor } from './slashCommands.js';
import { commandSuggestionColumns, formatCommandSuggestion } from './PromptInputFooterSuggestions.js';
import { selectionMarker } from './design/symbols.js';
import { cliColors, resolveCliColors } from './design/tokens.js';
import { resolveCliTheme } from './design/theme.js';

const sections = ['Overview', 'Commands', 'Extensions'] as const;

// Help navigation has its own contrasting foreground, without changing
// the shared selection/caret tokens used by other CLI components.
export function helpTabPresentation(label: string, selected: boolean, env: NodeJS.ProcessEnv = process.env) {
  const colors = resolveCliColors(env);
  if (!selected) return { label: ' ' + label + ' ', bold: false, color: undefined, backgroundColor: undefined };
  if (colors.monochrome) return { label: '[' + label + ']', bold: true, color: undefined, backgroundColor: undefined };
  // A terminal without a reliable background hint is not necessarily dark
  // (e.g. macOS Terminal). Use the light-safe, high-contrast pair unless
  // dark mode is explicitly resolved. RGB avoids ANSI palette remapping.
  const dark = resolveCliTheme(env) === 'dark';
  return {
    label: ' ' + label + ' ',
    bold: true,
    color: dark ? '#000000' : '#FFFFFF',
    backgroundColor: dark ? colors.accent : resolveCliColors({ ...env, OCEAN_CLI_THEME: 'light' }).accent,
  };
}
const shortcuts = [
  ['?', 'Open help from an empty prompt'],
  ['/', 'Find a command'],
  ['@', 'Find a workspace reference'],
  ['!', 'Run a shell command'],
  ['Ctrl+R', 'Search prompt history'],
  ['Shift+Tab', 'Cycle permission modes'],
  ['Ctrl+O', 'Open conversation record'],
  ['Ctrl+X', 'Start voice input'],
  ['Esc', 'Stop a running response'],
  ['Ctrl+D', 'Exit from an empty prompt'],
] as const;
const sourceLabels = { builtin: 'Built-in', user: 'User skill', project: 'Project skill', plugin: 'Plugin', mcp: 'MCP prompt' };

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
  // An explicit /help <command> jumps to a command without filtering the catalog.
  const selectedName = useRef<string | undefined>(initialQuery
    ? commandSuggestions('/' + initialQuery.trim().replace(/^\//, ''), [], false, usage).find(command => !command.hidden && builtinCommandName(command.name))?.name
    : undefined);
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
  const matchesFor = (tab: number) => commandCatalog(extensions).filter(command =>
    !command.hidden && (tab === 1) === Boolean(builtinCommandName(command.name)));
  const selectedIndex = (items: readonly CommandDescriptor[]) => Math.max(0, items.findIndex(command => command.name === selectedName.current));

  const listHeight = Math.max(1, Math.min(14, size.rows - 19));
  const moveSelection = (amount: number) => {
    const items = matchesFor(sectionRef.current);
    const next = Math.max(0, Math.min(items.length - 1, selectedIndex(items) + amount));
    select(items[next]?.name);
  };
  useOceanInput({
    inputRouter, isActive: active, multiline: false, killRing: false,
    onUp: () => { if (sectionRef.current) moveSelection(-1); },
    onDown: () => { if (sectionRef.current) moveSelection(1); },
    onEnter: () => {
      if (sectionRef.current) {
        const items = matchesFor(sectionRef.current);
        const command = items[selectedIndex(items)];
        if (command) onSelect(command.name);
      }
      return true;
    },
    onKey: (input, key) => {
      if (key.escape || (key.ctrl && input === 'c')) { onClose(); return true; }
      if (key.tab || key.leftArrow || key.rightArrow) {
        const direction = key.leftArrow || key.shift ? -1 : 1;
        const next = (sectionRef.current + direction + sections.length) % sections.length;
        sectionRef.current = next;
        setSection(next);
        select();
        return true;
      }
      if (sectionRef.current && (key.pageDown || key.pageUp)) {
        moveSelection(key.pageDown ? listHeight : -listHeight);
        return true;
      }
      // Only navigation and submission keys reach the input hook; typing cannot filter or edit a hidden buffer.
      return !(key.upArrow || key.downArrow || key.return || (key.ctrl && (input === 'p' || input === 'n')));
    },
  });
  const matches = section ? matchesFor(section) : [];
  const selected = selectedIndex(matches);
  const start = Math.max(0, Math.min(selected - Math.floor(listHeight / 2), matches.length - listHeight));
  const end = Math.min(matches.length, start + listHeight);
  // One shared text baseline: tab text and body start at cell 3 (after border).
  // Command rows reserve the two preceding cells for the selection marker.
  const textInset = 2;
  const columns = Math.max(2, size.columns - 6);
  const rowColumns = Math.max(2, size.columns - 4);
  const current = matches[selected];
  const nameWidth = commandSuggestionColumns(matches, rowColumns);
  const usageText = current && current.name + (current.argumentHint ? ' ' + current.argumentHint : '');
  const details = current && [
    current.aliases?.length ? 'Aliases ' + current.aliases.join(', ') : '',
    sourceLabels[current.source ?? (section === 1 ? 'builtin' : 'project')],
  ].filter(Boolean).join(' · ');

  return <Box flexDirection="column" width="100%" borderStyle="round" borderColor={cliColors.muted} paddingRight={1} marginBottom={1}>
    <Box paddingLeft={1} gap={1} flexWrap="wrap" marginBottom={1}>
      {sections.map((label, index) => {
        const tab = helpTabPresentation(label, index === section);
        return <Text key={label} bold={tab.bold} color={tab.color} backgroundColor={tab.backgroundColor}>{tab.label}</Text>;
      })}
    </Box>
    {section === 0 ? <Box flexDirection="column" paddingLeft={textInset} paddingRight={1}>
      <Text bold>Keyboard shortcuts</Text>
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        {shortcuts.map(([key, description]) => <Text key={key}><Text bold color={cliColors.accent}>{key.padEnd(11)}</Text>{description}</Text>)}
      </Box>
    </Box> : <>
      <Box paddingLeft={textInset} paddingRight={1} marginBottom={1}>
        <Text bold>{section === 1 ? 'Built-in commands' : 'Available extensions'}</Text>
      </Box>
      <Box flexDirection="column" paddingRight={1}>
      {matches.slice(start, end).map((item, index) => {
        const focused = start + index === selected;
        const row = formatCommandSuggestion(item, nameWidth, rowColumns);
        return <Text key={item.name} wrap="truncate" color={focused ? cliColors.accent : undefined}>
          {selectionMarker(focused)}<Text bold={focused}>{row.name}</Text><Text dimColor={!focused}>{row.description}</Text>
        </Text>;
      })}
      </Box>
      <Box flexDirection="column" paddingLeft={textInset} paddingRight={1}>
      {matches.length === 0 && <Text dimColor>{section === 1 ? 'No commands available' : 'No extension commands available'}</Text>}
      {matches.length > listHeight && <Text dimColor>Showing {start + 1}–{end} of {matches.length}</Text>}
      {section === 2 && mcp.status === 'loading' && <Text dimColor>Loading MCP prompts…</Text>}
      {section === 2 && mcp.status === 'unavailable' && <Text dimColor>MCP prompts unavailable</Text>}
      {usageText && <Box marginTop={1}><Text bold wrap="truncate-end">{usageText}</Text></Box>}
      {details && <Text dimColor wrap="truncate-end">{details}</Text>}
      {current && wrapAnsi(current.desc.replace(/\s+/g, ' '), columns, { hard: true }).split('\n').slice(0, 2)
        .map((line, index) => <Text wrap="truncate-end" dimColor key={index}>{line}</Text>)}
      </Box>
    </>}
    <Box paddingLeft={textInset} paddingRight={1} justifyContent="space-between" alignItems="flex-end" gap={1}>
      <Box flexShrink={1}>
        <Text dimColor>{section ? '↑/↓ Browse  ·  Enter Insert  ·  ' : ''}Tab Switch  ·  Esc Close</Text>
      </Box>
      <Box flexShrink={0}><Text color={cliColors.info}>Help</Text></Box>
    </Box>
  </Box>;
}
