import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

/**
 * Attachment ownership policy (issue 2, Anthropic Files-API guidance):
 * the attachment record is the only authorization source. A client-held
 * id only locates a record; every reference/preview/download/model
 * inline re-checks the authenticated owner (and space) against the
 * record. Legacy capability URLs (`/public/uploads/<uuid>`) carry no
 * record and are therefore invalid everywhere — no compatibility path.
 *
 * Limits (chat surface, deliberately far below the Anthropic API
 * surface of 500MB/file and 1TB/org):
 * - single file 25MiB at upload (was 50MB with no owner/quota; the
 *   model inline cap stays 10MiB, larger files degrade to a note);
 * - one message: at most 10 attachments (existing A1 cap) and 50MiB
 *   in total, so a single turn cannot inline an unbounded payload;
 * - per user: 500MiB total stored attachments.
 */
export const MAX_ATTACHMENT_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_MESSAGE_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_USER_ATTACHMENT_BYTES = 500 * 1024 * 1024;
/** Single multimodal file cap for model inlining (A1, unchanged). */
export const MAX_INLINE_FILE_BYTES = 10 * 1024 * 1024;
/** Text extraction reads at most this many bytes from disk (A1). */
export const MAX_TEXT_READ_BYTES = 1024 * 1024;
/** Extracted text is truncated to this many characters (A1). */
export const MAX_TEXT_CHARS = 100_000;
/** Magic-byte sniff reads at most this prefix. */
export const SNIFF_BYTES = 8192;

export function defaultUploadsDir(): string {
  return process.env.OCEAN_UPLOADS_DIR ?? join(process.cwd(), 'public', 'uploads');
}

export function attachmentContentUrl(id: string): string {
  return `/api/attachments/${id}/content`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAttachmentId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Media types that may enter the model as a file part (allowlist). */
export const MODEL_FILE_MEDIA_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
]);

const MEDIA_TYPE_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'application/x-pdf': 'application/pdf',
};

export function normalizeDeclaredMediaType(contentType: string | undefined): string {
  const raw = (contentType ?? '').split(';', 1)[0].trim().toLowerCase();
  return MEDIA_TYPE_ALIASES[raw] ?? raw;
}

function startsWithBytes(buffer: Buffer, bytes: number[], offset = 0): boolean {
  if (buffer.length < offset + bytes.length) return false;
  return bytes.every((byte, index) => buffer[offset + index] === byte);
}

function ascii(buffer: Buffer, start: number, length: number): string {
  return buffer.subarray(start, start + length).toString('latin1');
}

/**
 * Magic-byte sniff of the well-known binary signatures plus a text
 * heuristic. Returns the detected media type, 'text/plain' for
 * text-like content, or null when nothing matches (unknown binary).
 * HTML/SVG are reported as their real types so callers can keep them
 * out of inline rendering; they are text on disk.
 */
export function sniffMediaType(buffer: Buffer): string | null {
  if (buffer.length === 0) return null;
  if (startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWithBytes(buffer, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(buffer, 0, 6) === 'GIF87a' || ascii(buffer, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 4) === 'WEBP') return 'image/webp';
  if (ascii(buffer, 0, 5) === '%PDF-') return 'application/pdf';
  if (startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04])
    || startsWithBytes(buffer, [0x50, 0x4b, 0x05, 0x06])
    || startsWithBytes(buffer, [0x50, 0x4b, 0x07, 0x08])) return 'application/zip';
  if (startsWithBytes(buffer, [0x1f, 0x8b])) return 'application/gzip';
  if (startsWithBytes(buffer, [0x7f, 0x45, 0x4c, 0x46])) return 'application/x-elf';
  if (startsWithBytes(buffer, [0x4d, 0x5a])) return 'application/x-msdownload';
  if (ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 4) === 'WAVE') return 'audio/wav';
  if (ascii(buffer, 4, 4) === 'ftyp') return 'video/mp4';
  if (startsWithBytes(buffer, [0x49, 0x44, 0x33])
    || startsWithBytes(buffer, [0xff, 0xfb])) return 'audio/mpeg';

  // Text heuristic: no NUL bytes and decodable as UTF-8 (a truncated
  // multi-byte tail at the sniff boundary is tolerated).
  const prefix = buffer.subarray(0, SNIFF_BYTES);
  if (prefix.includes(0)) return null;
  const text = prefix.toString('utf8');
  if (text.includes('\uFFFD') && prefix.length > 3) {
    // Allow a replacement char only as a boundary artifact.
    const trimmed = prefix.subarray(0, Math.max(0, prefix.length - 3)).toString('utf8');
    if (trimmed.includes('\uFFFD')) return null;
  }
  const head = text.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) return 'text/html';
  if ((head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg')))) {
    return 'image/svg+xml';
  }
  return 'text/plain';
}

