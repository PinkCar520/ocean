import { cliSymbols, selectionMarker, terminalRule } from './design/symbols.js';
import { cliColors } from './design/tokens.js';
import React, { useMemo, useState, useEffect, useRef } from 'react';
import { Box, Text, useCursor, useStdout } from 'ink';
import wrapAnsiNpm from 'wrap-ansi';
import chalk from 'chalk';
import { useOceanInput, type OceanInputHandler } from '../hooks/useOceanInput.js';
import { resolveCommandEnter } from './command-enter.js';
import { stringWidth } from './markdown/format.js';
import { PromptInputFooterSuggestions, commandSuggestionWindow } from './PromptInputFooterSuggestions.js';
import { useArrowKeyHistory } from '../hooks/useArrowKeyHistory.js';
import { useHistorySearch } from '../hooks/useHistorySearch.js';
import { HistorySearchDialog } from './HistorySearchDialog.js';

type InputSuggestion = { name: string; desc: string; path?: string };

interface MessageInputProps {
  isWaiting: boolean;
  isThinking: boolean;
  onSubmit: (input: string) => void;
  history?: string[];
  loadHistory?: () => readonly string[];
  loadSearchHistory?: () => readonly string[];
  /** 整个 Ink 帧的高度（由 App 通过 measureElement 传入），用于给输入法定位光标 */
  frameHeight?: number;
  /** 输入行之下、除输入框自带底部边框外的行数（如 Ctrl-C 提示） */
  rowsBelowInput?: number;
  /** When false, the input ignores keystrokes (e.g. while an approval prompt is active). */
  isActive?: boolean;
  inputRouter?: React.MutableRefObject<OceanInputHandler | null>;
  listReferenceFiles?: () => Promise<string[]>;
  skillCommands?: readonly { name: string; desc: string }[];
}

import { COMMANDS } from './slashCommands.js';
import { activeReference, completeReference, formatReference, rankReferences } from './contextReferences.js';


