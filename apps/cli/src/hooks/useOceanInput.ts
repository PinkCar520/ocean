import { useState, useRef, useLayoutEffect, type MutableRefObject } from 'react';
import { useInput } from 'ink';

export type OceanInputHandler = Parameters<typeof useInput>[0];

interface UseOceanInputProps {
  inputRouter?: MutableRefObject<OceanInputHandler | null>;
  initialValue?: string;
  onEnter?: (value: string) => boolean | void; // Return true to keep value (completion)
  onTab?: (value: string) => string | void; // Return new value if completed
  onUp?: (value: string, offset: number) => void;
  onDown?: (value: string, offset: number) => void;
  onKey?: (input: string, key: Parameters<OceanInputHandler>[1], value: string, offset: number) => boolean;
  onChange?: (value: string) => void;
  isActive?: boolean;
}

/**
 * Custom Input Engine - Inspired by Claude Code
 * Manages text state, cursor position, and keyboard events manually.
 * Fixed: Proper Unicode/Chinese character support and stable cursor tracking.
 */
export function useOceanInput({ initialValue = '', onEnter, onTab, onUp, onDown, onChange, onKey, isActive = true, inputRouter }: UseOceanInputProps) {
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
    cursorRef.current = next;
    renderCursorOffset(next);
  };

  const handleInput: OceanInputHandler = (input, key) => {
    if (!isActive) return;
    // Skip if processing a pending batch
    if (pendingInput.current !== null) return;
    if (onKey?.(input, key, valueRef.current, cursorRef.current)) return;
    // 1. Handle Vertical Navigation (for suggestions)
    if (key.upArrow) {
      if (onUp) onUp(valueRef.current, cursorRef.current);
      return;
    }
    if (key.downArrow) {
      if (onDown) onDown(valueRef.current, cursorRef.current);
      return;
    }

    // 2. Handle Backspace / Delete
    // Ink reports the terminal Backspace (0x7f) as key.delete, so both keys
    // must delete backward or Backspace does nothing at the end of the input.
    if (key.backspace || key.delete) {
      const currentOffset = cursorRef.current;
      const currentValue = valueRef.current;
      if (currentOffset > 0) {
        // Use codePointAt for proper Unicode handling
        const prevChar = currentValue.slice(0, currentOffset);
        const deleteFrom = [...prevChar].slice(-1).join('').length;
        const newValue = currentValue.slice(0, currentOffset - deleteFrom) + currentValue.slice(currentOffset);
        setValue(newValue);
        setCursorOffset(currentOffset - deleteFrom);
      }
      return;
    }

    // 3. Handle Left/Right Arrows (Cursor Movement) - Unicode aware
    if (key.leftArrow) {
      const currentOffset = cursorRef.current;
      const currentValue = valueRef.current;
      const before = currentValue.slice(0, currentOffset);
      const chars = [...before];
      if (chars.length > 0) {
        const newOffset = currentOffset - chars.at(-1)!.length;
        setCursorOffset(newOffset);
      }
      return;
    }
    if (key.rightArrow) {
      const currentOffset = cursorRef.current;
      const currentValue = valueRef.current;
      const rest = currentValue.slice(currentOffset);
      const chars = [...rest];
      if (chars.length > 0) {
        const charLen = [...chars.slice(0, 1).join('')].length;
        const newOffset = Math.min(currentValue.length, currentOffset + charLen);
        setCursorOffset(newOffset);
      }
      return;
    }

    if (key.ctrl && (input === 'a' || input === 'e')) {
      const offset = input === 'a' ? 0 : valueRef.current.length;
      setCursorOffset(offset);
      return;
    }

    if (key.return && key.shift) {
      const offset = cursorRef.current;
      const next = valueRef.current.slice(0, offset) + '\n' + valueRef.current.slice(offset);
      setValue(next);
      setCursorOffset(offset + 1);
      return;
    }

    // 4. Handle Enter
    if (key.return) {
      const keepValue = onEnter ? onEnter(valueRef.current) : false;
      if (!keepValue) {
        setValue('');
        setCursorOffset(0);
      }
      return;
    }

    // 5. Handle Tab (Completion)
    if (key.tab && key.shift) return;
    if (key.tab) {
      if (onTab) {
        const completed = onTab(valueRef.current);
        if (completed) {
          setValue(completed);
          setCursorOffset(completed.length);
        }
      }
      return;
    }

    // 6. Handle Regular Characters - Unicode aware
    if (input && !key.ctrl && !key.meta && !key.return && !key.tab && !key.backspace && !key.delete && input.length > 0) {
      const currentOffset = cursorRef.current;
      const currentValue = valueRef.current;
      const newValue = currentValue.slice(0, currentOffset) + input + currentValue.slice(currentOffset);
      const inputLength = input.length;
      setValue(newValue);
      setCursorOffset(currentOffset + inputLength);
    }
  };
  useLayoutEffect(() => {
    if (!inputRouter) return;
    inputRouter.current = handleInput;
    return () => { if (inputRouter.current === handleInput) inputRouter.current = null; };
  }, [inputRouter, handleInput]);
  useInput(handleInput, { isActive: isActive && !inputRouter });

  return {
    value,
    cursorOffset,
    setValue,
    setCursorOffset,
  };
}
