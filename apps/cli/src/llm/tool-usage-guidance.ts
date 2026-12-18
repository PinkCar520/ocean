import { getSimplePrompt } from '@ocean/local-tools/tools/BashTool/prompt.js'
import { renderPromptTemplate, LINE_FORMAT_INSTRUCTION, OFFSET_INSTRUCTION_TARGETED } from '@ocean/local-tools/tools/FileReadTool/prompt.js'
import { getDescription as grepDescription } from '@ocean/local-tools/tools/GrepTool/prompt.js'
import { DESCRIPTION as globDescription } from '@ocean/local-tools/tools/GlobTool/prompt.js'
import { getEditToolDescription } from '@ocean/local-tools/tools/FileEditTool/prompt.js'
import { getWriteToolDescription } from '@ocean/local-tools/tools/FileWriteTool/prompt.js'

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
