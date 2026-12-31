'use client';

/**
 * Composer and message-flow shared rules
 * (docs/architecture/composer-message-flow.md): one attachment cap
 * set, one paste plan, one slash system-command set and one @
 * mention shape for the main composer and the side chat, in the
 * local and cloud environments alike. Hosts differ only in where
 * attachment bytes and referenced files are read from.
 */

/** Attachment caps, identical local and cloud, main and side chat.
 *  The cloud upload endpoint enforces the same numbers server-side;
 *  the frontend check exists so an over-limit file is refused with a
 *  visible reason before any bytes move. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_ATTACHMENT_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_MESSAGE_ATTACHMENT_BYTES = 50 * 1024 * 1024;
/** Queued sends waiting behind a running turn. */
export const MAX_QUEUED_MESSAGES = 20;

export type AttachmentRejectReason =
  | 'too-many'
  | 'file-too-large'
  | 'message-too-large';

export interface AttachmentCandidate {
  name: string;
  sizeBytes: number;
}

export interface AttachmentBatchVerdict<T extends AttachmentCandidate> {
  accepted: T[];
  rejected: Array<{ file: T; reason: AttachmentRejectReason }>;
}

/**
 * Judge one incoming batch against the attachments already on the
 * draft. Files are accepted in order while they fit; each file that
 * does not fit is rejected with its own reason so the composer can
 * show a failed card for it instead of silently dropping the batch
 * or silently truncating it. Referenced workspace files count
 * toward the count cap; their size is unknown until read, so they
 * contribute no bytes here and are size-checked when resolved.
 */
export function judgeAttachmentBatch<T extends AttachmentCandidate>(
  existing: ReadonlyArray<{ sizeBytes?: number }>,
  incoming: readonly T[],
): AttachmentBatchVerdict<T> {
  const accepted: T[] = [];
  const rejected: AttachmentBatchVerdict<T>['rejected'] = [];
  let count = existing.length;
  let total = existing.reduce(
    (sum, entry) => sum + (entry.sizeBytes ?? 0), 0);
  for (const file of incoming) {
    if (count >= MAX_ATTACHMENTS_PER_MESSAGE) {
      rejected.push({ file, reason: 'too-many' });
    } else if (file.sizeBytes > MAX_ATTACHMENT_FILE_BYTES) {
      rejected.push({ file, reason: 'file-too-large' });
    } else if (total + file.sizeBytes > MAX_MESSAGE_ATTACHMENT_BYTES) {
      rejected.push({ file, reason: 'message-too-large' });
    } else {
      accepted.push(file);
      count += 1;
      total += file.sizeBytes;
    }
  }
  return { accepted, rejected };
}

const PASTED_IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
};

/** A pasted screenshot often arrives nameless or as a generic
 *  "image.png"; give it a stable, recognizable card name. A real
 *  file name from the clipboard is kept as-is. */
