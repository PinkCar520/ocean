// Reference migration of restored-src/src/tools/FileReadTool/FileReadTool.ts.
// The Ocean Host owns path authorization, descriptor opening, durable tool
// receipts and the SDK projection. This is the only Read execution module.
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod/v4'
import { hasBinaryExtension } from '../../constants/files.js'
import { memoryFreshnessNote } from '../../memdir/memoryAge.js'
import { projectMemoryFilePath } from '../../utils/project-context.js'
import { PDF_MAX_PAGES_PER_READ } from '../../constants/apiLimits.js'
import type { ToolContext, ToolResult } from '../../host.js'
import { createUIKit } from '@ocean/contracts'
import { SecurityEngine } from '../../utils/security.js'
import { createReadFileStateScope, type ReadFileStateFor } from '../../utils/fileStateScope.js'
import type { FileStateCache } from '../../utils/fileStateCache.js'
import { readFileInRange, FileTooLargeError } from '../../utils/readFileInRange.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { semanticNumber } from '../../utils/semanticNumber.js'
import { formatFileSize } from '../../utils/format.js'
import { resizeImageForHost, createImageMetadataText, compressImageBufferWithTokenLimit, type ImageDimensions } from '../../utils/imageResizer.js'
import { getImageProcessor } from './imageProcessor.js'
import { imageMediaType } from '../../utils/image-formats.js'
import { readNotebookForHost } from '../../utils/notebook.js'
import { notebookDigest, type NotebookSnapshots } from '../../utils/notebook-snapshots.js'
import { readPDFPagesForHost } from '../../utils/pdf.js'
import { isPDFExtension } from '../../utils/pdfUtils.js'
import { getDefaultFileReadingLimits, validateContentTokens } from './limits.js'
import { MAX_LINES_TO_READ, renderPromptTemplate, LINE_FORMAT_INSTRUCTION, OFFSET_INSTRUCTION_TARGETED } from './prompt.js'

const MAX_READ_BYTES = 2 * 1024 * 1024
const MAX_READ_CHARS = 100_000
const MAX_IMAGE_INPUT_BYTES = 20 * 1024 * 1024

// Device files that would hang the process: infinite output or blocking input.
// Checked by path only (no I/O). Safe devices like /dev/null are intentionally omitted.
const BLOCKED_DEVICE_PATHS = new Set([
  // Infinite output — never reach EOF
  '/dev/zero',
  '/dev/random',
  '/dev/urandom',
  '/dev/full',
  // Blocks waiting for input
  '/dev/stdin',
  '/dev/tty',
  '/dev/console',
  // Nonsensical to read
  '/dev/stdout',
  '/dev/stderr',
  // fd aliases for stdin/stdout/stderr
  '/dev/fd/0',
  '/dev/fd/1',
  '/dev/fd/2',
])

function isBlockedDevicePath(filePath: string): boolean {
  if (BLOCKED_DEVICE_PATHS.has(filePath)) return true
  // /proc/self/fd/0-2 and /proc/<pid>/fd/0-2 are Linux aliases for stdio
  if (
    filePath.startsWith('/proc/') &&
    (filePath.endsWith('/fd/0') ||
      filePath.endsWith('/fd/1') ||
      filePath.endsWith('/fd/2'))
  )
    return true
  return false
}

// File read listeners - allows other services to be notified when files are read
type FileReadListener = (filePath: string, content: string) => void
const fileReadListeners: FileReadListener[] = []

export function registerFileReadListener(
  listener: FileReadListener,
): () => void {
  fileReadListeners.push(listener)
  return () => {
    const i = fileReadListeners.indexOf(listener)
    if (i >= 0) fileReadListeners.splice(i, 1)
  }
}

// Common image extensions
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])

