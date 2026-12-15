import React, { useMemo } from 'react'
import { Box, Text } from 'ink'
import { cursorWidth as stringWidth } from '../../../utils/input/cursorWidth.js'
import { cliColors } from '../../design/tokens.js'
import { safeQuestionText, truncateToWidth } from './questionLayout.js'

import { useTerminalSize } from './useTerminalSize.js'

type PreviewBoxProps = {
  /** The preview content to display. Model-provided preview is rendered as inert plain multi-line text. */
  content: string
  /** Maximum number of lines to display before truncating. @default 20 */
  maxLines?: number
  /** Minimum height (in lines) for the preview box. Content will be padded if shorter. */
  minHeight?: number
  /** Minimum width for the preview box. @default 40 */
  minWidth?: number
  /** Maximum width available for this box (e.g., the container width). */
  maxWidth?: number
}

const BOX_CHARS = {
  topLeft: '┌',
  topRight: '┐',
  bottomLeft: '└',
  bottomRight: '┘',
  horizontal: '─',
  vertical: '│',
  teeLeft: '├',
  teeRight: '┤',
}

/**
 * A bordered monospace box for displaying preview content.
 * Truncates content that exceeds maxLines with an indicator.
 * The parent component should pass maxLines based on its available height budget.
 */
export function PreviewBox({
  content,
  maxLines,
  minHeight,
  minWidth = 40,
  maxWidth,
}: PreviewBoxProps): React.ReactNode {
  const { columns: terminalWidth } = useTerminalSize()
  const effectiveMaxWidth = Math.max(4, Math.min(maxWidth ?? terminalWidth - 8, terminalWidth - 8))

  // Use provided maxLines, or a reasonable default
  const effectiveMaxLines = Math.max(1, Math.floor(maxLines ?? 20))

  // Keep the reference preview geometry without activating model links or ANSI.
  const rendered = useMemo(
    () => safeQuestionText(content).replace(/\t/g, '    '),
    [content],
  )
  const contentLines = rendered.split('\n')
  const isTruncated = contentLines.length > effectiveMaxLines

  // Truncate to effectiveMaxLines
  const truncatedLines = isTruncated
    ? contentLines.slice(0, effectiveMaxLines)
    : contentLines

  // Pad content with empty lines if shorter than minHeight, but never exceed
  // the truncation limit — otherwise padding undoes the truncation
  const effectiveMinHeight = Math.min(minHeight ?? 0, effectiveMaxLines)
  const paddingNeeded = Math.max(
    0,
    effectiveMinHeight - truncatedLines.length - (isTruncated ? 1 : 0),
  )
  const lines =
    paddingNeeded > 0
      ? [...truncatedLines, ...Array<string>(paddingNeeded).fill('')]
      : truncatedLines

  // Calculate content width (max visual line width, handling unicode/emoji/CJK)
  const contentWidth = Math.max(
    minWidth,
    ...lines.map(line => stringWidth(line)),
  )
  // Add 2 for border padding, cap at the container width to prevent line wrapping
  const boxWidth = Math.min(contentWidth + 4, effectiveMaxWidth)
  const innerWidth = boxWidth - 4 // Account for borders and padding

  // Render top border
  const topBorder = `${BOX_CHARS.topLeft}${BOX_CHARS.horizontal.repeat(boxWidth - 2)}${BOX_CHARS.topRight}`

  // Render bottom border
  const bottomBorder = `${BOX_CHARS.bottomLeft}${BOX_CHARS.horizontal.repeat(boxWidth - 2)}${BOX_CHARS.bottomRight}`

  // Build the truncation separator bar (e.g. ├─── ✂ ─── 42 lines hidden ──────┤)
  const truncationBar = isTruncated
    ? (() => {
        const hiddenCount = contentLines.length - effectiveMaxLines
        const label = `${BOX_CHARS.horizontal.repeat(3)} \u2702 ${BOX_CHARS.horizontal.repeat(3)} ${hiddenCount} lines hidden `
        const fittedLabel = truncateToWidth(label, boxWidth - 2)
        const labelWidth = stringWidth(fittedLabel)
        const fillWidth = Math.max(0, boxWidth - 2 - labelWidth)
        return `${BOX_CHARS.teeLeft}${fittedLabel}${BOX_CHARS.horizontal.repeat(fillWidth)}${BOX_CHARS.teeRight}`
      })()
    : null

  return (
    <Box flexDirection="column">
      <Text dimColor>{topBorder}</Text>

      {lines.map((line, index) => {
        // Pad or truncate line to fit inner width (using visual width for unicode/emoji/CJK).
        // Measure intact graphemes in the sanitized plain-text preview.
        const lineWidth = stringWidth(line)
        const displayLine =
          lineWidth > innerWidth ? truncateToWidth(line, innerWidth, '') : line
        const padding = ' '.repeat(
          Math.max(0, innerWidth - stringWidth(displayLine)),
        )

        return (
          <Box key={index} flexDirection="row">
            <Text dimColor>{BOX_CHARS.vertical} </Text>
            <Text>{displayLine}</Text>
            <Text dimColor>
              {padding} {BOX_CHARS.vertical}
            </Text>
          </Box>
        )
      })}

      {truncationBar && <Text color={cliColors.warning}>{truncationBar}</Text>}

      <Text dimColor>{bottomBorder}</Text>
    </Box>
  )
}
