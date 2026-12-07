import { expect, it } from 'vitest'
import { Cursor } from './Cursor.js'
import { cursorWidth } from './cursorWidth.js'
import { editCursor } from './editCursor.js'
it('moves and deletes entire graphemes without normalizing filesystem names', () => {
  const text = '中👨‍👩‍👧‍👦e\u0301🇨🇳'
  const end = Cursor.fromText(text, 40, text.length)
  expect(end.left().offset).toBe(text.length - '🇨🇳'.length)
  expect(end.left().left().backspace().text).toBe('中e\u0301🇨🇳')
  expect(Cursor.fromText(text, 40, 1).right().offset).toBe(1 + '👨‍👩‍👧‍👦'.length)
  expect(cursorWidth(text)).toBe(7)
  expect(Cursor.fromText('e\u0301', 40, 2).text).toBe('e\u0301')
})
it('maps hard wraps, blank lines and display columns to original offsets', () => {
  const c = Cursor.fromText('ab\n\n中文\nx', 8, 7)
  expect(c.getPosition()).toEqual({ line: 3, column: 0 })
  expect(c.up().getPosition()).toEqual({ line: 2, column: 0 })
  const wrap = Cursor.fromText('abcdefghijk', 6, 8)
  expect(wrap.getPosition()).toEqual({ line: 1, column: 3 })
  expect(wrap.up().offset).toBe(3)
})
it('supports reference movement and editing shortcuts', () => {
  const cursor = Cursor.fromText('alpha beta', 40, 10)
  expect(editCursor(cursor, 'b', { meta: true })?.offset).toBe(6)
  expect(editCursor(cursor, 'a', { ctrl: true })?.offset).toBe(0)
  expect(editCursor(Cursor.fromText('a👋b', 40, 1), 'd', { ctrl: true })?.text).toBe('ab')
})


it('keeps the viewport centered on the actual cursor and preserves empty rows', () => {
  const text = Array.from({ length: 30 }, (_, i) => 'line-' + i).join('\n')
  const end = Cursor.fromText(text, 20, text.length)
  expect(end.getViewportStartLine(6)).toBe(24)
  expect(end.getViewportCharOffset(6)).toBe(text.indexOf('line-24'))
  expect(end.getViewportCharEnd(6)).toBe(text.length)
  const empty = Cursor.fromText('\n\n', 20, 1)
  expect(empty.getPosition()).toEqual({ line: 1, column: 0 })
  expect(empty.measuredText.getWrappedText()).toEqual(['', '', ''])
})
