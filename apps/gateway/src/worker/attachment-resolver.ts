import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import type { ModelAttachment } from '../ai/model-gateway';

/**
 * A1: resolve cloud attachment references into model-ready attachments.
 *
 * Ingress stores only refs ({name, contentType, url}) in Run metadata /
 * chat history — the bytes already sit on the shared uploads volume
 * (Gateway writes, Worker mounts read-only). Resolution happens here, in
 * the Worker, at model-request build time, mirroring a Files-API-by-ID
 * flow: image/PDF become base64 file parts, text-like files are
 * extracted, and everything else (unsupported binary, oversize, missing
 * file, malformed ref) degrades to an explicit text note. An attachment
 * is never silently dropped: the model always learns it was attached.
 */

export const MAX_ATTACHMENTS = 10;
/** Single multimodal file cap; larger files degrade to a text note. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Text extraction reads at most this many bytes from disk. */
export const MAX_TEXT_READ_BYTES = 1024 * 1024;
/** Extracted text is truncated to this many characters (noted inline). */
export const MAX_TEXT_CHARS = 100_000;

const UPLOAD_URL = /^\/public\/uploads\/([A-Za-z0-9._-]+)$/;

const FILE_MEDIA_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
]);

/** Extension fallback when the stored contentType is generic/absent. */
const EXTENSION_MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

const TEXT_CONTENT_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
  'application/sql',
  'application/graphql',
  'application/x-sh',
]);

const TEXT_EXTENSIONS = new Set([
  '.txt', '.text', '.md', '.markdown', '.csv', '.tsv', '.log',
  '.json', '.jsonl', '.ndjson', '.xml', '.yaml', '.yml', '.toml',
  '.ini', '.cfg', '.conf', '.env', '.properties',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx',
  '.py', '.rb', '.go', '.rs', '.java', '.kt', '.kts', '.scala',
  '.c', '.h', '.cpp', '.hpp', '.cc', '.cs', '.php', '.swift',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd',
  '.sql', '.html', '.htm', '.css', '.scss', '.less', '.vue', '.svelte',
  '.pl', '.r', '.lua', '.hs', '.ex', '.exs', '.erl', '.clj', '.dart',
  '.proto', '.graphql', '.gql', '.diff', '.patch', '.dockerfile',
  '.gitignore', '.editorconfig',
]);

export function defaultUploadsDir(): string {
  return process.env.OCEAN_UPLOADS_DIR ?? join(process.cwd(), 'public', 'uploads');
}

interface AttachmentRefLike {
  name: string;
  contentType: string;
  fileName: string;
}

/** Validate one raw ref (metadata/history JSON is untrusted at this layer). */
function parseRef(raw: unknown): AttachmentRefLike | { name: string } {
  const fallbackName =
    raw && typeof raw === 'object' && typeof (raw as { name?: unknown }).name === 'string'
      ? sanitizeName((raw as { name: string }).name)
      : 'attachment';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { name: fallbackName };
  const ref = raw as { name?: unknown; contentType?: unknown; url?: unknown };
  if (typeof ref.url !== 'string') return { name: fallbackName };
  const match = UPLOAD_URL.exec(ref.url);
  if (!match) return { name: fallbackName };
  const fileName = match[1];
  // The regex admits "." / ".." as a whole filename; reject traversal.
  if (fileName === '.' || fileName === '..') return { name: fallbackName };
  return {
    name: fallbackName,
    contentType: typeof ref.contentType === 'string' ? ref.contentType : '',
    fileName,
  };
}

function sanitizeName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
  return cleaned || 'attachment';
}

const MEDIA_TYPE_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'application/x-pdf': 'application/pdf',
};

function normalizeMediaType(contentType: string, fileName: string): string {
  const raw = contentType.split(';', 1)[0].trim().toLowerCase();
  const declared = MEDIA_TYPE_ALIASES[raw] ?? raw;
  if (declared && declared !== 'application/octet-stream' && declared !== 'binary/octet-stream') {
    return declared;
  }
  return EXTENSION_MEDIA_TYPES[extname(fileName).toLowerCase()] ?? declared;
}

