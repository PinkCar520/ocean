// Whole reference module starting point: restored-src/src/utils/pdf.ts.
// Host adaptations: authorized descriptor snapshot, private temporary files,
// bounded native subprocess execution and page images, explicit cleanup.
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readdir, readFile, stat, open, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePDFPageRange } from './pdfUtils.js'
import { imageMediaType } from './image-formats.js'
import {
  PDF_MAX_EXTRACT_SIZE,
  PDF_TARGET_RAW_SIZE,
  PDF_MAX_PAGES_PER_READ,
  IMAGE_MAX_WIDTH,
  IMAGE_MAX_HEIGHT,
  IMAGE_TARGET_RAW_SIZE,
} from '../constants/apiLimits.js'
import { formatFileSize } from './format.js'

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)
type ProcessOptions = { timeout: number; cwd: string; signal?: AbortSignal }
function execFileNoThrow(program: 'pdfinfo' | 'pdftoppm', args: string[], options: ProcessOptions): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(program, args, {
      timeout: options.timeout,
      cwd: options.cwd,
      signal: options.signal,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, LANG: 'C', LC_ALL: 'C', HOME: options.cwd },
      windowsHide: true,
    }, (error, stdout, stderr) => {
      resolve({ code: error ? typeof error.code === 'number' ? error.code : -1 : 0, stdout, stderr })
    })
  })
}

export type PDFError = {
  reason:
    | 'empty'
    | 'too_large'
    | 'password_protected'
    | 'corrupted'
    | 'unknown'
    | 'unavailable'
  message: string
}

export type PDFResult<T> =
  | { success: true; data: T }
  | { success: false; error: PDFError }

/**
 * Read a PDF file and return it as base64-encoded data.
 * @param filePath Path to the PDF file
 * @returns Result containing PDF data or a structured error
 */
export async function readPDF(filePath: string): Promise<
  PDFResult<{
    type: 'pdf'
    file: {
      filePath: string
      base64: string
      originalSize: number
    }
  }>
> {
  try {
    const stats = await stat(filePath)
    const originalSize = stats.size

    // Check if file is empty
    if (originalSize === 0) {
      return {
        success: false,
        error: { reason: 'empty', message: `PDF file is empty: ${filePath}` },
      }
    }

    // Check if PDF exceeds maximum size
    // The API has a 32MB total request limit. After base64 encoding (~33% larger),
    // a PDF must be under ~20MB raw to leave room for conversation context.
    if (originalSize > PDF_TARGET_RAW_SIZE) {
      return {
        success: false,
        error: {
          reason: 'too_large',
          message: `PDF file exceeds maximum allowed size of ${formatFileSize(PDF_TARGET_RAW_SIZE)}.`,
        },
      }
    }

    const fileBuffer = await readFile(filePath)

    // Validate PDF magic bytes — reject files that aren't actually PDFs
    // (e.g., HTML files renamed to .pdf) before they enter conversation context.
    // Once an invalid PDF document block is in the message history, every subsequent
    // API call fails with 400 "The PDF specified was not valid" and the session
    // becomes unrecoverable without /clear.
    const header = fileBuffer.subarray(0, 5).toString('ascii')
    if (!header.startsWith('%PDF-')) {
      return {
        success: false,
        error: {
          reason: 'corrupted',
          message: `File is not a valid PDF (missing %PDF- header): ${filePath}`,
        },
      }
    }

    const base64 = fileBuffer.toString('base64')

    // Note: We cannot check page count here without parsing the PDF
    // The API will enforce the 100-page limit and return an error if exceeded

    return {
      success: true,
      data: {
        type: 'pdf',
        file: {
          filePath,
          base64,
          originalSize,
        },
      },
    }
  } catch (e: unknown) {
    return {
      success: false,
      error: {
        reason: 'unknown',
        message: errorMessage(e),
      },
    }
  }
}

/**
 * Get the number of pages in a PDF file using `pdfinfo` (from poppler-utils).
 * Returns `null` if pdfinfo is not available or if the page count cannot be determined.
 */
export async function getPDFPageCount(
  filePath: string,
  directory: string,
  signal?: AbortSignal,
): Promise<number | null> {
  const { code, stdout } = await execFileNoThrow('pdfinfo', [filePath], {
    timeout: 10_000,
    cwd: directory,
    signal,
  })
  if (code !== 0) {
    return null
  }
  const match = /^Pages:\s+(\d+)/m.exec(stdout)
  if (!match) {
    return null
  }
  const count = parseInt(match[1]!, 10)
  return isNaN(count) ? null : count
}

