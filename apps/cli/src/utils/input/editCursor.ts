import { Cursor, getLastKill, pushToKillRing, recordYank, resetKillAccumulation, resetYankState, updateYankLength, yankPop } from './Cursor.js'

/** Shared subset of reference useTextInput key dispatch. The host owns
 * Enter, history, modal dismissal and completion. */
export type CursorKey = { ctrl?: boolean; meta?: boolean; shift?: boolean; leftArrow?: boolean; rightArrow?: boolean; backspace?: boolean; delete?: boolean; home?: boolean; end?: boolean; pageUp?: boolean; pageDown?: boolean };
export function editCursor(cursor: Cursor, input: string, key: CursorKey, options: { multiline?: boolean; killRing?: boolean; maxLength?: number } = {}): Cursor | undefined {
  const kill = (part: { cursor: Cursor; killed: string }, direction: 'prepend' | 'append') => {
    if (options.killRing) pushToKillRing(part.killed, direction)
    return part.cursor
  }
  const killing = !!(key.ctrl && ['k','u','w'].includes(input) || (key.ctrl || key.meta) && key.backspace)
  const yanking = !!((key.ctrl || key.meta) && input === 'y')
  if (options.killRing && !killing) resetKillAccumulation()
  if (options.killRing && !yanking) resetYankState()
  if (key.leftArrow) return key.ctrl || key.meta ? cursor.prevWord() : cursor.left()
  if (key.rightArrow) return key.ctrl || key.meta ? cursor.nextWord() : cursor.right()
  if (key.home || key.pageUp) return cursor.startOfLine()
  if (key.end || key.pageDown) return cursor.endOfLine()
  // Stock Ink reports raw DEL (backspace) as key.delete on several terminals.
  // Ctrl+D is the unambiguous forward-delete key.
  if (key.backspace || key.delete) return key.ctrl || key.meta ? kill(cursor.deleteWordBefore(), 'prepend') : cursor.deleteTokenBefore() ?? cursor.backspace()
  if (key.ctrl) {
    switch (input) {
      case 'a': return cursor.startOfLine()
      case 'e': return cursor.endOfLine()
      case 'b': return cursor.left()
      case 'f': return cursor.right()
      case 'h': return cursor.deleteTokenBefore() ?? cursor.backspace()
      case 'd': return cursor.del()
      case 'k': return kill(cursor.deleteToLineEnd(), 'append')
      case 'u': return kill(cursor.deleteToLineStart(), 'prepend')
      case 'w': return kill(cursor.deleteWordBefore(), 'prepend')
      case 'y': {
        if (!options.killRing) return cursor
        const text = getLastKill()
        if (!text) return cursor
        const next = cursor.insert(text)
        recordYank(cursor.offset, text.length)
        return next
      }
      default: return undefined
    }
  }
  if (key.meta) {
    if (input === 'b') return cursor.prevWord()
    if (input === 'f') return cursor.nextWord()
    if (input === 'd') return cursor.deleteWordAfter()
    if (input === 'y' && options.killRing) {
      const item = yankPop()
      if (!item || item.start + item.length > cursor.text.length) return cursor
      const next = Cursor.fromText(cursor.text, cursor.columns, item.start).modifyText(Cursor.fromText(cursor.text, cursor.columns, item.start + item.length), item.text)
      updateYankLength(item.text.length)
      return next
    }
    return undefined
  }
  if (!input || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(input) || (!options.multiline && /[\r\n]/.test(input))) return undefined
  if (options.maxLength !== undefined && cursor.text.length + input.length > options.maxLength) return cursor
  return cursor.insert(input)
}