function isTextLike(mediaType: string, name: string, fileName: string): boolean {
  if (mediaType.startsWith('text/') || TEXT_CONTENT_TYPES.has(mediaType)) return true;
  const ext = extname(name).toLowerCase() || extname(fileName).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

function note(name: string, mediaType: string, text: string): ModelAttachment {
  return { kind: 'text', name, mediaType: mediaType || 'application/octet-stream', text };
}

function readPrefix(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    const read = readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

function resolveOne(raw: unknown, uploadsDir: string): ModelAttachment {
  const ref = parseRef(raw);
  if (!('fileName' in ref)) {
    return note(ref.name, '', `[Attachment unavailable: "${ref.name}" has an invalid reference and could not be loaded.]`);
  }
  const mediaType = normalizeMediaType(ref.contentType, ref.fileName);
  // Defense in depth on top of the url regex: the resolved path must stay
  // inside the uploads directory.
  const root = resolve(uploadsDir);
  const path = resolve(root, ref.fileName);
  if (!path.startsWith(root + sep)) {
    return note(ref.name, mediaType, `[Attachment unavailable: "${ref.name}" has an invalid reference and could not be loaded.]`);
  }

  let size: number;
  try {
    // A symlink inside uploads must not escape the volume either.
    if (!realpathSync(path).startsWith(realpathSync(root) + sep)) {
      return note(ref.name, mediaType, `[Attachment unavailable: "${ref.name}" has an invalid reference and could not be loaded.]`);
    }
    const stat = statSync(path);
    if (!stat.isFile()) throw new Error('not a file');
    size = stat.size;
  } catch {
    return note(ref.name, mediaType, `[Attachment unavailable: "${ref.name}" (${mediaType || 'unknown type'}) could not be found on the server.]`);
  }

  try {
    if (FILE_MEDIA_TYPES.has(mediaType)) {
      if (size === 0) {
        return note(ref.name, mediaType, `[Attachment unavailable: "${ref.name}" (${mediaType}) is empty.]`);
      }
      if (size > MAX_FILE_BYTES) {
        return note(ref.name, mediaType,
          `[Attachment not inlined: "${ref.name}" (${mediaType}, ${size} bytes) exceeds the ${MAX_FILE_BYTES}-byte inline limit.]`);
      }
      const data = readPrefix(path, size);
      return { kind: 'file', name: ref.name, mediaType, dataBase64: data.toString('base64') };
    }
    if (isTextLike(mediaType, ref.name, ref.fileName)) {
      const bytes = readPrefix(path, Math.min(size, MAX_TEXT_READ_BYTES));
      let text = bytes.toString('utf8');
      const truncated = size > MAX_TEXT_READ_BYTES || text.length > MAX_TEXT_CHARS;
      if (text.length > MAX_TEXT_CHARS) text = text.slice(0, MAX_TEXT_CHARS);
      if (truncated) text += `\n[Attachment truncated: showing the first ${text.length} characters of "${ref.name}" (${size} bytes total).]`;
      return { kind: 'text', name: ref.name, mediaType: mediaType || 'text/plain', text };
    }
    return note(ref.name, mediaType,
      `[Attachment not inlined: "${ref.name}" (${mediaType || 'unknown type'}, ${size} bytes) is not a supported inline format. Ask the user to convert it to text, image, or PDF if its contents are needed.]`);
  } catch {
    return note(ref.name, mediaType, `[Attachment unavailable: "${ref.name}" (${mediaType || 'unknown type'}) could not be read on the server.]`);
  }
}

/**
 * Resolve up to MAX_ATTACHMENTS raw refs. Non-array input resolves to []
 * (no attachments were recorded); every recorded ref yields exactly one
 * ModelAttachment, degraded to a note when it cannot be inlined.
 */
export function resolveAttachmentRefs(refs: unknown, uploadsDir: string = defaultUploadsDir()): ModelAttachment[] {
  if (!Array.isArray(refs) || refs.length === 0) return [];
  return refs.slice(0, MAX_ATTACHMENTS).map((ref) => resolveOne(ref, uploadsDir));
}

/**
 * Token estimate for one resolved attachment, for context-budget
 * accounting. Base64 payloads must not be counted as text (a 10MB file
 * is not ~3.5M tokens): images cost a bounded vision budget, PDFs a
 * capped page-text budget, extracted text its real length.
 */
export function estimateAttachmentTokens(attachment: ModelAttachment): number {
  if (attachment.kind === 'text') return Math.ceil(attachment.text.length / 4) + 16;
  if (attachment.mediaType.startsWith('image/')) return 1600;
  return Math.min(Math.ceil(attachment.dataBase64.length / 4), 16_384);
}

/**
 * Token estimate for unresolved refs (history rows before restore),
 * based on the on-disk size without reading contents. Missing/invalid
 * refs resolve to a short note, so they estimate small.
 */
export function estimateAttachmentRefTokens(refs: unknown, uploadsDir: string = defaultUploadsDir()): number {
  if (!Array.isArray(refs) || refs.length === 0) return 0;
  let total = 0;
  for (const raw of refs.slice(0, MAX_ATTACHMENTS)) {
    const ref = parseRef(raw);
    if (!('fileName' in ref)) { total += 32; continue; }
    const mediaType = normalizeMediaType(ref.contentType, ref.fileName);
    let size: number;
    try {
      size = statSync(join(uploadsDir, ref.fileName)).size;
    } catch {
      total += 32;
      continue;
    }
    if (mediaType.startsWith('image/')) total += size > MAX_FILE_BYTES ? 32 : 1600;
    else if (mediaType === 'application/pdf') total += size > MAX_FILE_BYTES ? 32 : Math.min(Math.ceil(size / 4), 16_384);
    else if (isTextLike(mediaType, ref.name, ref.fileName)) total += Math.ceil(Math.min(size, MAX_TEXT_CHARS) / 4) + 16;
    else total += 32;
  }
  return total;
}
