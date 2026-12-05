import { createHash } from 'node:crypto';
import { constants, openSync, readSync, fstatSync, closeSync, type Stats } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { ModelMessage } from 'ai';
import { assertMessageChain, type MessageChain, type MessageIdentity } from './messageChain.js';
import type { StoredSession } from './session-store.js';
import { createCompactBoundary, matchesCompactBoundary, isValidCompaction, type CompactBoundary } from './compactBoundary.js';

/** JSONL holds message bodies; the atomic JSON manifest selects the committed
 * byte prefix and head, not the latest physical line. */
export interface TranscriptPointer {
  version: 1;
  bytes: number;
  headUuid: string | null;
  messageCount: number;
  digest: string;
  compactBoundaryUuid?: string;
}
interface TranscriptEntry extends MessageIdentity {
  type: 'message';
  sessionId: string;
  message: ModelMessage;
}
export const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = () => new Error('Saved session transcript is inconsistent; manual recovery is required.');
const logPath = (manifest: string) => manifest + 'l';

function assertPrivateLog(stats: Stats): void {
  if (!stats.isFile() || stats.nlink !== 1 || (process.platform !== 'win32' &&
      ((stats.mode & 0o077) !== 0 || (process.getuid !== undefined && stats.uid !== process.getuid()))))
    throw invalid();
}
function assertPointer(pointer: TranscriptPointer): void {
  if (!pointer || pointer.version !== 1 || !Number.isSafeInteger(pointer.bytes) || pointer.bytes < 0 ||
      pointer.bytes > MAX_TRANSCRIPT_BYTES || !Number.isSafeInteger(pointer.messageCount) || pointer.messageCount < 0 ||
      (pointer.compactBoundaryUuid !== undefined && (typeof pointer.compactBoundaryUuid !== 'string' || !UUID.test(pointer.compactBoundaryUuid))) ||
      typeof pointer.digest !== 'string' || !/^[a-f0-9]{64}$/.test(pointer.digest) ||
      (pointer.messageCount === 0 ? pointer.headUuid !== null : typeof pointer.headUuid !== 'string' || !UUID.test(pointer.headUuid)))
    throw invalid();
}

/** Reference buildConversationChain: walk backwards from the selected leaf.
 * Ocean uses the committed leaf and rejects incomplete chains. */
export function buildConversationChain(entries: ReadonlyMap<string, TranscriptEntry>, headUuid: string | null): TranscriptEntry[] {
  const chain: TranscriptEntry[] = [];
  const seen = new Set<string>();
  for (let cursor = headUuid; cursor !== null;) {
    const entry = entries.get(cursor);
    if (!entry || seen.has(cursor)) throw invalid();
    seen.add(cursor);
    chain.push(entry);
    cursor = entry.parentUuid;
  }
  return chain.reverse();
}
function readCommittedBytes(file: string, bytes: number): Buffer {
  if (!bytes) return Buffer.alloc(0);
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = fstatSync(fd);
    assertPrivateLog(stats);
    if (stats.size < bytes) throw invalid();
    const data = Buffer.alloc(bytes);
    let offset = 0;
    while (offset < bytes) {
      const n = readSync(fd, data, offset, bytes - offset, offset);
      if (!n) throw invalid();
      offset += n;
    }
    return data;
  } finally { closeSync(fd); }
}

/** Shared with the synchronous permission-bound session memory reader.
 * Legacy inline snapshots are left unchanged on read. */
