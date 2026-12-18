import { z } from 'zod';

/**
 * CLI session sync contract (phase 2, item 2.7).
 *
 * A local CLI session is invisible to the Gateway by default: nothing is
 * reported until the user explicitly enables sync for that one session.
 * Enabling sync uploads a whitelisted snapshot (message text plus tool
 * activity names/outcomes only) to the Gateway so the session appears in
 * the unified conversation list. Disabling sync removes the session from
 * that list and deletes the synced message copy on the Gateway; the local
 * transcript stays the source of truth and re-enabling re-uploads it.
 *
 * Field whitelist, enforced by the strict schemas below on both sides:
 * message role/text and tool name + ok flag. Tool input, tool output,
 * reasoning, attachments, file paths and credentials never cross.
 */

export const CLI_SYNC_MAX_MESSAGES = 500;
export const CLI_SYNC_MAX_MESSAGE_CHARS = 20_000;
export const CLI_SYNC_MAX_TOTAL_CHARS = 1_000_000;
export const CLI_SYNC_MAX_TOOL_ACTIVITY = 100;

export const cliSessionIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid CLI session id');

export const cliSyncToolActivitySchema = z
  .object({
    toolName: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
    ok: z.boolean(),
  })
  .strict();
export type CliSyncToolActivity = z.infer<typeof cliSyncToolActivitySchema>;

export const cliSyncMessageSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(CLI_SYNC_MAX_MESSAGE_CHARS),
    toolActivity: z
      .array(cliSyncToolActivitySchema)
      .max(CLI_SYNC_MAX_TOOL_ACTIVITY)
      .optional(),
  })
  .strict();
export type CliSyncMessage = z.infer<typeof cliSyncMessageSchema>;

export const cliSyncSnapshotSchema = z
  .object({
    cliSessionId: cliSessionIdSchema,
    spaceId: z.string().min(1).max(128).optional(),
    title: z.string().trim().min(1).max(200),
    messages: z.array(cliSyncMessageSchema).max(CLI_SYNC_MAX_MESSAGES),
  })
  .strict()
  .refine(
    (snapshot) =>
      snapshot.messages.reduce((sum, message) => sum + message.content.length, 0) <=
      CLI_SYNC_MAX_TOTAL_CHARS,
    'Synced snapshot exceeds the total size limit',
  );
export type CliSyncSnapshot = z.infer<typeof cliSyncSnapshotSchema>;

const REDACTED = '[redacted]';

/**
 * Remove PEM private-key blocks with a linear scan (a regex over
 * uncontrolled text here is polynomial: many BEGIN markers without an
 * END marker backtrack quadratically).
 */
function scrubPrivateKeyBlocks(text: string): string {
  const beginMarker = 'PRIVATE KEY-----';
  let out = '';
  let cursor = 0;
  for (;;) {
    const begin = text.indexOf('-----BEGIN ', cursor);
    if (begin === -1) return out + text.slice(cursor);
    const headerEnd = text.indexOf(beginMarker, begin);
    if (headerEnd === -1) return out + text.slice(cursor);
    const header = text.slice(begin + '-----BEGIN '.length, headerEnd);
    if (header.length > 32 || !/^[A-Z ]*$/.test(header)) {
      out += text.slice(cursor, begin + 1);
      cursor = begin + 1;
      continue;
    }
    const endMarker = text.indexOf('-----END ', headerEnd);
    const footerEnd =
      endMarker === -1 ? -1 : text.indexOf(beginMarker, endMarker);
    if (footerEnd === -1) {
      // Unterminated block: redact from the BEGIN marker to the end.
      return out + text.slice(cursor, begin) + REDACTED;
    }
    out += text.slice(cursor, begin) + REDACTED;
    cursor = footerEnd + beginMarker.length;
  }
}

/**
 * Best-effort credential scrub for synced text. Message text is only ever
 * uploaded after explicit per-session opt-in, but a pasted secret must not
 * ride along: exact known secret values (e.g. the CLI's own API key) and
 * common credential shapes are replaced before upload, and the Gateway
 * applies the same scrub again before storing.
 */
export function scrubCliSyncText(
  text: string,
  knownSecrets: readonly string[] = [],
): string {
  let out = text;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 8) out = out.split(secret).join(REDACTED);
  }
  out = scrubPrivateKeyBlocks(out)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`)
    .replace(/\bocean_sk_[A-Za-z0-9_-]{8,}/g, REDACTED)
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED)
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED)
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, REDACTED)
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret)\b(\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
      `$1$2${REDACTED}`,
    );
  return out;
}

/** Apply the credential scrub to every text field of a snapshot. */
export function scrubCliSyncSnapshot(
  snapshot: CliSyncSnapshot,
  knownSecrets: readonly string[] = [],
): CliSyncSnapshot {
  return {
    ...snapshot,
    title: scrubCliSyncText(snapshot.title, knownSecrets),
    messages: snapshot.messages.map((message) => ({
      ...message,
      content: scrubCliSyncText(message.content, knownSecrets),
    })),
  };
}
