import { extname } from 'node:path';
import type { Attachment } from '@prisma/client';
import type { ModelAttachment } from '../ai/model-gateway';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_INLINE_FILE_BYTES,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_TEXT_CHARS,
  MAX_TEXT_READ_BYTES,
  MODEL_FILE_MEDIA_TYPES,
  defaultUploadsDir,
  isAttachmentId,
  openStoredAttachment,
  sniffMediaType,
} from '../attachment/attachment-policy';

/**
 * A1 + issue 2: resolve cloud attachment references into model-ready
 * attachments. A ref only locates an attachment record; the caller
 * (RunRunner) loads records already filtered to the Run owner's id
 * and space, so a foreign, legacy (capability-URL), or deleted ref
 * resolves to an explicit unavailable note — never to bytes. Image/PDF
 * become base64 file parts, text-like files are extracted, everything
 * else degrades to a note; an attachment is never silently dropped.
 *
 * Bytes are read through one O_NOFOLLOW descriptor (fstat + sniff +
 * read on the same handle), and the sniffed type must still match the
 * record, so a swapped file on the volume cannot change what enters
 * the model.
 */

export const MAX_ATTACHMENTS = MAX_ATTACHMENTS_PER_MESSAGE;
/** Single multimodal file cap; larger files degrade to a text note. */
export const MAX_FILE_BYTES = MAX_INLINE_FILE_BYTES;
export { MAX_TEXT_CHARS, MAX_TEXT_READ_BYTES, defaultUploadsDir };

export type AttachmentRecord = Pick<
  Attachment,
  'id' | 'originalName' | 'contentType' | 'sizeBytes' | 'storageKey'
>;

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

function sanitizeName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
  return cleaned || 'attachment';
}

/** Extract attachment ids from raw refs (metadata/history JSON is untrusted). */
export function attachmentIdsFromRefs(refs: unknown): string[] {
  if (!Array.isArray(refs)) return [];
  const ids: string[] = [];
  for (const raw of refs.slice(0, MAX_ATTACHMENTS)) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const id = (raw as { id?: unknown }).id;
      if (isAttachmentId(id)) ids.push(id);
    }
  }
  return ids;
}

function refName(raw: unknown): string {
  return raw && typeof raw === 'object' && typeof (raw as { name?: unknown }).name === 'string'
    ? sanitizeName((raw as { name: string }).name)
    : 'attachment';
}

function isTextLike(mediaType: string, name: string): boolean {
  if (mediaType.startsWith('text/') || TEXT_CONTENT_TYPES.has(mediaType)) return true;
  return TEXT_EXTENSIONS.has(extname(name).toLowerCase());
}

function note(name: string, mediaType: string, text: string): ModelAttachment {
  return { kind: 'text', name, mediaType: mediaType || 'application/octet-stream', text };
}

function sniffMatchesRecord(detected: string | null, recordType: string): boolean {
  if (detected === recordType) return true;
  if (detected === 'text/plain' && isTextLike(recordType, '')) return true;
  if (detected === 'application/zip' && recordType.startsWith('application/vnd.')) return true;
  if (detected === null && recordType === 'application/octet-stream') return true;
  return false;
}

