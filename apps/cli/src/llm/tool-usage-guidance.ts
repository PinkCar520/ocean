import { getSimplePrompt } from '../tools/BashTool/prompt.js'
import { renderPromptTemplate, LINE_FORMAT_INSTRUCTION, OFFSET_INSTRUCTION_TARGETED } from '../tools/FileReadTool/prompt.js'
import { getDescription as grepDescription } from '../tools/GrepTool/prompt.js'
import { DESCRIPTION as globDescription } from '../tools/GlobTool/prompt.js'
import { getEditToolDescription } from '../tools/FileEditTool/prompt.js'
import { getWriteToolDescription } from '../tools/FileWriteTool/prompt.js'

/** Provider catalog adapter for the migrated prompt modules.
 * Actual input schemas and the authorization runtime remain authoritative.
 */
export function toolUsageGuidance(
  hostName: string,
  exposedName: (hostId: string) => string | undefined,
): string {
  switch (hostName) {
    case 'bash': return getSimplePrompt(exposedName)
    case 'file_read': return renderPromptTemplate(LINE_FORMAT_INSTRUCTION, '', OFFSET_INSTRUCTION_TARGETED)
    case 'grep': return grepDescription(exposedName('delegate_task'))
    case 'glob': return globDescription
    case 'file_edit': return getEditToolDescription()
    case 'file_write': return getWriteToolDescription()
    default: return ''
  }
}
