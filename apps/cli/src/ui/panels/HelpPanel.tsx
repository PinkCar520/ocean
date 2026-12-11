import React, { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import wrapAnsi from 'wrap-ansi';
import { useOceanInput, type OceanInputHandler } from '../../hooks/useOceanInput.js';
import { builtinCommandName, commandCatalog, commandSuggestions, type CommandDescriptor } from '../commands/slashCommands.js';
import { commandSuggestionColumns, formatCommandSuggestion, truncateToWidth } from '../composer/PromptInputFooterSuggestions.js';
import { selectionMarker } from '../design/symbols.js';
import { cliColors, resolveCliColors } from '../design/tokens.js';
import { resolveCliTheme } from '../design/theme.js';

const sections = ['Overview', 'Keyboard shortcuts', 'Commands', 'Extensions'] as const;
type HelpSection = typeof sections[number];
const isCommandSection = (section: HelpSection) => section === 'Commands' || section === 'Extensions';

const gettingStarted = [
  ['@', 'Reference files', 'Include files and directories in your conversation.'],
  ['/', 'Explore commands', 'Find and run built-in commands or skills.'],
  ['↑ / ↓', 'Input history', 'Navigate previous messages.'],
  ['/resume', 'Resume work', 'Return to an existing conversation.'],
] as const;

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
  ['Enter', 'Submit a message or confirm a selection'],
  ['Shift+Enter', 'Insert a newline'],
  ['Tab', 'Complete a command or reference'],
  ['↑ / ↓', 'Navigate input history'],
  ['Ctrl+R', 'Search prompt history'],
  ['Shift+Tab', 'Cycle permission modes'],
  ['Ctrl+O', 'Open conversation record'],
  ['Ctrl+X', 'Start voice input'],
  ['Hold Space', 'Record when hold-to-talk is enabled'],
  ['Esc', 'Stop a response or cancel an operation'],
  ['Ctrl+C', 'Press twice to exit'],
  ['Ctrl+D', 'Delete forward or exit from an empty prompt'],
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

  const sectionRef = useRef<HelpSection>(initialQuery ? 'Commands' : 'Overview');
  const [section, setSection] = useState(sectionRef.current);
  const [shortcutOffset, setShortcutOffset] = useState(0);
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
  const shouldLoadMcp = section === 'Extensions';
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
  const matchesFor = (tab: HelpSection) => commandCatalog(extensions).filter(command =>
    !command.hidden && (tab === 'Commands') === Boolean(builtinCommandName(command.name)));
  const selectedIndex = (items: readonly CommandDescriptor[]) => Math.max(0, items.findIndex(command => command.name === selectedName.current));

  // Each tab occupies its label plus two padding cells, with one cell between tabs.
  // Allow a wrapped tab row to consume vertical space rather than displacing content.
  const tabColumns = Math.max(1, size.columns - 5);
  let tabRows = 1;
  let tabUsed = 0;
  for (const label of sections) {
    const width = Math.min(tabColumns, label.length + 2);
    if (tabUsed && tabUsed + 1 + width > tabColumns) { tabRows++; tabUsed = 0; }
    tabUsed += (tabUsed ? 1 : 0) + width;
  }
  const listHeight = Math.max(1, Math.min(14, size.rows - 20 - (tabRows - 1)));
  const maxShortcutStart = Math.max(0, shortcuts.length - listHeight);
  const shortcutStart = Math.min(shortcutOffset, maxShortcutStart);
  const shortcutEnd = Math.min(shortcuts.length, shortcutStart + listHeight);
  useEffect(() => {
    setShortcutOffset(offset => Math.min(offset, maxShortcutStart));
  }, [maxShortcutStart]);
  const scrollShortcuts = (amount: number) => {
    setShortcutOffset(offset => Math.max(0, Math.min(maxShortcutStart, Math.min(offset, maxShortcutStart) + amount)));
  };
  const moveSelection = (amount: number) => {
    const items = matchesFor(sectionRef.current);
    const next = Math.max(0, Math.min(items.length - 1, selectedIndex(items) + amount));
    select(items[next]?.name);
  };
  const browse = (amount: number) => {
    if (sectionRef.current === 'Keyboard shortcuts') scrollShortcuts(amount);
    else if (isCommandSection(sectionRef.current)) moveSelection(amount);
  };
  useOceanInput({
    inputRouter, isActive: active, multiline: false, killRing: false,
    onUp: () => browse(-1),
    onDown: () => browse(1),
    onEnter: () => {
      if (isCommandSection(sectionRef.current)) {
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
        const next = sections[(sections.indexOf(sectionRef.current) + direction + sections.length) % sections.length]!;
        sectionRef.current = next;
        setSection(next);
        setShortcutOffset(0);
        select();
        return true;
      }
      if (sectionRef.current !== 'Overview' && (key.pageDown || key.pageUp)) {
        browse(key.pageDown ? listHeight : -listHeight);
        return true;
      }
      // Only navigation and submission keys reach the input hook; typing cannot filter or edit a hidden buffer.
      return !(key.upArrow || key.downArrow || key.return || (key.ctrl && (input === 'p' || input === 'n')));
    },
  });
  const matches = isCommandSection(section) ? matchesFor(section) : [];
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
  const extensionSource = section === 'Extensions' && current ? sourceLabels[current.source ?? 'project'] : undefined;
  const descriptionLines = section === 'Extensions' && current?.desc.trim()
    ? wrapAnsi(current.desc.replace(/\s+/g, ' ').trim(), columns, { hard: true }).split('\n')
    : [];
  const dark = resolveCliTheme(process.env) === 'dark';

  const showBorderTitle = size.columns >= 10;
  return <Box flexDirection="column" width="100%" marginBottom={1}>
    {showBorderTitle && <Text wrap="truncate-end">
      <Text color={cliColors.muted}>{'╭' + '─'.repeat(size.columns - 10)}</Text>
      <Text color={cliColors.info}>{' Help '}</Text>
      <Text color={cliColors.muted}>{'──╮'}</Text>
    </Text>}
    <Box flexDirection="column" width="100%" borderStyle="round" borderTop={!showBorderTitle} borderColor={cliColors.muted} paddingRight={1}>
    <Box paddingLeft={1} paddingRight={1} gap={1} flexWrap="wrap" marginBottom={1}>
      {sections.map(label => {
        const tab = helpTabPresentation(label, label === section);
        return <Text key={label} bold={tab.bold} color={tab.color} backgroundColor={tab.backgroundColor}>{tab.label}</Text>;
      })}
    </Box>
    {section === 'Overview' ? <Box flexDirection="column" paddingLeft={textInset} paddingRight={1}>
      <Text bold>Get started</Text>
      <Box flexDirection="column" marginTop={1} marginBottom={1} gap={1}>
        {gettingStarted.map(([key, title, description]) => <Box key={key}>
          <Box width={11} flexShrink={0}><Text bold color={cliColors.accent}>{key}</Text></Box>
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            <Text bold>{title}</Text>
            <Text dimColor>{description}</Text>
          </Box>
        </Box>)}
      </Box>
    </Box> : section === 'Keyboard shortcuts' ? <Box flexDirection="column" paddingLeft={textInset} paddingRight={1}>
      <Text bold>Keyboard shortcuts</Text>
      <Box flexDirection="column" marginTop={1}>
        {shortcuts.slice(shortcutStart, shortcutEnd).map(([key, description]) => <Text key={key}><Text bold color={cliColors.accent}>{key.padEnd(13)}</Text>{description}</Text>)}
      </Box>
      {shortcuts.length > listHeight && <Text dimColor>Showing {shortcutStart + 1}–{shortcutEnd} of {shortcuts.length}</Text>}
    </Box> : <>
      <Box paddingLeft={textInset} paddingRight={1} marginBottom={1}>
        <Text bold>{section === 'Commands' ? 'Built-in commands' : 'Available extensions'}</Text>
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
      {matches.length === 0 && <Text dimColor>{section === 'Commands' ? 'No commands available' : 'No extension commands available'}</Text>}
      {matches.length > listHeight && <Text dimColor>Showing {start + 1}–{end} of {matches.length}</Text>}
      {section === 'Extensions' && mcp.status === 'loading' && <Text dimColor>Loading MCP prompts…</Text>}
      {section === 'Extensions' && mcp.status === 'unavailable' && <Text dimColor>MCP prompts unavailable</Text>}
      {usageText && (extensionSource
        ? <Box marginTop={1} gap={1} alignItems="flex-start">
          <Box flexGrow={1} flexShrink={1} flexBasis={0}>
            <Text wrap="truncate-end"><Text bold>{usageText}</Text>
              {current?.aliases?.length ? <Text dimColor>{'  Aliases ' + current.aliases.join(', ')}</Text> : null}
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text color={cliColors.monochrome ? undefined : dark ? '#E5E5E5' : '#666666'}
              backgroundColor={cliColors.monochrome ? undefined : dark ? '#525252' : '#E5E5E5'}>{' ' + extensionSource + ' '}</Text>
          </Box>
        </Box>
        : <Box marginTop={1}><Text bold wrap="truncate-end">{usageText}</Text></Box>)}
      {descriptionLines.length > 0 && <Box flexDirection="column" marginTop={1}>
        {descriptionLines.slice(0, 2).map((line, index) => <Text wrap="truncate-end" dimColor key={index}>
          {index === 1 && descriptionLines.length > 2 ? truncateToWidth(line + '…', columns) : line}
        </Text>)}
      </Box>}
      </Box>
    </>}
    <Box paddingLeft={textInset} paddingRight={1} marginTop={section !== 'Overview' ? 1 : 0}>
      <Text dimColor>{section !== 'Overview' ? '↑/↓ Browse  ·  ' : ''}{isCommandSection(section) ? 'Enter Insert  ·  ' : ''}Tab Switch  ·  Esc Close</Text>
    </Box>
    </Box>
  </Box>;
}
