// File-level migration of the existing repository reference utils/notebook.ts.
// Host adaptations: parse already-authorized bytes, validate untrusted
// notebook data and images, and retain a bounded provider output.
// Reference redistribution rights have not been independently verified.
type TextBlockParam = { type: 'text'; text: string }
type ImageBlockParam = { type: 'image'; source: { type: 'base64'; data: string; media_type: 'image/png' | 'image/jpeg' } }
type ToolResultBlockParam = { type: 'tool_result'; tool_use_id: string; content: (TextBlockParam | ImageBlockParam)[] }
import { BASH_TOOL_NAME } from '../tools/BashTool/toolName.js'
import { imageMediaType } from './image-formats.js'
import type {
  NotebookCell,
  NotebookCellOutput,
  NotebookCellSource,
  NotebookCellSourceOutput,
  NotebookContent,
  NotebookOutputImage,
} from '../types/notebook.js'


const LARGE_OUTPUT_THRESHOLD = 10000

function isLargeOutputs(
  outputs: (NotebookCellSourceOutput | undefined)[],
): boolean {
  let size = 0
  for (const o of outputs) {
    if (!o) continue
    size += (o.text?.length ?? 0) + (o.image?.image_data.length ?? 0)
    if (size > LARGE_OUTPUT_THRESHOLD) return true
  }
  return false
}

function processOutputText(text: string | string[] | undefined): string {
  if (typeof text === 'string') return text
  if (Array.isArray(text) && text.every(value => typeof value === 'string')) return text.join('')
  return ''
}

function extractImage(
  data: Record<string, unknown>,
): NotebookOutputImage | undefined {
  for (const mediaType of ['image/png', 'image/jpeg'] as const) {
    const value = data[mediaType]
    const encoded = (typeof value === 'string' ? value : Array.isArray(value) && value.every(item => typeof item === 'string') ? value.join('') : '').replace(/\s/g, '')
    if (!encoded || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) continue
    if (imageMediaType(Buffer.from(encoded, 'base64')) !== mediaType) continue
    return { image_data: encoded, media_type: mediaType }
  }
  return undefined
}

function processOutput(output: NotebookCellOutput) {
  if (!output || typeof output !== 'object') return undefined
  switch (output.output_type) {
    case 'stream':
      return {
        output_type: output.output_type,
        text: processOutputText(output.text),
      }
    case 'execute_result':
    case 'display_data':
      return {
        output_type: output.output_type,
        text: processOutputText(output.data?.['text/plain']),
        image: output.data && extractImage(output.data),
      }
    case 'error':
      return {
        output_type: output.output_type,
        text: processOutputText(
          `${typeof output.ename === 'string' ? output.ename : ''}: ${typeof output.evalue === 'string' ? output.evalue : ''}\n${Array.isArray(output.traceback) ? output.traceback.filter(value => typeof value === 'string').join('\n') : ''}`,
        ),
      }
  }
}

function processCell(
  cell: NotebookCell,
  index: number,
  codeLanguage: string,
  includeLargeOutputs: boolean,
): NotebookCellSource {
  if (!cell || typeof cell !== 'object' || !['code', 'markdown', 'raw'].includes(cell.cell_type)) throw new Error(`Invalid notebook cell at index ${index}.`)
  const cellId = typeof cell.id === 'string' ? cell.id : `cell-${index}`
  const cellData: NotebookCellSource = {
    cellType: cell.cell_type,
    source: processOutputText(cell.source),
    execution_count:
      cell.cell_type === 'code' ? cell.execution_count || undefined : undefined,
    cell_id: cellId,
  }
  // Avoid giving text cells the code language.
  if (cell.cell_type === 'code') {
    cellData.language = codeLanguage
  }

  if (cell.cell_type === 'code' && Array.isArray(cell.outputs) && cell.outputs.length) {
    const outputs = cell.outputs.map(processOutput)
    if (!includeLargeOutputs && isLargeOutputs(outputs)) {
      cellData.outputs = [
        {
          output_type: 'stream',
          text: `Outputs are too large to include. Use ${BASH_TOOL_NAME} with: cat <notebook_path> | jq '.cells[${index}].outputs'`,
        },
      ]
    } else {
      cellData.outputs = outputs
    }
  }

  return cellData
}

