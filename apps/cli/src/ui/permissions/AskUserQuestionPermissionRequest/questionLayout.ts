import { cursorWidth } from '../../../utils/input/cursorWidth.js'
import { sanitizeTerminalText } from '../../conversation/ToolCallDisplay.js'

/** Private terminal UI adapter: preserve graphemes and never render model
 * controls or bidirectional overrides as active terminal sequences. */
export const safeQuestionText = (value: string) =>
  sanitizeTerminalText(value).replace(/[\u202a-\u202e\u2066-\u2069]/g, '')

export function truncateToWidth(text: string, width: number, ellipsis = '…'): string {
  const limit = Math.max(0, Math.floor(width))
  if (cursorWidth(text) <= limit) return text
  if (!limit || cursorWidth(ellipsis) > limit) return ''
  let result = ''
  let used = 0
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    const cells = cursorWidth(segment)
    if (used + cells + cursorWidth(ellipsis) > limit) break
    result += segment
    used += cells
  }
  return result + ellipsis
}
