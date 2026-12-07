import { stringWidth } from '../../ui/markdown/format.js'
import { getGraphemeSegmenter } from './intl.js'

/** Cell width of an intact grapheme. Preserve CJK and handle sequences the
 * older markdown width helper does not recognize (flags, keycaps, VS16). */
export function cursorWidth(text: string): number {
  let result = 0
  for (const { segment } of getGraphemeSegmenter().segment(text)) {
    if (/^[\p{Mark}\p{Cf}\p{Cc}]+$/u.test(segment)) continue
    if (/\p{Regional_Indicator}/u.test(segment)) { result += [...segment].length > 1 ? 2 : 1; continue }
    if (/\u20e3|\uFE0F|\p{Emoji_Presentation}/u.test(segment)) { result += 2; continue }
    result += stringWidth(segment)
  }
  return result
}