export function pastedFileName(
  file: { name: string; type: string },
  now: Date = new Date(),
): string {
  const name = file.name?.trim();
  if (name && name.toLowerCase() !== 'image.png') return name;
  const extension = PASTED_IMAGE_EXTENSIONS[file.type]
    ?? (file.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin');
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-')
    .slice(0, 15);
  return file.type.startsWith('image/')
    ? `pasted-image-${stamp}.${extension}`
    : `pasted-file-${stamp}.${extension}`;
}

export interface PastePlan {
  /** Files to attach (already renamed when the clipboard gave no
   *  usable name). */
  files: File[];
  /** Plain text to insert at the cursor alongside the files, or
   *  null when the paste is files-only or text-only (text-only
   *  pastes keep the editor's default handling). */
  insertText: string | null;
}

/**
 * Plan one paste event: images/files become attachment cards, and
 * when the clipboard carries both files and text the text is still
 * inserted — a mixed paste never loses either half.
 */
export function planPaste(
  clipboard: {
    files?: ArrayLike<File> | null;
    getData?: (type: string) => string;
  } | null | undefined,
  now: Date = new Date(),
): PastePlan {
  const rawFiles = clipboard?.files ? Array.from(clipboard.files) : [];
  const files = rawFiles.map((file) => {
    const name = pastedFileName(file, now);
    return name === file.name
      ? file
      : new File([file], name, { type: file.type });
  });
  if (files.length === 0) return { files, insertText: null };
  const text = clipboard?.getData?.('text/plain') ?? '';
  return { files, insertText: text ? text : null };
}

/** Slash system commands: executed by the composer host itself,
 *  never sent to the model as a skill pick, in the main chat and
 *  the side chat, local and cloud alike. */
export const SYSTEM_SLASH_COMMANDS = ['clear', 'prompt'] as const;
export type SystemSlashCommand = typeof SYSTEM_SLASH_COMMANDS[number];

export function isSystemSlashCommand(
  name: string | undefined | null,
): name is SystemSlashCommand {
  return name === 'clear' || name === 'prompt';
}

/** A draft that is exactly one system command (typed by hand rather
 *  than picked from the menu) executes the command instead of
 *  sending the literal text. Anything else is a normal message. */
export function parseSystemCommandText(
  text: string,
): SystemSlashCommand | null {
  const match = /^\/(clear|prompt)$/.exec(text.trim());
  return match ? match[1] as SystemSlashCommand : null;
}

export interface MentionFileOption {
  /** Local: "<rootIndex>:<relative path>"; cloud bound repository:
   *  "repo:<repository-relative path>". */
  id: string;
  label: string;
  desc?: string;
}

export function isFileMentionId(id: unknown): id is string {
  return typeof id === 'string'
    && (/^\d+:/.test(id) || id.startsWith('repo:'));
}

export function isCloudFileMentionId(id: string): boolean {
  return id.startsWith('repo:');
}

export interface MentionOption {
  id: string;
  label: string;
  desc?: string;
  type: 'search' | 'knowledge' | 'skill' | 'file' | 'truncated';
  /** Truncation notice row: visible, never selectable. */
  disabled?: boolean;
}

/** Whether one more @ reference card fits the per-message count
 *  cap. Failed cards do not consume a slot (the user can remove
 *  another card and retry); every ready/uploading card, reference
 *  or picked file, does. */
export function referenceFitsCap(
  existing: ReadonlyArray<{ status?: string }>,
): boolean {
  return existing.filter((entry) => entry.status !== 'failed').length
    < MAX_ATTACHMENTS_PER_MESSAGE;
}

/** Reconcile editor @ file mentions with reference cards. Only a
 *  mention the editor previously reported can delete its card by
 *  disappearing: a card restored after a failed send (its mention
 *  node is gone from the restored plain text) survives later
 *  keystrokes until the user removes the card itself. */
export function mentionReferenceSync(
  seen: ReadonlySet<string>,
  reported: readonly string[],
): { removed: string[]; nextSeen: Set<string> } {
  const wanted = new Set(reported);
  return {
    removed: [...seen].filter((path) => !wanted.has(path)),
    nextSeen: wanted,
  };
}

/**
 * One @ menu shape everywhere: web search, knowledge, skills, then
 * workspace files. Local files come from the bound folders, cloud
 * files from the bound repository (absent when nothing is bound);
 * skills come from the host catalog locally and the installed list
 * in the cloud. Only the sources differ, never the shape.
 */
export function buildMentionOptions(input: {
  query: string;
  searchLabel: string;
  searchDesc: string;
  knowledgeLabel: string;
  knowledgeDesc: string;
  skills: ReadonlyArray<{ name: string; description?: string }>;
  files: readonly MentionFileOption[];
  /** The file source itself was capped while listing (count/depth),
   *  so matches may be missing beyond the shown rows. */
  filesTruncated?: boolean;
  truncatedMatchesLabel?: (shown: number, total: number) => string;
  truncatedSourceLabel?: string;
}): MentionOption[] {
  const q = input.query.trim().toLowerCase();
  const matches = (label: string) => label.toLowerCase().includes(q);
  const fixed: MentionOption[] = [
    {
      id: 'search', label: input.searchLabel,
      desc: input.searchDesc, type: 'search' as const,
    },
    {
      id: 'internal', label: input.knowledgeLabel,
      desc: input.knowledgeDesc, type: 'knowledge' as const,
    },
  ].filter((option) => matches(option.label));
  const skills = input.skills
    .filter((skill) => matches(skill.name))
    .map((skill): MentionOption => ({
      id: `skill:${skill.name}`, label: skill.name,
      desc: skill.description, type: 'skill',
    }));
  const matchedFiles = input.files
    .filter((file) => matches(file.label)
      || (file.desc ? matches(file.desc) : false));
  const files = matchedFiles
    .slice(0, 30)
    .map((file): MentionOption => ({ ...file, type: 'file' }));
  // Truncation is visible, never silent: a disabled notice row
  // says more matches exist (or the source listing was capped)
  // instead of presenting a partial list as complete.
  const notices: MentionOption[] = [];
  if (matchedFiles.length > files.length
      && input.truncatedMatchesLabel) {
    notices.push({
      id: '__mention_truncated_matches__',
      label: input.truncatedMatchesLabel(
        files.length, matchedFiles.length),
      type: 'truncated', disabled: true,
    });
  }
  if (input.filesTruncated && input.truncatedSourceLabel) {
    notices.push({
      id: '__mention_truncated_source__',
      label: input.truncatedSourceLabel,
      type: 'truncated', disabled: true,
    });
  }
  return [...fixed, ...skills, ...files, ...notices];
}

/** Queue list label for one waiting send: first text line, else the
 *  attachment names, else the command. Never blank. */
export function queuedMessageLabel(input: {
  text?: string;
  attachmentNames?: readonly string[];
  command?: SystemSlashCommand;
}): string {
  const line = input.text?.split(/\r?\n/)[0]?.trim();
  if (line) return line.length > 80 ? `${line.slice(0, 80)}…` : line;
  if (input.attachmentNames?.length) {
    return input.attachmentNames.join(', ');
  }
  if (input.command) return `/${input.command}`;
  return '…';
}
