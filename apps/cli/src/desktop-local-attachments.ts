import { open, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import type { ModelMessage } from 'ai';

/**
 * Desktop local attachments (entry 7): the local counterpart of the
 * cloud attachment resolver. Bytes arrive inline from the renderer
 * (+ menu / drag-drop, never uploaded to the Gateway) or as a
 * workspace-relative @ reference the host reads itself, confined to
 * the bound workspace and the session's additional directories.
 *
 * Same model-facing contract as cloud (A1): image/PDF ride as file
 * parts, text-like files are extracted, everything else degrades to
 * an explicit note — an attachment is never silently dropped. The
 * sniffed type must match the declaration for binary formats, so a
 * zip renamed to .png never becomes an image part.
 */

export interface DesktopLocalAttachment {
  name: string;
  mediaType: string;
  /** Inline bytes from the renderer (+ / drag-drop). */
  dataBase64?: string;
  /** Workspace-relative @ reference; host reads it, confined. */
  referencePath?: string;
}

export const MAX_LOCAL_ATTACHMENTS = 10;
export const MAX_LOCAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_LOCAL_MESSAGE_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_INLINE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_READ_BYTES = 1024 * 1024;
const MAX_TEXT_CHARS = 100_000;

const MODEL_FILE_MEDIA_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf',
]);