export type PDFExtractPagesResult = {
  type: 'parts'
  file: {
    filePath: string
    originalSize: number
    count: number
    outputDir: string
  }
}

let pdftoppmAvailable: boolean | undefined

/**
 * Reset the pdftoppm availability cache. Used by tests only.
 */
export function resetPdftoppmCache(): void {
  pdftoppmAvailable = undefined
}

/**
 * Check whether the `pdftoppm` binary (from poppler-utils) is available.
 * The result is cached for the lifetime of the process.
 */
export async function isPdftoppmAvailable(directory: string, signal?: AbortSignal): Promise<boolean> {
  if (pdftoppmAvailable !== undefined) return pdftoppmAvailable
  const { code, stderr } = await execFileNoThrow('pdftoppm', ['-v'], {
    timeout: 5000,
    cwd: directory,
    signal,
  })
  // pdftoppm prints version info to stderr and exits 0 (or sometimes 99 on older versions)
  signal?.throwIfAborted()
  pdftoppmAvailable = code === 0 || /pdftoppm version/i.test(stderr)
  return pdftoppmAvailable
}

/**
 * Extract PDF pages as JPEG images using pdftoppm.
 * Produces page-01.jpg, page-02.jpg, etc. in an output directory.
 * This enables reading large PDFs and works with all API providers.
 *
 * @param filePath Path to the PDF file
 * @param options Optional page range (1-indexed, inclusive)
 */
export async function extractPDFPages(
  filePath: string,
  options: { firstPage: number; lastPage: number; directory: string; signal?: AbortSignal },
): Promise<PDFResult<PDFExtractPagesResult>> {
  try {
    const stats = await stat(filePath)
    const originalSize = stats.size

    if (originalSize === 0) {
      return {
        success: false,
        error: { reason: 'empty', message: `PDF file is empty: ${filePath}` },
      }
    }

    if (originalSize > PDF_MAX_EXTRACT_SIZE) {
      return {
        success: false,
        error: {
          reason: 'too_large',
          message: `PDF file exceeds maximum allowed size for text extraction (${formatFileSize(PDF_MAX_EXTRACT_SIZE)}).`,
        },
      }
    }

    if (!Number.isSafeInteger(options.firstPage) || !Number.isSafeInteger(options.lastPage) || options.firstPage < 1 || options.lastPage < options.firstPage || options.lastPage - options.firstPage + 1 > PDF_MAX_PAGES_PER_READ) {
      return { success: false, error: { reason: 'too_large', message: 'Read at most 20 PDF pages per call.' } }
    }
    const available = await isPdftoppmAvailable(options.directory, options.signal)
    if (!available) {
      return {
        success: false,
        error: {
          reason: 'unavailable',
          message:
            'pdftoppm is not installed. Install poppler-utils (e.g. `brew install poppler` or `apt-get install poppler-utils`) to enable PDF page rendering.',
        },
      }
    }

    const outputDir = join(options.directory, 'pages')
    await mkdir(outputDir, { mode: 0o700 })

    // pdftoppm produces files like <prefix>-01.jpg, <prefix>-02.jpg, etc.
    const prefix = join(outputDir, 'page')
    const args = ['-jpeg', '-r', '100', '-scale-to', String(Math.min(IMAGE_MAX_WIDTH, IMAGE_MAX_HEIGHT))]
    if (options?.firstPage) {
      args.push('-f', String(options.firstPage))
    }
    if (options?.lastPage && options.lastPage !== Infinity) {
      args.push('-l', String(options.lastPage))
    }
    args.push(filePath, prefix)
    const { code, stderr } = await execFileNoThrow('pdftoppm', args, {
      timeout: 120_000,
      cwd: options.directory,
      signal: options.signal,
    })

    if (code !== 0) {
      if (/password/i.test(stderr)) {
        return {
          success: false,
          error: {
            reason: 'password_protected',
            message:
              'PDF is password-protected. Please provide an unprotected version.',
          },
        }
      }
      if (/damaged|corrupt|invalid/i.test(stderr)) {
        return {
          success: false,
          error: {
            reason: 'corrupted',
            message: 'PDF file is corrupted or invalid.',
          },
        }
      }
      return {
        success: false,
        error: { reason: 'unknown', message: `pdftoppm failed: ${stderr}` },
      }
    }

    // Read generated image files and sort naturally
    const entries = await readdir(outputDir)
    const imageFiles = entries.filter(f => f.endsWith('.jpg')).sort()
    const pageCount = imageFiles.length
    if (pageCount > PDF_MAX_PAGES_PER_READ) return { success: false, error: { reason: 'too_large', message: 'PDF page limit exceeded.' } }

    if (pageCount === 0) {
      return {
        success: false,
        error: {
          reason: 'corrupted',
          message: 'pdftoppm produced no output pages. The PDF may be invalid.',
        },
      }
    }

    const count = imageFiles.length

    return {
      success: true,
      data: {
        type: 'parts',
        file: {
          filePath,
          originalSize,
          outputDir,
          count,
        },
      },
    }
  } catch (e: unknown) {
    return {
      success: false,
      error: {
        reason: 'unknown',
        message: errorMessage(e),
      },
    }
  }
}

