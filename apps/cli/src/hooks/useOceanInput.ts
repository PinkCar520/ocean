import { useState, useRef, useLayoutEffect, type MutableRefObject } from 'react';
import { useInput } from 'ink';
import { Cursor, clearKillRing } from '../utils/input/Cursor.js';
import { editCursor } from '../utils/input/editCursor.js';

export type OceanInputHandler = Parameters<typeof useInput>[0];

interface UseOceanInputProps {
  inputRouter?: MutableRefObject<OceanInputHandler | null>;
  initialValue?: string;
  columns?: number;
  multiline?: boolean;
  killRing?: boolean;
  onEnter?: (value: string, offset: number) => boolean | void; // Return true to keep value (completion)
  onTab?: (value: string, offset: number) => string | void; // Return new value if completed
  onUp?: (value: string, offset: number) => void;
  onDown?: (value: string, offset: number) => void;
  onKey?: (input: string, key: Parameters<OceanInputHandler>[1], value: string, offset: number) => boolean;
  onChange?: (value: string) => void;
  onEmptyCtrlD?: () => void;
  isActive?: boolean;
}

/**
 * Custom Input Engine - Inspired by Claude Code
 * Manages text state, cursor position, and keyboard events manually.
 * Fixed: Proper Unicode/Chinese character support and stable cursor tracking.
 */
export function useOceanInput({ initialValue = '', columns = 80, multiline = true, killRing = true, onEnter, onTab, onUp, onDown, onChange, onKey, onEmptyCtrlD, isActive = true, inputRouter }: UseOceanInputProps) {
  const [value, renderValue] = useState(initialValue);
  const [cursorOffset, renderCursorOffset] = useState(initialValue.length);
  const valueRef = useRef(value);
  const cursorRef = useRef(cursorOffset);
  const pendingInput = useRef<string | null>(null);

  // Native key events may arrive before React effects or rendering complete.
  // Refs are the synchronous input model; state is only its rendered projection.
  const setValue = (next: string) => {
    if (valueRef.current === next) return;
    valueRef.current = next;
    onChange?.(next);
    renderValue(next);
  };
  const setCursorOffset = (next: number) => {
    const safe = Cursor.fromText(valueRef.current, columns, next).offset;
    cursorRef.current = safe;
    renderCursorOffset(safe);
  };

  const handleInput: OceanInputHandler = (input, key) => {
    if (!isActive) return;
    // Skip if processing a pending batch
    if (pendingInput.current !== null) return;
    if (onKey?.(input, key, valueRef.current, cursorRef.current)) return;
    const cursor = Cursor.fromText(valueRef.current, columns, cursorRef.current);
    const apply = (next: Cursor) => { setValue(next.text); setCursorOffset(next.offset); };
    if (key.upArrow || (key.ctrl && input === 'p')) { onUp?.(cursor.text, cursor.offset); return; }
    if (key.downArrow || (key.ctrl && input === 'n')) { onDown?.(cursor.text, cursor.offset); return; }
    if (key.return && (key.shift || key.meta)) { if (multiline) apply(cursor.insert('\n')); return; }
    if (key.return) {
      if (!onEnter?.(cursor.text, cursor.offset)) { setValue(''); setCursorOffset(0); }
      return;
    }
    if (key.tab) {
      if (!key.shift) {
        const completed = onTab?.(cursor.text, cursor.offset);
        if (completed !== undefined) { setValue(completed); setCursorOffset(completed.length); }
      }
      return;
    }
    if (key.escape) return;
    if (key.ctrl && input === 'd' && !cursor.text) { onEmptyCtrlD?.(); return; }
    const next = editCursor(cursor, input, key, { multiline, killRing });
    if (next) apply(next);
  };
  useLayoutEffect(() => {
    if (!inputRouter) return;
    inputRouter.current = handleInput;
    return () => { if (inputRouter.current === handleInput) inputRouter.current = null; };
  }, [inputRouter, handleInput]);
  useInput(handleInput, { isActive: isActive && !inputRouter });
  useLayoutEffect(() => killRing ? () => clearKillRing() : undefined, [killRing]);

  return {
    value,
    cursorOffset,
    setValue,
    setCursorOffset,
  };
}
