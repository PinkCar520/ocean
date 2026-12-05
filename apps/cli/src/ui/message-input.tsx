import { cliSymbols, selectionMarker, terminalRule } from './design/symbols.js';
import { cliColors } from './design/tokens.js';
import React, { useMemo, useState, useEffect, useRef } from 'react';
import { Box, Text, useStdout } from 'ink';
import { Cursor } from '../utils/input/Cursor.js';
import { editCursor } from '../utils/input/editCursor.js';
import { CursorText } from './input/CursorText.js';
import { useOceanInput, type OceanInputHandler } from '../hooks/useOceanInput.js';
import { resolveCommandEnter } from './command-enter.js';
import { PromptInputFooterSuggestions } from './PromptInputFooterSuggestions.js';
import { useArrowKeyHistory } from '../hooks/useArrowKeyHistory.js';
import { useHistorySearch } from '../hooks/useHistorySearch.js';
import { HistorySearchDialog } from './HistorySearchDialog.js';

import { rankExtraReferences, type ReferenceExtra } from './referenceExtras.js';

type InputSuggestion = { name: string; desc: string; path?: string };

interface MessageInputProps {
  isWaiting: boolean;
  isThinking: boolean;
  onSubmit: (input: string) => void;
  onEmptyCtrlD?: () => void;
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
  listReferenceExtras?: () => Promise<ReferenceExtra[]>;
  skillCommands?: readonly { name: string; desc: string }[];
}

import { COMMANDS } from './slashCommands.js';
import { activeReference, completeReferenceAt, formatReference, rankReferences } from './contextReferences.js';
import { findMidInputSlashCommand, replaceCompletionToken } from './typeaheadTokens.js';