/** Read only a Host-authorized descriptor. Native tools receive a private
 * snapshot, never the workspace path. No temporary paths enter the model. */
export async function readPDFPagesForHost(handle: FileHandle, pages?: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const info = await handle.stat()
  if (!info.isFile() || info.size === 0) throw new Error('PDF file is empty or not a regular file.')
  if (info.size > PDF_MAX_EXTRACT_SIZE) throw new Error('PDF exceeds maximum extraction size.')
  const header = Buffer.alloc(5)
  const { bytesRead } = await handle.read(header, 0, 5, 0)
  if (bytesRead !== 5 || header.toString('ascii') !== '%PDF-') throw new Error('File is not a valid PDF (missing %PDF- header).')
  const range = pages === undefined ? undefined : parsePDFPageRange(pages)
  if (pages !== undefined && !range) throw new Error('Invalid PDF page range.')
  if (range && range.lastPage !== Infinity && range.lastPage - range.firstPage + 1 > PDF_MAX_PAGES_PER_READ) throw new Error('Read at most 20 PDF pages per call.')
  const directory = await mkdtemp(join(tmpdir(), 'ocean-pdf-'))
  try {
    const snapshot = join(directory, 'document.pdf')
    const out = await open(snapshot, 'wx', 0o600)
    try {
      const chunk = Buffer.alloc(512 * 1024)
      let offset = 0
      while (offset < info.size) {
        signal?.throwIfAborted()
        const { bytesRead: size } = await handle.read(chunk, 0, Math.min(chunk.length, info.size - offset), offset)
        if (!size) throw new Error('PDF changed during read.')
        let written = 0
        while (written < size) {
          const result = await out.write(chunk, written, size - written, offset + written)
          if (!result.bytesWritten) throw new Error('PDF snapshot write failed.')
          written += result.bytesWritten
        }
        offset += size
      }
      const after = await handle.stat()
      if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error('PDF changed during read.')
    } finally { await out.close() }
    const totalPages = await getPDFPageCount(snapshot, directory, signal)
    signal?.throwIfAborted()
    if (totalPages === null || totalPages < 1) throw new Error('Unable to determine PDF page count. Install poppler-utils and provide a valid, unencrypted PDF.')
    const firstPage = range?.firstPage ?? 1
    const lastPage = Math.min(range?.lastPage ?? totalPages, totalPages)
    if (firstPage > lastPage) throw new Error('PDF page range is outside the document.')
    if (lastPage - firstPage + 1 > PDF_MAX_PAGES_PER_READ) throw new Error('Read at most 20 PDF pages per call; specify a smaller pages range.')
    const result = await extractPDFPages(snapshot, { firstPage, lastPage, directory, signal })
    signal?.throwIfAborted()
    if (!result.success) throw new Error(result.error.message.split(snapshot).join('PDF'))
    const entries = (await readdir(result.data.file.outputDir)).filter(name => /^page-\d+\.jpg$/.test(name)).sort((a,b) => Number(a.slice(5,-4)) - Number(b.slice(5,-4)))
    if (entries.length !== lastPage - firstPage + 1) throw new Error('PDF page extraction returned an incomplete range.')
    const parts: { type: 'image'; mediaType: 'image/jpeg'; base64: string }[] = []
    let totalBytes = 0
    for (const name of entries) {
      signal?.throwIfAborted()
      const imagePath = join(result.data.file.outputDir, name)
      const imageInfo = await stat(imagePath)
      totalBytes += imageInfo.size
      if (totalBytes > IMAGE_TARGET_RAW_SIZE) throw new Error('PDF page images exceed output budget; request fewer pages.')
      const bytes = await readFile(imagePath)
      if (bytes.length !== imageInfo.size || imageMediaType(bytes) !== 'image/jpeg') throw new Error('Invalid PDF page image.')
      parts.push({ type: 'image', mediaType: 'image/jpeg', base64: bytes.toString('base64') })
    }
    return { kind: 'pdf_pages' as const, firstPage, lastPage, totalPages, parts }
  } finally { await rm(directory, { recursive: true, force: true }) }
}