const inputSchema = lazySchema(() =>
  z.strictObject({
    path: z.string().describe('Absolute or relative path to the file'),
    offset: semanticNumber(z.number().int().nonnegative().max(1_000_000).optional()).describe(
      'The line number to start reading from. Only provide if the file is too large to read at once',
    ),
    limit: semanticNumber(z.number().int().positive().max(MAX_LINES_TO_READ).optional()).describe(
      'The number of lines to read. Only provide if the file is too large to read at once.',
    ),
    pages: z
      .string()
      .max(32)
      .optional()
      .describe(
        `Page range for PDF files (e.g., "1-5", "3", "10-20"). Only applicable to PDF files. Maximum ${PDF_MAX_PAGES_PER_READ} pages per request.`,
      ),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

export type Input = z.infer<InputSchema>

type ImageResult = {
  type: 'image'
  file: {
    base64: string
    type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
    originalSize: number
    dimensions?: ImageDimensions
  }
}
function createImageResponse(
  buffer: Buffer,
  mediaType: string,
  originalSize: number,
  dimensions?: ImageDimensions,
): ImageResult {
  return {
    type: 'image',
    file: {
      base64: buffer.toString('base64'),
      type: mediaType as ImageResult['file']['type'],
      originalSize,
      dimensions,
    },
  }
}


type Output =
  | { type: 'text'; file: { filePath: string; content: string; numLines: number; startLine: number; totalLines: number; truncated: boolean; memoryFreshness?: string } }
  | ImageResult
  | { type: 'notebook'; file: ReturnType<typeof readNotebookForHost> }
  | { type: 'parts'; file: Awaited<ReturnType<typeof readPDFPagesForHost>> }

async function readBoundedBytes(handle: FileHandle, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  const info = await handle.stat()
  if (info.size > maxBytes) throw new Error(`File exceeds the ${maxBytes / 1024 / 1024} MB read limit; split or narrow the file before reading.`)
  const buffer = Buffer.alloc(maxBytes + 1)
  let used = 0
  while (used < buffer.length) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used)
    if (!bytesRead) break
    used += bytesRead
  }
  if (used > maxBytes) throw new Error(`File exceeds the ${maxBytes / 1024 / 1024} MB read limit; split or narrow the file before reading.`)
  return buffer.subarray(0, used)
}

/** Reference single-read image path: standard resize, then token-budget
 * compression from the same buffer. No unchecked raw fallback. */
export async function readImageWithTokenBudget(imageBuffer: Buffer, maxTokens = getDefaultFileReadingLimits().maxTokens, signal?: AbortSignal): Promise<ImageResult> {
  const originalSize = imageBuffer.length
  const resized = await resizeImageForHost(imageBuffer, signal)
  const result = createImageResponse(resized.buffer, resized.mediaType, originalSize, resized.dimensions)
  if (Math.ceil(result.file.base64.length * 0.125) <= maxTokens) return result
  const compressed = await compressImageBufferWithTokenLimit(resized.buffer, maxTokens, resized.mediaType)
  signal?.throwIfAborted()
  const buffer = Buffer.from(compressed.base64, 'base64')
  const mediaType = imageMediaType(buffer)
  if (!mediaType || Math.ceil(compressed.base64.length * 0.125) > maxTokens) throw new Error('Image exceeds Read token budget; use a smaller image.')
  const sharp = await getImageProcessor()
  const meta = await sharp(buffer).metadata()
  if (!meta.width || !meta.height || meta.width > 2000 || meta.height > 2000) throw new Error('Invalid compressed image dimensions.')
  return createImageResponse(buffer, mediaType, originalSize, { ...resized.dimensions, displayWidth: meta.width, displayHeight: meta.height })
}

/** Reference callInner dispatch, bound to the authorized open descriptor.
 * Host line positions remain zero-based until the model contract cutover. */
async function callInner(
  input: Input,
  fullFilePath: string,
  handle: FileHandle,
  readFileState: FileStateCache,
  context: ToolContext,
  snapshots?: NotebookSnapshots,
): Promise<Output> {
  const ext = path.extname(fullFilePath).toLowerCase().slice(1)
  const info = await handle.stat()
  if (!info.isFile()) throw new Error('Path is not a regular file.')
  const { maxSizeBytes, maxTokens } = getDefaultFileReadingLimits()
  const { offset = 0, limit, pages } = input
  if (pages !== undefined && !isPDFExtension(ext)) throw new Error('pages is only valid for PDFs.')

  // --- Notebook ---
  if (ext === 'ipynb') {
    if (input.offset !== undefined || limit !== undefined) throw new Error('Line ranges cannot be used with notebooks.')
    const bytes = await readBoundedBytes(handle, MAX_READ_BYTES, context.signal)
    if (bytes.includes(0)) throw new Error('Binary files cannot be read as text.')
    let decoded: string
    try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch { throw new Error('File is not valid UTF-8 text.') }
    const file = readNotebookForHost(decoded, MAX_READ_CHARS)
    validateContentTokens(file.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'), maxTokens, ext)
    context.verifyCheckpointPolicy?.()
    snapshots?.set(context.sessionId, fullFilePath, notebookDigest(bytes))
    return { type: 'notebook', file }
  }

  // --- Image (single read, no double-read) ---
  if (IMAGE_EXTENSIONS.has(ext)) {
    if (input.offset !== undefined || limit !== undefined) throw new Error('Line ranges cannot be used with images.')
    const bytes = await readBoundedBytes(handle, MAX_IMAGE_INPUT_BYTES, context.signal)
    return await readImageWithTokenBudget(bytes, maxTokens, context.signal)
  }

  // --- PDF ---
  if (isPDFExtension(ext)) {
    if (input.offset !== undefined || limit !== undefined) throw new Error('Line ranges cannot be used with PDFs; use pages.')
    return { type: 'parts', file: await readPDFPagesForHost(handle, pages, context.signal) }
  }

  // --- Text file (single async read via readFileInRange) ---
  if (hasBinaryExtension(fullFilePath)) throw new Error('Binary files cannot be read as text.')
  if (info.size > maxSizeBytes && limit === undefined) throw new FileTooLargeError(info.size, maxSizeBytes)
  const { content, lineCount, totalLines, totalBytes, mtimeMs, truncatedByBytes } =
    await readFileInRange(handle, offset, limit ?? MAX_LINES_TO_READ, MAX_READ_CHARS, context.signal, { truncateOnByteLimit: true })
  if (limit === undefined && totalBytes > maxSizeBytes) throw new FileTooLargeError(totalBytes, maxSizeBytes)
  validateContentTokens(content, maxTokens, ext)
  context.signal?.throwIfAborted()
  context.verifyCheckpointPolicy?.()
  const truncated = offset > 0 || offset + lineCount < totalLines || !!truncatedByBytes
  readFileState.set(fullFilePath, { content, timestamp: mtimeMs, offset, limit, isPartialView: truncated })
  for (const listener of fileReadListeners.slice()) listener(fullFilePath, content)
  // The reference freshness policy is limited to Host-owned project memory.
  // Never classify arbitrary user files as agent memory by basename alone.
  let memoryFreshness: string | undefined
  if (path.basename(fullFilePath) === 'notes.json') {
    try {
      if (fullFilePath === projectMemoryFilePath(context.cwd)) {
        memoryFreshness = memoryFreshnessNote(mtimeMs) || undefined
      }
    } catch { /* Missing Host memory identity is not a read permission grant. */ }
  }
  return { type: 'text', file: { filePath: fullFilePath, content, numLines: lineCount, startLine: offset, totalLines, truncated, ...(memoryFreshness && { memoryFreshness }) } }
}

/** The Host receipt is a durable Ocean contract. Project the reference
 * discriminated result at this boundary; never run a second Read executor. */
function mapToolResult(data: Output, filePath: string): ToolResult {
  const preview = (content: string) => createUIKit({ version: 2, uiType: 'file_preview', props: { path: filePath, content, status: 'success' } })
  switch (data.type) {
    case 'text': {
      const file = data.file
      return { data: { content: file.content, path: filePath, offset: file.startLine, linesRead: file.numLines, totalLines: file.totalLines, truncated: file.truncated, ...(file.memoryFreshness && { memoryFreshness: file.memoryFreshness }) }, ui: preview(file.content) }
    }
    case 'image': {
      const file = data.file
      return { data: { kind: 'image', path: filePath, mediaType: file.type, originalSize: file.originalSize, size: Buffer.from(file.base64,'base64').length, dimensions: file.dimensions, base64: file.base64 }, ui: preview(`[${file.type} image, ${file.originalSize} bytes]`) }
    }
    case 'notebook':
      return { data: { ...data.file, path: filePath }, ui: preview(`[Notebook: ${data.file.cellCount} cells]`) }
    case 'parts':
      return { data: { ...data.file, path: filePath }, ui: preview(`[PDF: pages ${data.file.firstPage}-${data.file.lastPage} of ${data.file.totalPages}]`) }
  }
}

export function createFileReadTool(notebookSnapshots?: NotebookSnapshots, notebookOnly = false, stateFor: ReadFileStateFor = createReadFileStateScope()) {
  return {
    name: 'file_read',
    description: renderPromptTemplate(LINE_FORMAT_INSTRUCTION, '', OFFSET_INSTRUCTION_TARGETED),
    inputSchema: inputSchema(),
    toModelOutput({ output }: { output: ToolResult }) {
      if (output?.data?.kind === 'notebook') {
        if (output.data.parts.length === 0) return { type: 'text' as const, value: 'Notebook contains no cells.' };
        return { type: 'content' as const, value: output.data.parts.map((part: any) => part.type === 'text'
          ? { type: 'text' as const, text: part.text }
          : { type: 'file' as const, mediaType: part.mediaType, data: { type: 'data' as const, data: part.base64 } }) };
      }
      if (output?.data?.kind === 'pdf_pages') {
        return { type: 'content' as const, value: [
          { type: 'text' as const, text: `PDF pages ${output.data.firstPage}-${output.data.lastPage} of ${output.data.totalPages}: ${output.data.path}` },
          ...output.data.parts.map((part: { mediaType: string; base64: string }) => ({ type: 'file' as const, mediaType: part.mediaType, data: { type: 'data' as const, data: part.base64 } })),
        ] };
      }
      if (output?.data?.kind === 'image') {
        return {
          type: 'content' as const,
          value: [
            { type: 'text' as const, text: output.data.dimensions ? createImageMetadataText(output.data.dimensions, output.data.path) ?? `Image: ${output.data.path}` : `Image: ${output.data.path}` },
            { type: 'file' as const, mediaType: output.data.mediaType, data: { type: 'data' as const, data: output.data.base64 } },
          ],
        };
      }
      return { type: 'json' as const, value: output as any };
    },
    async execute(input: Input, ctx: ToolContext): Promise<ToolResult> {
      let filePath = input.path
      const state = stateFor(ctx)
      try {
        ctx.signal?.throwIfAborted()
        if (isBlockedDevicePath(path.resolve(ctx.cwd, input.path))) throw new Error('Device file would block or produce infinite output.')
        const security = new SecurityEngine(ctx.cwd, ctx.getAdditionalWorkingRoots?.() ?? ctx.additionalWorkingRoots)
        try { filePath = await security.resolveReadablePath(input.path) }
        catch (error) {
          const lexical = path.resolve(await fs.realpath(ctx.cwd), input.path)
          const resolved = await security.resolvePathForPermissionCheck(input.path)
          if (!ctx.authorizeExternalRead?.(lexical, resolved)) throw error
          security.assertReadablePath(lexical)
          security.assertReadablePath(resolved)
          filePath = resolved
        }
        if (isBlockedDevicePath(filePath)) throw new Error('Device file would block or produce infinite output.')
        if (notebookOnly && (path.extname(input.path).toLowerCase() !== '.ipynb' || path.extname(filePath).toLowerCase() !== '.ipynb')) throw new Error('Notebook path must end in .ipynb.')
        ctx.verifyCheckpointPolicy?.()
        const before = await fs.lstat(filePath)
        if (!before.isFile() || before.isSymbolicLink()) throw new Error('Path is not a regular file.')
        const handle = await fs.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        try {
          const opened = await handle.stat()
          if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('File changed during open.')
          const output = await callInner(input, filePath, handle, state, ctx, notebookSnapshots)
          ctx.signal?.throwIfAborted()
          ctx.verifyCheckpointPolicy?.()
          return mapToolResult(output, filePath)
        } finally { await handle.close() }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        return { data: null, error, ui: createUIKit({ version: 2, uiType: 'file_preview', props: { path: filePath, content: '', status: 'error', error } }) }
      }
    },
  }
}

export function createNotebookReadTool(snapshots: NotebookSnapshots, stateFor: ReadFileStateFor = createReadFileStateScope()) {
  return {
    ...createFileReadTool(snapshots, true, stateFor),
    name: 'NotebookRead',
    description: 'Read a Jupyter notebook (.ipynb), including bounded cell content and outputs. Use this before NotebookEdit in the same session.',
    inputSchema: z.object({ path: z.string().min(1).max(4096).refine(value => /\.ipynb$/i.test(value), 'Notebook path must end in .ipynb.') }).strict(),
  }
}