const TEXT_CONTENT_TYPES = new Set([
  'application/json', 'application/xml', 'application/javascript',
  'application/typescript', 'application/x-yaml', 'application/yaml',
  'application/toml', 'application/sql', 'application/graphql',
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

type UserPart = Exclude<Extract<ModelMessage, { role: 'user' }>['content'], string>[number];

/** An @ reference that cannot ride the message in full (missing,
 *  binary, truncated, over a cap): the send aborts before the
 *  model runs and the composer marks this reference's card
 *  failed, instead of the turn proceeding on partial content. */
export class ReferenceAttachmentError extends Error {
  readonly referencePath: string;
  constructor(referencePath: string, message: string) {
    super(message);
    this.name = 'ReferenceAttachmentError';
    this.referencePath = referencePath;
  }
}

function sanitizeName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
  return cleaned || 'attachment';
}

function normalizeMediaType(raw: string | undefined): string {
  const type = (raw ?? '').split(';', 1)[0].trim().toLowerCase();
  if (type === 'image/jpg' || type === 'image/pjpeg') return 'image/jpeg';
  if (type === 'application/x-pdf') return 'application/pdf';
  return type || 'application/octet-stream';
}

/** Magic-byte sniff for the binary formats that may enter the model. */
export function sniffLocalMediaType(buffer: Buffer): string | null {
  if (buffer.length === 0) return null;
  const starts = (bytes: number[]) =>
    bytes.every((byte, index) => buffer[index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  const head = buffer.subarray(0, 12).toString('latin1');
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  if (head.startsWith('%PDF-')) return 'application/pdf';
  const prefix = buffer.subarray(0, 8192);
  if (prefix.includes(0)) return null;
  return 'text/plain';
}

function isTextLike(mediaType: string, name: string): boolean {
  if (mediaType.startsWith('text/') || TEXT_CONTENT_TYPES.has(mediaType)) {
    return true;
  }
  return TEXT_EXTENSIONS.has(path.extname(name).toLowerCase());
}

function notePart(name: string, mediaType: string, text: string): UserPart {
  return { type: 'text', text: `[Attachment "${name}" (${mediaType}): ${text}]` };
}

function resolveBytes(
  name: string,
  declared: string,
  bytes: Buffer,
  budget: { remaining: number },
  referencePath?: string,
): UserPart[] {
  const mediaType = normalizeMediaType(declared);
  const refuse = (text: string): UserPart[] => {
    if (referencePath !== undefined) {
      throw new ReferenceAttachmentError(referencePath,
        `Referenced file "${name}" ${text}. Nothing was sent.`);
    }
    return [notePart(name, mediaType, `not inlined, ${text}.`)];
  };
  if (bytes.length > budget.remaining) {
    return refuse(
      `${bytes.length} bytes exceeds the per-message attachment budget`);
  }
  budget.remaining -= bytes.length;
  const sniffed = sniffLocalMediaType(bytes);
  // @ references arrive undeclared; the sniffed type is authoritative
  // there (still magic-checked below for binary formats).
  const effective = mediaType === 'application/octet-stream' && sniffed
    ? sniffed : mediaType;
  if (MODEL_FILE_MEDIA_TYPES.has(effective)) {
    if (sniffed !== effective) {
      return refuse('contents do not match the declared type');
    }
    if (bytes.length === 0) {
      return refuse('is empty');
    }
    if (bytes.length > MAX_INLINE_FILE_BYTES) {
      return refuse(
        `${bytes.length} bytes exceeds the ${MAX_INLINE_FILE_BYTES}-byte inline limit`);
    }
    const dataBase64 = bytes.toString('base64');
    if (effective.startsWith('image/')) {
      return [
        { type: 'text', text: `Image attached: ${JSON.stringify(name)}` },
        {
          type: 'image',
          image: `data:${effective};base64,${dataBase64}`,
          mediaType: effective,
        } as UserPart,
      ];
    }
    return [
      { type: 'text', text: `PDF attached: ${JSON.stringify(name)}` },
      {
        type: 'file', data: dataBase64, mediaType, filename: name,
      } as UserPart,
    ];
  }
  if (isTextLike(effective, name) && sniffed === 'text/plain') {
    let text = bytes.subarray(0, MAX_TEXT_READ_BYTES).toString('utf8');
    const truncated = bytes.length > MAX_TEXT_READ_BYTES
      || text.length > MAX_TEXT_CHARS;
    if (truncated && referencePath !== undefined) {
      throw new ReferenceAttachmentError(referencePath,
        `Referenced file "${name}" is too large to send in full `
        + `(${bytes.length} bytes). Nothing was sent.`);
    }
    if (text.length > MAX_TEXT_CHARS) text = text.slice(0, MAX_TEXT_CHARS);
    if (truncated) {
      text += `\n[Attachment truncated: showing the first ${text.length} characters of "${name}" (${bytes.length} bytes total).]`;
    }
    return [{
      type: 'text',
      text: `Attached file ${JSON.stringify(name)} (${mediaType}):\n${text}`,
    }];
  }
  if (referencePath !== undefined) {
    throw new ReferenceAttachmentError(referencePath,
      `Referenced file "${name}" is not a supported inline format `
      + `(${bytes.length} bytes). Nothing was sent.`);
  }
  return [notePart(name, mediaType,
    `not inlined, ${bytes.length} bytes is not a supported inline format. Ask the user to convert it to text, image, or PDF if its contents are needed.`)];
}

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

async function readReference(
  referencePath: string,
  roots: readonly string[],
): Promise<Buffer> {
  if (!referencePath || referencePath.includes('\0')
      || path.isAbsolute(referencePath)) {
    throw new Error('reference path must be workspace-relative');
  }
  // The reference is relative to one of the session roots (primary
  // first, then additional directories, as @-prefixed by root index
  // in the picker: "<rootIndex>:<relative path>").
  const match = /^(\d+):([\s\S]+)$/.exec(referencePath);
  const rootIndex = match ? Number(match[1]) : 0;
  const relative = match ? match[2] : referencePath;
  const root = roots[rootIndex];
  if (!root || !relative || path.isAbsolute(relative)) {
    throw new Error('reference root is not part of this session');
  }
  const canonicalRoot = await realpath(root);
  const target = await realpath(path.join(canonicalRoot, relative));
  const rel = path.relative(canonicalRoot, target);
  if (rel === '..' || rel.startsWith('..' + path.sep)
      || path.isAbsolute(rel)) {
    throw new Error('reference escapes the workspace');
  }
  // fd-based read: the checked file is the file read (no TOCTOU
  // between stat and readFile on the path).
  const handle = await open(target, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('reference is not a file');
    if (info.size > MAX_LOCAL_ATTACHMENT_BYTES) {
      throw new Error('reference exceeds the attachment size limit');
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * Resolve this turn's attachments to model user-content parts.
 * `roots` are the session's primary workspace plus additional
 * directories; @ references are confined to them. Every attachment
 * yields at least one part (a note when it cannot be inlined).
 */
export async function resolveLocalAttachments(
  attachments: readonly DesktopLocalAttachment[] | undefined,
  roots: readonly string[],
): Promise<UserPart[]> {
  if (!attachments?.length) return [];
  const budget = { remaining: MAX_LOCAL_MESSAGE_ATTACHMENT_BYTES };
  const parts: UserPart[] = [];
  if (attachments.length > MAX_LOCAL_ATTACHMENTS) {
    const over = attachments.slice(MAX_LOCAL_ATTACHMENTS)
      .find((attachment) => attachment.referencePath !== undefined);
    if (over?.referencePath !== undefined) {
      throw new ReferenceAttachmentError(over.referencePath,
        `Referenced file "${sanitizeName(over.name ?? 'attachment')}" `
        + `exceeds the ${MAX_LOCAL_ATTACHMENTS}-attachment limit. `
        + 'Nothing was sent.');
    }
  }
  for (const attachment of attachments.slice(0, MAX_LOCAL_ATTACHMENTS)) {
    const name = sanitizeName(attachment.name ?? 'attachment');
    const mediaType = normalizeMediaType(attachment.mediaType);
    try {
      let bytes: Buffer;
      if (attachment.referencePath !== undefined) {
        bytes = await readReference(attachment.referencePath, roots);
      } else if (typeof attachment.dataBase64 === 'string'
          && BASE64_RE.test(attachment.dataBase64)) {
        bytes = Buffer.from(attachment.dataBase64, 'base64');
        if (bytes.length > MAX_LOCAL_ATTACHMENT_BYTES) {
          parts.push(notePart(name, mediaType,
            `not inlined, ${bytes.length} bytes exceeds the ${MAX_LOCAL_ATTACHMENT_BYTES}-byte attachment limit.`));
          continue;
        }
      } else {
        parts.push(notePart(name, mediaType, 'not inlined, no readable content was supplied.'));
        continue;
      }
      parts.push(...resolveBytes(
        name, mediaType, bytes, budget, attachment.referencePath));
    } catch (error) {
      if (attachment.referencePath !== undefined) {
        throw error instanceof ReferenceAttachmentError ? error
          : new ReferenceAttachmentError(
            attachment.referencePath,
            `Referenced file "${name}" could not be read: `
            + `${error instanceof Error ? error.message : 'could not be read'}. `
            + 'Nothing was sent.');
      }
      parts.push(notePart(name, mediaType,
        `unavailable, ${error instanceof Error ? error.message : 'could not be read'}.`));
    }
  }
  if (attachments.length > MAX_LOCAL_ATTACHMENTS) {
    parts.push({
      type: 'text',
      text: `[${attachments.length - MAX_LOCAL_ATTACHMENTS} further attachment(s) were not inlined: at most ${MAX_LOCAL_ATTACHMENTS} per message.]`,
    });
  }
  return parts;
}

/** Names-only summary stored with the local history turn (no bytes). */
export function localAttachmentSummary(
  attachments: readonly DesktopLocalAttachment[] | undefined,
): string {
  if (!attachments?.length) return '';
  const names = attachments
    .slice(0, MAX_LOCAL_ATTACHMENTS)
    .map((attachment) => sanitizeName(attachment.name ?? 'attachment'));
  return `\n\n[Attached: ${names.join(', ')}]`;
}