export function MessageInput({
  isWaiting,
  isThinking,
  onSubmit,
  onEmptyCtrlD,
  history = [],
  loadHistory,
  loadSearchHistory,
  isActive = true,
  inputRouter,
  listReferenceFiles,
  listReferenceExtras,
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
  const extraReferencesRef = useRef<ReferenceExtra[]>([]);
  const [extraReferences, renderExtraReferences] = useState<ReferenceExtra[]>([]);
  const setExtraReferences = (items: ReferenceExtra[]) => { extraReferencesRef.current = items; renderExtraReferences(items); };
  // Real filtered suggestions logic
  const getMatches = (val: string, offset: number): InputSuggestion[] => {
    if (historyNav.isActive() || searchRecall.current) return [];
    const reference = activeReference(val, offset);
    if (reference) {
      const files = rankReferences(referenceFilesRef.current, reference.query).map(path => ({ name: formatReference(path), desc: path.endsWith('/') ? 'Directory' : 'File', path }));
      const extras = rankExtraReferences(extraReferencesRef.current, reference.query).map(item => ({ name: formatReference(item.path), desc: item.description, path: item.path }));
      return [...files, ...extras.filter(item => !files.some(file => file.path === item.path))];
    }
    const midCommand = findMidInputSlashCommand(val, offset);
    if (!midCommand && (!val.startsWith('/') || val.includes(' ') || offset !== val.length)) return [];
    const search = (midCommand ? '/' + midCommand.partialCommand : val).toLowerCase();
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
    columns: inputWidth,
    onEmptyCtrlD,
    inputRouter,
    onChange: resetSelection,
    onKey: (input, key) => {
      const search = historySearch.current();
      if (search) {
        if (key.escape || (key.ctrl && input === 'c')) historySearch.cancel();
        else if (key.return) {
          const match = historySearch.accept();
          if (match !== undefined) { historyNav.reset(); searchRecall.current = true; setValue(match); setCursorOffset(match.length); }
        } else if (key.upArrow || (key.ctrl && input === 'p')) historySearch.move(-1);
        else if (key.downArrow || (key.ctrl && ['r', 'n'].includes(input))) historySearch.move(1);
        else if (!key.tab) {
          const next = editCursor(Cursor.fromText(search.query, Math.max(2, terminalColumns - 17), search.offset), input, key, { maxLength: 4096 });
          if (next) historySearch.query(next.text, next.offset);
        }
        return true;
      }
      if (isWaiting && key.ctrl && input === 'r') { historySearch.open(); return true; }
      return false;
    },
    onEnter: (val, offset) => {
      if (!isWaiting) return true;
      const matches = getMatches(val, offset);
      const selected = matches[selectionRef.current.index] ?? matches[0];
      if (activeReference(val, offset) && selected && typeof selected.path === 'string') {
        const completed = completeReferenceAt(val, selected.path, offset);
        setValue(completed.value); setCursorOffset(completed.cursorOffset);
        return true;
      }
      const midCommand = findMidInputSlashCommand(val, offset);
      if (midCommand && selected) {
        const completed = replaceCompletionToken(val, midCommand, selected.name);
        setValue(completed.value); setCursorOffset(completed.cursorOffset);
        return true;
      }
      const action = resolveCommandEnter(val, matches, selectionRef.current.index);
      if (action.value.trim()) {
        historyNav.reset();
        searchRecall.current = false;
        onSubmit(action.value);
      }
    },
    onTab: (val, offset) => {
      const ms = getMatches(val, offset);
      if (ms.length > 0) {
        const selected = ms[selectionRef.current.index] || ms[0];
        const midCommand = findMidInputSlashCommand(val, offset);
        if (typeof selected.path === 'string' || midCommand) {
          const completed = typeof selected.path === 'string'
            ? completeReferenceAt(val, selected.path, offset)
            : replaceCompletionToken(val, midCommand!, selected.name);
          setValue(completed.value); setCursorOffset(completed.cursorOffset);
          return;
        }
        return selected.name + ' ';
      }
      return;
    },
    onUp: (currentValue, offset) => {
      const ms = getMatches(currentValue, offset);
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
      const ms = getMatches(currentValue, offset);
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

  const referenceActive = !historyNav.active && !searchRecall.current && !!activeReference(value, cursorOffset);
  useEffect(() => {
    let cancelled = false;
    setReferenceFiles([]);
    if (referenceActive && isActive && listReferenceFiles) {
      void listReferenceFiles().then(files => { if (!cancelled) setReferenceFiles(files); }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [referenceActive, isActive, listReferenceFiles]);
  useEffect(() => {
    let cancelled = false;
    setExtraReferences([]);
    if (referenceActive && isActive && listReferenceExtras) {
      void listReferenceExtras().then(items => { if (!cancelled) setExtraReferences(items); }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [referenceActive, isActive, listReferenceExtras]);
  const activeMatches = useMemo(() => getMatches(value, cursorOffset), [value, cursorOffset, referenceFiles, extraReferences, skillCommands, historyNav.active]);

  const slashSuggestions = activeMatches.length > 0 && typeof activeMatches[0]?.path !== 'string';
  const ghost = slashSuggestions && cursorOffset === value.length && activeMatches[selectedIndex]?.name.startsWith(value)
    ? activeMatches[selectedIndex].name.slice(value.length) : '';
  const firstSpace = value.indexOf(' ');
  const highlightEnd = value.startsWith('/') ? (firstSpace === -1 ? value.length : firstSpace) : 0;
  const maxLines = Math.max(1, Math.floor(terminalRows / 2) - 3);

  if (historySearch.state) return <HistorySearchDialog {...historySearch.state} active={isActive && !isThinking} />;

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box>
        <Text color={cliColors.muted}>{rule}</Text>
      </Box>     
      <Box>
        <Box marginRight={1}>
          <Text bold color={isWaiting ? cliColors.accent : cliColors.muted}>{cliSymbols.selection + ' '}</Text>
        </Box>
        <CursorText value={value} offset={cursorOffset} columns={inputWidth} active={isActive && !isThinking}
          maxLines={maxLines} ghost={ghost} highlightEnd={highlightEnd} placeholder={!isThinking ? 'Type your query or /help for commands' : undefined} />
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

/** Navigation and rendering use the same measured Unicode cell positions. */
export function verticalOffset(value: string, offset: number, width: number, delta: -1 | 1): number | undefined {
  const cursor = Cursor.fromText(value, width, offset);
  const next = delta < 0 ? cursor.up() : cursor.down();
  if (next.offset !== cursor.offset) return next.offset;
  const logical = delta < 0 ? cursor.upLogicalLine() : cursor.downLogicalLine();
  return logical.offset !== cursor.offset ? logical.offset : undefined;
}
