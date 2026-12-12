import type { ApprovalPromptInput } from '../../permissions/ApprovalPrompt.js'

// The enclosing approval prompt owns terminal input. Select hooks return
// handlers instead of registering independent listeners or fake overlays.
export type SelectInputHandler = ApprovalPromptInput
export const normalizeFullWidthDigits = (text: string) =>
  text.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
export const normalizeFullWidthSpace = (text: string) => text.replace(/\u3000/g, ' ')