export function hydrateSessionTranscript(file: string, raw: StoredSession): StoredSession {
  if (raw?.transcript === undefined) return raw;
  try {
    if (raw.version !== 1 || raw.id !== basename(file, '.json') || !/^[a-zA-Z0-9_-]{1,64}$/.test(raw.id) ||
        Object.hasOwn(raw, 'messages') || Object.hasOwn(raw, 'messageChain') || Object.hasOwn(raw, 'compactBoundary')) throw invalid();
    const pointer = raw.transcript;
    assertPointer(pointer);
    const data = readCommittedBytes(logPath(file), pointer.bytes);
    if (data.length && data[data.length - 1] !== 10) throw invalid();
    const entries = new Map<string, TranscriptEntry>();
    const boundaries = new Map<string, CompactBoundary>();
    for (const line of data.toString('utf8').split('\n').slice(0, -1)) {
      const entry = JSON.parse(line) as TranscriptEntry | CompactBoundary;
      if (entry?.type === 'compact_boundary') {
        if (entry.version !== 1 || entry.sessionId !== raw.id || typeof entry.uuid !== 'string' || !UUID.test(entry.uuid) ||
            entries.has(entry.uuid) || boundaries.has(entry.uuid) || entry.parentUuid !== null ||
            !entries.has(entry.logicalParentUuid) || !entries.has(entry.coveredHeadUuid)) throw invalid();
        boundaries.set(entry.uuid, entry);
        continue;
      }
      if (!entry || entry.type !== 'message' || entry.sessionId !== raw.id ||
          typeof entry.uuid !== 'string' || !UUID.test(entry.uuid) || entries.has(entry.uuid) || boundaries.has(entry.uuid) ||
          (entry.parentUuid !== null && !entries.has(entry.parentUuid)) ||
          !entry.message || !['user', 'assistant', 'system', 'tool'].includes(entry.message.role) ||
          entry.digest !== digest(entry.message)) throw invalid();
      entries.set(entry.uuid, entry);
    }
    const chain = buildConversationChain(entries, pointer.headUuid);
    const messages = chain.map(entry => entry.message);
    if (messages.length !== pointer.messageCount || digest(messages) !== pointer.digest) throw invalid();
    const messageChain: MessageChain = { version: 1, sessionId: raw.id, headUuid: pointer.headUuid,
      entries: chain.map(({ uuid, parentUuid, digest }) => ({ uuid, parentUuid, digest })) };
    assertMessageChain(raw.id, messages, messageChain);
    const compactBoundary = pointer.compactBoundaryUuid === undefined ? undefined : boundaries.get(pointer.compactBoundaryUuid);
    if (pointer.compactBoundaryUuid !== undefined && !matchesCompactBoundary(compactBoundary, messageChain, messages, raw.compaction)) throw invalid();
    return { ...raw, messages, messageChain, compactBoundary };
  } catch { throw invalid(); }
}

/** Reference recordTranscript's recorded-prefix algorithm. Caller holds the
 * writer lock. Sync only the new suffix before publishing the manifest.
 * Uncommitted tails are ignored on read and truncated on next append. */
export async function recordTranscript(file: string, previous: StoredSession | undefined,
  next: StoredSession): Promise<TranscriptPointer> {
  const chain = next.messageChain;
  if (!chain) throw invalid();
  assertMessageChain(next.id, next.messages, chain);
  const prior = previous?.transcript;
  if (prior) assertPointer(prior);
  const committedBytes = prior?.bytes ?? 0;
  let prefix = 0;
  if (prior && previous?.messageChain) {
    while (prefix < chain.entries.length &&
      chain.entries[prefix].uuid === previous.messageChain.entries[prefix]?.uuid) prefix++;
  }
  let suffix = chain.entries.slice(prefix).map((entry, offset) =>
    JSON.stringify({ type: 'message', sessionId: next.id, ...entry, message: next.messages[prefix + offset] }) + '\n').join('');
  // Keep historical boundary records; only the manifest selects the live one.
  // New/forked/rewritten histories receive a fresh boundary as necessary.
  next.compactBoundary = undefined;
  if (isValidCompaction(next.messages, next.compaction)) {
    if (prior?.compactBoundaryUuid && matchesCompactBoundary(previous?.compactBoundary, chain, next.messages, next.compaction)) {
      next.compactBoundary = previous?.compactBoundary;
    } else {
      next.compactBoundary = createCompactBoundary(chain, next.compaction);
      suffix += JSON.stringify(next.compactBoundary) + '\n';
    }
  } else {
    // An invalidated legacy summary must never reappear after clear/rewrite.
    delete next.compaction;
  }
  const payload = Buffer.from(suffix, 'utf8');
  const bytes = committedBytes + payload.length;
  if (bytes > MAX_TRANSCRIPT_BYTES) throw new Error('Session transcript exceeds local history storage limit.');
  if (payload.length) {
    const handle = await open(logPath(file), constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const stats = await handle.stat();
      assertPrivateLog(stats);
      if (stats.size < committedBytes) throw invalid();
      if (stats.size > committedBytes) await handle.truncate(committedBytes);
      let offset = 0;
      while (offset < payload.length) {
        const { bytesWritten } = await handle.write(payload, offset, payload.length - offset, committedBytes + offset);
        if (!bytesWritten) throw new Error('Session transcript write did not advance');
        offset += bytesWritten;
      }
      await handle.sync();
    } finally { await handle.close(); }
    try { const directory = await open(dirname(file), 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    } catch { /* platform-specific directory fsync limitations */ }
  }
  return { version: 1, bytes, headUuid: chain.headUuid, messageCount: next.messages.length, digest: digest(next.messages),
    ...(next.compactBoundary && { compactBoundaryUuid: next.compactBoundary.uuid }) };
}
