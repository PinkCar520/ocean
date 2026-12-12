import { Cursor } from '../../../utils/input/Cursor.js'
import { editCursor, type CursorKey } from '../../../utils/input/editCursor.js'

/** Controlled text input port. The modal remains the sole keyboard owner. */
export type SelectInputEditor<T> = {
  value: T
  text: string
  offset: number
  active: boolean
  columns: number
}

/** Reuse the production Cursor implementation, not UTF-16 slicing or a
 * second text-input listener. The question response contract is bounded. */
export function editSelectInput(text: string, offset: number, columns: number, input: string, key: CursorKey): Cursor | undefined {
  if (/[\u202a-\u202e\u2066-\u2069]/u.test(input)) return undefined
  const cursor = Cursor.fromText(text, Math.max(2, columns), offset)
  return editCursor(cursor, input, key, { multiline: false, killRing: false, maxLength: 2000 })
}
