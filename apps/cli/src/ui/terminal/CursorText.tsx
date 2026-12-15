import React, { useContext } from 'react';
import { useDeclaredCursor, NativeCaretContext } from './DeclaredCursor.js';
import { Box, Text } from 'ink';
import { Cursor } from '../../utils/input/Cursor.js';
import { firstGrapheme, getGraphemeSegmenter } from '../../utils/input/intl.js';
import { cursorWidth } from '../../utils/input/cursorWidth.js';
import { cliColors } from '../design/tokens.js';

export function CursorText({ value, offset, columns, active, maxLines, ghost = '', placeholder, highlightEnd = 0 }: {
  value: string; offset: number; columns: number; active: boolean; maxLines?: number;
  ghost?: string; placeholder?: string; highlightEnd?: number;
}) {
  const cursor = Cursor.fromText(value, Math.max(2, columns), offset);
  const { line, column } = cursor.getPosition();
  const start = cursor.getViewportStartLine(maxLines);
  const lines = cursor.measuredText.getWrappedLines();
  const visible = lines.slice(start, maxLines && maxLines > 0 ? start + maxLines : undefined);
  const nativeVisible = useContext(NativeCaretContext);
  const ref = useDeclaredCursor({ line: line - start, column, active });
  const drawCaret = active && !nativeVisible;
  const caret = (text: string) => <Text color={cliColors.onAccent} backgroundColor={cliColors.selection} inverse={cliColors.monochrome}>{text}</Text>;
  if (!value && placeholder) return <Box ref={ref} width={columns}><Text>{drawCaret ? caret(' ') : ' '}<Text dimColor>{' ' + placeholder}</Text></Text></Box>;
  return <Box ref={ref} width={columns} flexDirection="column">
    {visible.map((row, index) => {
      const current = index + start === line;
      const segments: React.ReactNode[] = [];
      let found = false;
      for (const { segment, index: local } of getGraphemeSegmenter().segment(row.text)) {
        const absolute = row.startOffset + local;
        const selected = drawCaret && current && absolute === cursor.offset;
        if (selected) found = true;
        segments.push(<Text key={absolute} color={selected ? cliColors.onAccent : absolute < highlightEnd ? cliColors.accent : cliColors.foreground}
          backgroundColor={selected ? cliColors.selection : undefined} inverse={selected && cliColors.monochrome}>{segment}</Text>);
      }
      if (current && !found && active) {
        const suffix = cursor.isAtEnd() ? ghost : '';
        const first = firstGrapheme(suffix);
        segments.push(<React.Fragment key="cursor">{drawCaret ? caret(first || ' ') : <Text>{first || ' '}</Text>}</React.Fragment>);
        if (first) {
          let remaining = Math.max(0, columns - column - cursorWidth(first));
          let rest = '';
          for (const { segment } of getGraphemeSegmenter().segment(suffix.slice(first.length))) {
            const cells = cursorWidth(segment);
            if (cells > remaining) break;
            rest += segment; remaining -= cells;
          }
          if (rest) segments.push(<Text key="ghost" color={cliColors.muted} italic>{rest}</Text>);
        }
      }
      return <Text key={row.startOffset + ':' + index} wrap="truncate-end">{segments.length ? segments : ' '}</Text>;
    })}
  </Box>;
}