function cellContentToToolResult(cell: NotebookCellSource): TextBlockParam {
  const metadata = []
  if (cell.cellType !== 'code') {
    metadata.push(`<cell_type>${cell.cellType}</cell_type>`)
  }
  if (cell.language !== 'python' && cell.cellType === 'code') {
    metadata.push(`<language>${cell.language}</language>`)
  }
  const cellContent = `<cell id="${cell.cell_id}">${metadata.join('')}${cell.source}</cell id="${cell.cell_id}">`
  return {
    text: cellContent,
    type: 'text',
  }
}

function cellOutputToToolResult(output: NotebookCellSourceOutput) {
  const outputs: (TextBlockParam | ImageBlockParam)[] = []
  if (output.text) {
    outputs.push({
      text: `\n${output.text}`,
      type: 'text',
    })
  }
  if (output.image) {
    outputs.push({
      type: 'image',
      source: {
        data: output.image.image_data,
        media_type: output.image.media_type,
        type: 'base64',
      },
    })
  }
  return outputs
}

function getToolResultFromCell(cell: NotebookCellSource) {
  const contentResult = cellContentToToolResult(cell)
  const outputResults = cell.outputs?.flatMap(output => output ? cellOutputToToolResult(output) : [])
  return [contentResult, ...(outputResults ?? [])]
}

/**
 * Reads and parses a Jupyter notebook file into processed cell data
 */
export function readNotebook(
  content: string,
  cellId?: string,
): { cells: NotebookCellSource[]; language: string } {
  let notebook: NotebookContent
  try { notebook = JSON.parse(content) as NotebookContent }
  catch { throw new Error('Notebook is not valid JSON.') }
  if (!notebook || !Array.isArray(notebook.cells)) throw new Error('Notebook must contain a cells array.')
  const language = typeof notebook.metadata?.language_info?.name === 'string' ? notebook.metadata.language_info.name : 'python'
  if (cellId) {
    const cell = notebook.cells.find(c => c && c.id === cellId)
    if (!cell) {
      throw new Error(`Cell with ID "${cellId}" not found in notebook`)
    }
    return { cells: [processCell(cell, notebook.cells.indexOf(cell), language, true)], language }
  }
  return { cells: notebook.cells.map((cell, index) => processCell(cell, index, language, false)), language }
}

/**
 * Maps notebook cell data to tool result block parameters with sophisticated text block merging
 */
export function mapNotebookCellsToToolResult(
  data: NotebookCellSource[],
  toolUseID: string,
): ToolResultBlockParam {
  const allResults = data.flatMap(getToolResultFromCell)

  // Merge adjacent text blocks
  return {
    tool_use_id: toolUseID,
    type: 'tool_result' as const,
    content: allResults.reduce<(TextBlockParam | ImageBlockParam)[]>(
      (acc, curr) => {
        if (acc.length === 0) return [curr]

        const prev = acc[acc.length - 1]
        if (prev && prev.type === 'text' && curr.type === 'text') {
          // Merge the text blocks
          prev.text += '\n' + curr.text
          return acc
        }

        acc.push(curr)
        return acc
      },
      [],
    ),
  }
}

export function parseCellId(cellId: string): number | undefined {
  const match = cellId.match(/^cell-(\d+)$/)
  if (match && match[1]) {
    const index = parseInt(match[1], 10)
    return isNaN(index) ? undefined : index
  }
  return undefined
}

/** Ocean Host boundary: retain the global text budget after reference block
 * mapping, and project the validated image blocks to the provider-neutral DTO. */
export function readNotebookForHost(raw: string, maxChars: number) {
  const { cells, language } = readNotebook(raw)
  const { content } = mapNotebookCellsToToolResult(cells, '')
  const parts: ({ type: 'text'; text: string } | { type: 'image'; mediaType: string; base64: string })[] = []
  let remaining = maxChars
  let truncated = false
  for (const block of content) {
    if (block.type === 'image') {
      parts.push({ type: 'image', mediaType: block.source.media_type, base64: block.source.data })
      continue
    }
    let text = block.text.slice(0, remaining)
    if (text.length < block.text.length) {
      truncated = true
      if (text.length && /[\uD800-\uDBFF]/.test(text[text.length - 1]!)) text = text.slice(0, -1)
    }
    remaining -= text.length
    if (text) parts.push({ type: 'text', text })
  }
  if (truncated) parts.push({ type: 'text', text: '\n[Notebook text truncated.]' })
  return { kind: 'notebook' as const, cellCount: cells.length, language, parts, truncated }
}