function resolveOne(
  raw: unknown,
  records: ReadonlyMap<string, AttachmentRecord>,
  uploadsDir: string,
  budget: { remainingBytes: number },
): ModelAttachment {
  const name = refName(raw);
  const id = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as { id?: unknown }).id
    : undefined;
  const record = isAttachmentId(id) ? records.get(id) : undefined;
  if (!record) {
    return note(name, '', `[Attachment unavailable: "${name}" could not be loaded.]`);
  }
  const mediaType = record.contentType;
  const displayName = sanitizeName(record.originalName);

  let opened;
  try {
    opened = openStoredAttachment(record.storageKey, uploadsDir);
  } catch {
    return note(displayName, mediaType, `[Attachment unavailable: "${displayName}" (${mediaType}) could not be found on the server.]`);
  }
  try {
    if (opened.size !== record.sizeBytes || !sniffMatchesRecord(sniffMediaType(opened.prefix), mediaType)) {
      return note(displayName, mediaType, `[Attachment unavailable: "${displayName}" (${mediaType}) could not be verified on the server.]`);
    }
    if (opened.size > budget.remainingBytes) {
      return note(displayName, mediaType,
        `[Attachment not inlined: "${displayName}" (${mediaType}, ${opened.size} bytes) exceeds the per-message attachment budget.]`);
    }
    budget.remainingBytes -= opened.size;

    if (MODEL_FILE_MEDIA_TYPES.has(mediaType)) {
      if (opened.size === 0) {
        return note(displayName, mediaType, `[Attachment unavailable: "${displayName}" (${mediaType}) is empty.]`);
      }
      if (opened.size > MAX_FILE_BYTES) {
        return note(displayName, mediaType,
          `[Attachment not inlined: "${displayName}" (${mediaType}, ${opened.size} bytes) exceeds the ${MAX_FILE_BYTES}-byte inline limit.]`);
      }
      const data = opened.readAll(opened.size);
      return { kind: 'file', name: displayName, mediaType, dataBase64: data.toString('base64') };
    }
    if (isTextLike(mediaType, displayName) && sniffMediaType(opened.prefix) !== null
      && !MODEL_FILE_MEDIA_TYPES.has(sniffMediaType(opened.prefix)!)) {
      const bytes = opened.readAll(Math.min(opened.size, MAX_TEXT_READ_BYTES));
      let text = bytes.toString('utf8');
      const truncated = opened.size > MAX_TEXT_READ_BYTES || text.length > MAX_TEXT_CHARS;
      if (text.length > MAX_TEXT_CHARS) text = text.slice(0, MAX_TEXT_CHARS);
      if (truncated) text += `\n[Attachment truncated: showing the first ${text.length} characters of "${displayName}" (${opened.size} bytes total).]`;
      return { kind: 'text', name: displayName, mediaType, text };
    }
    return note(displayName, mediaType,
      `[Attachment not inlined: "${displayName}" (${mediaType}, ${opened.size} bytes) is not a supported inline format. Ask the user to convert it to text, image, or PDF if its contents are needed.]`);
  } catch {
    return note(displayName, mediaType, `[Attachment unavailable: "${displayName}" (${mediaType}) could not be read on the server.]`);
  } finally {
    opened.close();
  }
}

/**
 * Resolve up to MAX_ATTACHMENTS raw refs against owner-filtered
 * records. Non-array input resolves to []; every recorded ref yields
 * exactly one ModelAttachment, degraded to a note when it cannot be
 * inlined. The per-message byte budget bounds the whole batch.
 */
export function resolveAttachmentRefs(
  refs: unknown,
  records: ReadonlyMap<string, AttachmentRecord> = new Map(),
  uploadsDir: string = defaultUploadsDir(),
): ModelAttachment[] {
  if (!Array.isArray(refs) || refs.length === 0) return [];
  const budget = { remainingBytes: MAX_MESSAGE_ATTACHMENT_BYTES };
  return refs.slice(0, MAX_ATTACHMENTS).map((ref) => resolveOne(ref, records, uploadsDir, budget));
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
 * based on the owner-filtered record — never on a disk stat of a
 * client-named path. Missing/foreign refs resolve to a short note,
 * so they estimate small.
 */
export function estimateAttachmentRefTokens(
  refs: unknown,
  records: ReadonlyMap<string, AttachmentRecord> = new Map(),
): number {
  if (!Array.isArray(refs) || refs.length === 0) return 0;
  let total = 0;
  for (const raw of refs.slice(0, MAX_ATTACHMENTS)) {
    const id = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as { id?: unknown }).id
      : undefined;
    const record = isAttachmentId(id) ? records.get(id) : undefined;
    if (!record) { total += 32; continue; }
    const { contentType: mediaType, sizeBytes: size } = record;
    if (mediaType.startsWith('image/') && MODEL_FILE_MEDIA_TYPES.has(mediaType)) {
      total += size > MAX_FILE_BYTES ? 32 : 1600;
    } else if (mediaType === 'application/pdf') {
      total += size > MAX_FILE_BYTES ? 32 : Math.min(Math.ceil(size / 4), 16_384);
    } else if (isTextLike(mediaType, record.originalName)) {
      total += Math.ceil(Math.min(size, MAX_TEXT_CHARS) / 4) + 16;
    } else total += 32;
  }
  return total;
}