const TEXT_DECLARED_TYPES = new Set([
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

export function isTextDeclaredType(mediaType: string): boolean {
  return mediaType.startsWith('text/') || TEXT_DECLARED_TYPES.has(mediaType);
}

export type SniffVerdict =
  | { ok: true; storedMediaType: string }
  | { ok: false; reason: string };

/**
 * Compare the declared type with the sniffed bytes. A known binary
 * signature that contradicts the declaration is rejected (a zip
 * renamed to .png never becomes an image part); text content keeps
 * its declared text type, and unknown binary is stored as
 * octet-stream regardless of the declaration (downgrade, never
 * upgrade). HTML/SVG keep their real type so download/preview can
 * force attachment disposition.
 */
export function judgeSniff(declaredRaw: string | undefined, buffer: Buffer): SniffVerdict {
  const declared = normalizeDeclaredMediaType(declaredRaw);
  const detected = sniffMediaType(buffer);
  if (detected === null) {
    // Unknown binary: only an honest generic declaration is accepted.
    if (!declared || declared === 'application/octet-stream' || declared === 'binary/octet-stream') {
      return { ok: true, storedMediaType: 'application/octet-stream' };
    }
    return { ok: false, reason: `declared ${declared} but content is unrecognized binary data` };
  }
  if (detected === 'text/plain' || detected === 'text/html' || detected === 'image/svg+xml') {
    if (MODEL_FILE_MEDIA_TYPES.has(declared)) {
      return { ok: false, reason: `declared ${declared} but content is ${detected}` };
    }
    if (detected !== 'text/plain') return { ok: true, storedMediaType: detected };
    if (isTextDeclaredType(declared)) return { ok: true, storedMediaType: declared };
    if (!declared || declared === 'application/octet-stream') {
      return { ok: true, storedMediaType: 'text/plain' };
    }
    // Declared some other binary type but the bytes are text: store
    // what the bytes are, not what the client claimed.
    return { ok: true, storedMediaType: 'text/plain' };
  }
  // Known binary signature: the declaration must agree (or be generic).
  if (!declared || declared === 'application/octet-stream' || declared === 'binary/octet-stream') {
    return { ok: true, storedMediaType: detected };
  }
  if (declared === detected) return { ok: true, storedMediaType: detected };
  // OOXML/ODF containers are zips on disk; keep the declared subtype.
  if (detected === 'application/zip' && declared.startsWith('application/vnd.')) {
    return { ok: true, storedMediaType: declared };
  }
  return { ok: false, reason: `declared ${declared} but content is ${detected}` };
}

export interface OpenedAttachmentFile {
  fd: number;
  size: number;
  /** First SNIFF_BYTES bytes, read from the same handle. */
  prefix: Buffer;
  readAll(maxBytes: number): Buffer;
  close(): void;
}

/**
 * Open a stored attachment through one descriptor: O_NOFOLLOW refuses
 * symlinks atomically, fstat and every read go through the same
 * handle, so there is no stat-then-read (TOCTOU) window. The storage
 * key is server-generated; anything path-like is refused.
 */
export function openStoredAttachment(
  storageKey: string,
  uploadsDir: string = defaultUploadsDir(),
): OpenedAttachmentFile {
  if (!/^[A-Za-z0-9-]+$/.test(storageKey)) throw new Error('invalid storage key');
  const root = resolve(uploadsDir);
  const path = resolve(root, storageKey);
  if (!path.startsWith(root + sep)) throw new Error('invalid storage key');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('not a file');
    const prefixBuffer = Buffer.alloc(Math.min(SNIFF_BYTES, stat.size));
    const prefixRead = prefixBuffer.length
      ? readSync(fd, prefixBuffer, 0, prefixBuffer.length, 0)
      : 0;
    let closed = false;
    return {
      fd,
      size: stat.size,
      prefix: prefixBuffer.subarray(0, prefixRead),
      readAll(maxBytes: number): Buffer {
        const length = Math.min(stat.size, maxBytes);
        const buffer = Buffer.alloc(length);
        let offset = 0;
        while (offset < length) {
          const read = readSync(fd, buffer, offset, length - offset, offset);
          if (read === 0) break;
          offset += read;
        }
        return buffer.subarray(0, offset);
      },
      close(): void {
        if (!closed) {
          closed = true;
          closeSync(fd);
        }
      },
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/**
 * Delete a stored attachment by its server-generated key. The key is
 * validated and the resolved path must stay inside the uploads
 * directory; anything else is a no-op.
 */
export async function discardStoredAttachment(
  storageKey: string,
  uploadsDir: string = defaultUploadsDir(),
): Promise<void> {
  if (!/^[A-Za-z0-9-]+$/.test(storageKey)) return;
  const root = resolve(uploadsDir);
  const path = resolve(root, storageKey);
  if (!path.startsWith(root + sep)) return;
  await unlink(path).catch(() => undefined);
}
