import { describe, expect, it } from 'vitest'
import { editSelectInput } from './input-editor.js'

describe('shared selection editor', () => {
  it('inserts at the cursor and removes a full grapheme', () => {
    const inserted = editSelectInput('甲乙', 1, 40, '中', {})
    expect(inserted?.text).toBe('甲中乙')
    expect(inserted?.offset).toBe(2)
    const emoji = '👨‍👩‍👧‍👦'
    expect(editSelectInput(emoji + 'x', emoji.length, 40, '', { backspace: true })?.text).toBe('x')
  })
  it('preserves the response size and prevents terminal controls', () => {
    expect(editSelectInput('a'.repeat(2000), 2000, 40, 'b', {})?.text.length).toBe(2000)
    expect(editSelectInput('', 0, 40, '\x1b[31m', {})).toBeUndefined()
    expect(editSelectInput('', 0, 40, '\u202e', {})).toBeUndefined()
    expect(editSelectInput('', 0, 40, '\n', {})).toBeUndefined()
  })
})
