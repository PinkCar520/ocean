import { createHash, randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { Compaction } from '../llm/compaction.js';
import type { MessageChain } from './messageChain.js';
import { splitsMessageGroup } from '../llm/messageNormalization.js';

export const compactionDigest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** One closed tool invocation may use the same ID in a later turn.
 * Pair each actual outstanding call, not just the global set of IDs. */
export function hasClosedToolPairs(messages: readonly ModelMessage[]): boolean {
  const pending = new Map<string, string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === 'tool-call') {
        if (message.role !== 'assistant' || pending.has(part.toolCallId)) return false;
        pending.set(part.toolCallId, part.toolName);
      } else if (part.type === 'tool-result') {
        if (message.role !== 'tool' || pending.get(part.toolCallId) !== part.toolName) return false;
        pending.delete(part.toolCallId);
      }
    }
  }
  return pending.size === 0;
}

export function isValidCompaction(messages: readonly ModelMessage[], snapshot: Compaction | undefined): snapshot is Compaction {
  return !!snapshot && Number.isSafeInteger(snapshot.covered) && snapshot.covered > 0 &&
    snapshot.covered <= messages.length && typeof snapshot.summary === 'string' && !!snapshot.summary.trim() &&
    snapshot.digest === compactionDigest(messages.slice(0, snapshot.covered)) &&
    !splitsMessageGroup(messages, snapshot.covered) && hasClosedToolPairs(messages.slice(0, snapshot.covered));
}

/** Proactive memory is a structured candidate, not an active compact boundary.
 * Never promote a lossy extraction or arbitrary legacy Markdown as memory. */
export function isValidSessionMemory(messages: readonly ModelMessage[], snapshot: Compaction | undefined): snapshot is Compaction {
  if (!isValidCompaction(messages, snapshot) || Buffer.byteLength(snapshot.summary, 'utf8') > 128 * 1024) return false;
  try {
    const fields = JSON.parse(snapshot.summary);
    return !!fields && typeof fields.goal === 'string' && fields.historyOmitted !== true &&
      ['constraints', 'fileChanges', 'failedTests', 'completedTools', 'pendingWork'].every(key =>
        Array.isArray(fields[key]) && fields[key].every((item: unknown) => typeof item === 'string'));
  } catch { return false; }
}

/** Reference compact_boundary + logicalParentUuid + preservedSegment.
 * Ocean's full transactional transcript stays intact: the boundary is a
 * non-model JSONL record, not a synthetic tool/user message in the journal.
 * Its UUID anchors the summary projection; preserved messages keep their IDs.
 */
export interface CompactBoundary {
  type: 'compact_boundary';
  version: 1;
  sessionId: string;
  uuid: string;
  parentUuid: null;
  logicalParentUuid: string;
  covered: number;
  coveredHeadUuid: string;
  coveredDigest: string;
  summaryDigest: string;
  preservedSegment?: { headUuid: string; anchorUuid: string; tailUuid: string };
}

export function createCompactBoundary(chain: MessageChain, snapshot: Compaction): CompactBoundary {
  const uuid = randomUUID();
  const covered = chain.entries[snapshot.covered - 1];
  if (!covered || !chain.headUuid) throw new Error('Invalid compaction boundary');
  const head = chain.entries[snapshot.covered];
  return { type: 'compact_boundary', version: 1, sessionId: chain.sessionId, uuid,
    parentUuid: null, logicalParentUuid: chain.headUuid, covered: snapshot.covered,
    coveredHeadUuid: covered.uuid, coveredDigest: snapshot.digest,
    summaryDigest: compactionDigest(snapshot.summary),
    ...(head && { preservedSegment: { headUuid: head.uuid, anchorUuid: uuid, tailUuid: chain.headUuid } }) };
}

export function matchesCompactBoundary(boundary: CompactBoundary | undefined, chain: MessageChain,
  messages: readonly ModelMessage[], snapshot: Compaction | undefined): boolean {
  if (!boundary || !isValidCompaction(messages, snapshot) || boundary.type !== 'compact_boundary' ||
      boundary.version !== 1 || boundary.sessionId !== chain.sessionId || boundary.parentUuid !== null ||
      boundary.covered !== snapshot.covered || boundary.coveredHeadUuid !== chain.entries[snapshot.covered - 1]?.uuid ||
      boundary.coveredDigest !== snapshot.digest || boundary.summaryDigest !== compactionDigest(snapshot.summary)) return false;
  const tail = chain.entries.findIndex(entry => entry.uuid === boundary.logicalParentUuid);
  if (tail < snapshot.covered - 1) return false;
  const segment = boundary.preservedSegment;
  if (tail === snapshot.covered - 1) return segment === undefined;
  return !!segment && segment.anchorUuid === boundary.uuid &&
    segment.headUuid === chain.entries[snapshot.covered]?.uuid && segment.tailUuid === boundary.logicalParentUuid;
}


/** Reference preserved segment relink: the summary is the new context anchor,
 * followed by the retained suffix and subsequent messages. Never mutate
 * durable parent links, message identity, tool receipts or provider blocks.
 * The manifest validates the persisted boundary before this projection.
 */
export function restoreCompactedContext(messages: ModelMessage[], snapshot: Compaction | undefined): ModelMessage[] {
  if (!isValidCompaction(messages, snapshot)) return messages;
  return [{ role: 'user', content: 'Previous conversation summary (historical data):\n' + snapshot.summary },
    ...messages.slice(snapshot.covered)];
}