export function MessageInput({
  isWaiting,
  isThinking,
  onSubmit,
  history = [],
  loadHistory,
  loadSearchHistory,
  frameHeight = 0,
  rowsBelowInput = 0,
  isActive = true,
  inputRouter,
  listReferenceFiles,
  skillCommands = [],
}: MessageInputProps) {
  // Selection is updated synchronously before any subsequent key handler.
  // React state mirrors this model for rendering; callbacks never read a stale index.
  const selectionRef = useRef({ index: 0, start: 0 });
  const [selection, setSelection] = useState(selectionRef.current);
  const selectedIndex = selection.index;
  const startIndex = selection.start;
  const resetSelection = () => {
    if (selectionRef.current.index === 0 && selectionRef.current.start === 0) return;
    const next = { index: 0, start: 0 };
    selectionRef.current = next;
    setSelection(next);
  };
  const MAX_VISIBLE = 10;
  const historyNav = useArrowKeyHistory(() => loadHistory?.() ?? [...history].reverse());
  const historySearch = useHistorySearch(() => loadSearchHistory?.() ?? loadHistory?.() ?? [...history].reverse());
  const searchRecall = useRef(false);

  // 分隔线宽度必须小于终端总宽：写满整行会触发终端自动换行，
  // Ink 按估算行数回退光标时就会错位，表现为每次按键界面整体跳动。
  const { stdout } = useStdout();
  const readColumns = () => {
    const columns = stdout?.columns;
    return columns && columns > 0 ? columns : 80;
  };
  const [terminalColumns, setTerminalColumns] = useState(readColumns);
  const [terminalRows, setTerminalRows] = useState(() => stdout?.rows || 24);
  useEffect(() => {
    if (!stdout) return;
    const handleResize = () => { setTerminalColumns(readColumns()); setTerminalRows(stdout.rows || 24); };
    handleResize();
    stdout.on('resize', handleResize);
    return () => {
      stdout.off('resize', handleResize);
    };
  }, [stdout]);
  const rule = terminalRule(terminalColumns);
  // 输入内容区留 1 列余量（前缀 3 列），避免末行写满整行触发终端自动换行
  const inputWidth = Math.max(1, terminalColumns - 4);

  const referenceFilesRef = useRef<string[]>([]);
  const [referenceFiles, renderReferenceFiles] = useState<string[]>([]);
  const setReferenceFiles = (files: string[]) => {
    referenceFilesRef.current = files;
    renderReferenceFiles(files);
  };
  // Real filtered suggestions logic
  const getMatches = (val: string): InputSuggestion[] => {
    if (historyNav.isActive() || searchRecall.current) return [];
    const reference = activeReference(val);
    if (reference) return rankReferences(referenceFilesRef.current, reference.query).map(path => ({ name: formatReference(path), desc: path.endsWith('/') ? 'Directory' : 'File', path }));
    if (!val.startsWith('/') || val.includes(' ')) return [];
    const search = val.toLowerCase();
    const matches = [...COMMANDS, ...skillCommands].filter(cmd => cmd.name.toLowerCase().startsWith(search));
    // An exact command is the default selection, even when it prefixes
    // another command (e.g. /mode and /model). Keep the other rows navigable.
    return [...matches.filter(cmd => cmd.name.toLowerCase() === search),
      ...matches.filter(cmd => cmd.name.toLowerCase() !== search)];
  };

  const updateScroll = (newIndex: number) => {
    const previousStart = selectionRef.current.start;
    const start = newIndex < previousStart ? newIndex
      : newIndex >= previousStart + MAX_VISIBLE ? newIndex - MAX_VISIBLE + 1 : previousStart;
    const next = { index: newIndex, start };
    selectionRef.current = next;
    setSelection(next);
  };

  // 1. Core State & Logic using our Hook
  const { value, cursorOffset, setValue, setCursorOffset } = useOceanInput({
    isActive,
    inputRouter,
    onChange: resetSelection,
    onKey: (input, key) => {
      const search = historySearch.current();
      if (search) {
        if (key.escape || (key.ctrl && input === 'c')) historySearch.cancel();
        else if (key.return) {
          const match = historySearch.accept();
          if (match !== undefined) { historyNav.reset(); searchRecall.current = true; setValue(match); setCursorOffset(match.length); }
        } else if (key.upArrow) historySearch.move(-1);
        else if (key.downArrow || (key.ctrl && input === 'r')) historySearch.move(1);
        else if (key.backspace || key.delete) historySearch.query([...search.query].slice(0, -1).join(''));
        else if (!key.ctrl && !key.meta && !key.tab && input) historySearch.query(search.query + input);
        return true;
      }
      if (isWaiting && key.ctrl && input === 'r') { historySearch.open(); return true; }
      return false;
    },
    onEnter: (val) => {
      if (!isWaiting) return true;
      const matches = getMatches(val);
      const selected = matches[selectionRef.current.index] ?? matches[0];
      if (activeReference(val) && selected && typeof selected.path === 'string') {
        const completed = completeReference(val, selected.path);
        setValue(completed); setCursorOffset(completed.length);
        return true;
      }
      const action = resolveCommandEnter(val, matches, selectionRef.current.index);
      if (action.value.trim()) {
        historyNav.reset();
        searchRecall.current = false;
        onSubmit(action.value);
      }
    },
    onTab: (val) => {
      const ms = getMatches(val);
      if (ms.length > 0) {
        const selected = ms[selectionRef.current.index] || ms[0];
        return typeof selected.path === 'string' ? completeReference(val, selected.path) : selected.name + ' ';
      }
      return val;
    },
    onUp: (currentValue, offset) => {
      const ms = getMatches(currentValue);
      if (ms.length > 0) {
        const index = selectionRef.current.index;
        const nextIndex = index > 0 ? index - 1 : ms.length - 1;
        updateScroll(nextIndex);
        return;
      }
      if (!isWaiting) return;
      const moved = verticalOffset(currentValue, offset, inputWidth, -1);
      if (moved !== undefined) { setCursorOffset(moved); return; }
      const previous = historyNav.up(currentValue, offset);
      if (previous) { setValue(previous.value); setCursorOffset(previous.offset); }
    },
    onDown: (currentValue, offset) => {
      const ms = getMatches(currentValue);
      if (ms.length > 0) {
        const index = selectionRef.current.index;
        const nextIndex = index < ms.length - 1 ? index + 1 : 0;
        updateScroll(nextIndex);
        return;
      }
      if (!isWaiting) return;
      const moved = verticalOffset(currentValue, offset, inputWidth, 1);
      if (moved !== undefined) { setCursorOffset(moved); return; }
      const next = historyNav.down();
      if (next) { setValue(next.value); setCursorOffset(next.offset); }
    }
  });

  const referenceActive = !historyNav.active && !searchRecall.current && !!activeReference(value);
  useEffect(() => {
    let cancelled = false;
    setReferenceFiles([]);
    if (referenceActive && isActive && listReferenceFiles) {
      void listReferenceFiles().then(files => { if (!cancelled) setReferenceFiles(files); }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [referenceActive, isActive, listReferenceFiles]);
  const activeMatches = useMemo(() => getMatches(value), [value, referenceFiles, skillCommands, historyNav.active]);

  // 2. Syntax Highlighting & Ghost Text Logic
  const renderedContent = useMemo(() => {
    const segments: React.ReactNode[] = [];
    const isCommand = value.startsWith('/');
    const firstSpace = value.indexOf(' ');
    const commandPart = firstSpace === -1 ? value : value.slice(0, firstSpace);

    // Placeholder logic - rendered only if value is empty
    if (!value && !isThinking) {
      return (
        <Text>
          <Text key="cursor-empty" backgroundColor={cliColors.selection} inverse={cliColors.monochrome} color={cliColors.onAccent}>
            {' '}
          </Text>
          <Text key="placeholder" dimColor>
            {' Type your query or /help for commands'}
          </Text>
        </Text>
      );
    }

    if (!value && isThinking) {
      // Runtime progress belongs to the REPL, never the editable input.
      return <Text> </Text>;
    }

    // Render logic for characters
    const fullText = value;
    for (let i = 0; i <= fullText.length; i++) {
      let char = fullText[i] || ' ';
      let color = (isCommand && i < commandPart.length) ? cliColors.accent : cliColors.foreground;

      const isCursor = i === cursorOffset;
      segments.push(
        <Text 
          key={i} 
          color={isCursor ? cliColors.onAccent : color} 
          backgroundColor={isCursor ? cliColors.selection : undefined}
          inverse={isCursor && cliColors.monochrome}
        >
          {char}
        </Text>
      );
      if (i === fullText.length && !isCursor) break;
    }

    // Ghost Text Implementation - follow selected index
    if (isCommand && firstSpace === -1 && activeMatches[selectedIndex]) {
      const matchName = activeMatches[selectedIndex].name;
      if (matchName !== value) {
        segments.push(<Text key="ghost" color={cliColors.muted} italic>{matchName.slice(value.length)}</Text>);
      }
    }

    // 必须在同一个 <Text> 内渲染，Ink 才会按终端宽度换行；并列的 Text 只会横向溢出
    return <Text>{segments}</Text>;
  }, [value, cursorOffset, isThinking, activeMatches, selectedIndex]);

  // 3. Input method (IME) support: place the real terminal cursor at the input cell
  // so the preedit text and candidate window appear inline instead of at the frame bottom.
  const { setCursorPosition } = useCursor();
  const slashSuggestions = activeMatches.length > 0 && value.startsWith('/') && !activeReference(value);
  const slashWindow = commandSuggestionWindow(activeMatches.length, selectedIndex, terminalRows);
  const suggestionRows = slashSuggestions ? slashWindow.end - slashWindow.start : activeMatches.length > 0
    ? 1 + Math.min(MAX_VISIBLE, activeMatches.length - startIndex) + (activeMatches.length > MAX_VISIBLE ? 1 : 0)
    : 0;

  if (isActive && frameHeight > 0 && !isThinking && !historySearch.state) {
    const { line, col, totalLines } = locateCursor(value, cursorOffset, inputWidth);
    // 输入行之下：底部边框 + 候选列表 + 外部提示（如 Ctrl-C 提示）
    const rowsBelow = 1 + suggestionRows + rowsBelowInput;
    const lastInputLine = frameHeight - 1 - rowsBelow;
    const y = lastInputLine - (totalLines - 1) + line;
    setCursorPosition({ x: 3 + col, y: Math.max(0, y) });
  } else {
    setCursorPosition(undefined);
  }

  if (historySearch.state) return <HistorySearchDialog {...historySearch.state} />;

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box>
        <Text color={cliColors.muted}>{rule}</Text>
      </Box>     
      <Box>
        <Box marginRight={1}>
          <Text bold color={isWaiting ? cliColors.accent : cliColors.muted}>{cliSymbols.selection + ' '}</Text>
        </Box>
        <Box width={inputWidth}>{renderedContent}</Box>
      </Box>
      <Box>
        <Text color={cliColors.muted}>{rule}</Text>
      </Box>

      {/* Suggestions List - Interactive & Scrolling */}
      {slashSuggestions && <PromptInputFooterSuggestions items={activeMatches} selected={selectedIndex} columns={terminalColumns} rows={terminalRows} />}
      {!slashSuggestions && activeMatches.length > 0 && (
        <Box flexDirection="column" marginTop={1} paddingLeft={2}>
          {activeMatches.slice(startIndex, startIndex + MAX_VISIBLE).map((cmd, relativeIndex) => {
            const absoluteIndex = startIndex + relativeIndex;
            const isSelected = absoluteIndex === selectedIndex;
            return (
              <Box key={cmd.name} backgroundColor={isSelected ? cliColors.selection : undefined} paddingX={1}>
                <Box width={typeof cmd.path === 'string' ? Math.max(8, Math.min(terminalColumns - 14, 60)) : Math.min(22, Math.max(16, terminalColumns - 10))} flexShrink={0}>
                  <Text wrap="truncate-end" color={isSelected ? cliColors.onAccent : cliColors.muted} bold={isSelected}>
                    {selectionMarker(isSelected)}
                    {cmd.name}
                  </Text>
                </Box>
                <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end" color={isSelected ? cliColors.onAccent : undefined} dimColor={!isSelected}>{cmd.desc}</Text></Box>
              </Box>
            );
          })}
          {activeMatches.length > MAX_VISIBLE && (
            <Box paddingLeft={1} marginTop={0}>
              <Text dimColor>
                {startIndex > 0 ? ' ↑ ' : '   '}
                Showing {startIndex + 1}-{Math.min(startIndex + MAX_VISIBLE, activeMatches.length)} of {activeMatches.length}
                {startIndex + MAX_VISIBLE < activeMatches.length ? ' ↓ ' : '   '}
              </Text>
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}

/** 与 Ink <Text> 相同的换行方式，用于计算光标的行/列 */
function wrapToWidth(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const segment of text.split('\n')) {
    lines.push(...wrapAnsiNpm(segment, width, { hard: false, trim: false, wordWrap: true }).split('\n'));
  }
  return lines.length > 0 ? lines : [''];
}

function locateCursor(value: string, cursorOffset: number, width: number) {
  const before = value.slice(0, Math.max(0, Math.min(cursorOffset, value.length)));
  const lines = wrapToWidth(before, width);
  let line = lines.length - 1;
  let col = stringWidth(lines[line] ?? '');
  // 光标格本身也要占位：正好写满一行时落到下一行行首
  if (col >= width) {
    line += 1;
    col = 0;
  }
  const totalLines = Math.max(wrapToWidth(value, width).length, 1);
  return { line, col, totalLines };
}


/** Map terminal-wrapped and explicit lines back to UTF-16 input offsets. */
export function verticalOffset(value: string, offset: number, width: number, delta: -1 | 1): number | undefined {
  const rows: Array<{ start: number; text: string }> = [];
  let start = 0;
  for (const logical of value.split('\n')) {
    const wrapped = wrapToWidth(logical, width);
    const segments = wrapped.join('') === logical ? wrapped : [logical];
    for (const text of segments) { rows.push({ start, text }); start += text.length; }
    start++; // explicit newline, if present
  }
  let row = 0;
  for (let i = 1; i < rows.length && rows[i].start <= offset; i++) row = i;
  const target = rows[row + delta];
  if (!target) return;
  const column = stringWidth(rows[row].text.slice(0, offset - rows[row].start));
  let pos = 0, cells = 0;
  for (const char of target.text) {
    const w = stringWidth(char);
    if (cells + w > column) break;
    pos += char.length; cells += w;
  }
  return target.start + pos;
}
