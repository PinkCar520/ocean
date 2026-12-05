import { createHash } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { StoredSession } from './session-store.js';

const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export interface JournalOrigin {
  messageCount: number;
  headUuid: string | null;
  digest: string;
  revision: number;
}
export interface TerminalJournal {
  toolCallId: string;
  toolName: string;
  input: unknown;
  inputDigest: string;
  output: unknown;
  origin?: JournalOrigin;
}

export function journalOrigin(session: StoredSession): JournalOrigin {
  return { messageCount: session.messages.length, headUuid: session.messageChain?.headUuid ?? null,
    digest: digest(session.messages), revision: session.revision ?? 0 };
}

function matchesOrigin(session: StoredSession, origin: JournalOrigin, exact: boolean): boolean {
  if (!origin || !Number.isSafeInteger(origin.messageCount) || origin.messageCount < 0 ||
      origin.messageCount > session.messages.length ||
      (exact && origin.messageCount !== session.messages.length) ||
      !Number.isSafeInteger(origin.revision) || origin.revision < 0 ||
      origin.digest !== digest(session.messages.slice(0, origin.messageCount))) return false;
  // UUID distinguishes a rewritten/cleared branch from equal message content.
  // Empty or pre-UUID histories have no stable anchor: require exact revision.
  if (origin.headUuid === null) return origin.messageCount === session.messages.length &&
    origin.revision === (session.revision ?? 0);
  return session.messageChain?.entries[origin.messageCount - 1]?.uuid === origin.headUuid;
}

function resultMessage(journal: TerminalJournal): ModelMessage {
  return { role: 'tool', content: [{ type: 'tool-result', toolCallId: journal.toolCallId,
    toolName: journal.toolName, output: journal.output }] } as ModelMessage;
}

/** Adapt reference recoverOrphanedParallelToolResults to Ocean's linear
 * transaction transcript. Never select off-chain messages merely by ID.
 * Recover a complete outstanding tail group in call order, using terminal
 * journal evidence only. A missing call needs its original committed head.
 * Legacy journals without an origin can fill a matching existing call, but
 * cannot create new history from an unanchored result.
 * This is a read-only display/legacy projection, not Core repair or replay.
 */
export function recoverOrphanedParallelToolResults(session: StoredSession,
  journals: readonly TerminalJournal[]): ModelMessage[] {
  const messages = session.messages;
  const calls = new Map<string, { name: string; input: unknown; index: number }>();
  const results = new Set<string>();
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === 'tool-call') calls.set(part.toolCallId, { name: part.toolName, input: part.input, index });
      else if (part.type === 'tool-result') results.add(part.toolCallId);
    }
  }
  const byId = new Map(journals.map(journal => [journal.toolCallId, journal]));
  const pending = [...calls].filter(([id]) => !results.has(id));
  if (pending.length) {
    // Only a tail group can be repaired by appending. Never move a result
    // past a subsequent user/assistant message, or partially restore a batch.
    const anchor = pending[0][1].index;
    if (pending.some(([, call]) => call.index !== anchor) ||
        messages.slice(anchor + 1).some(message => message.role !== 'tool')) return messages;
    const recovered: ModelMessage[] = [];
    for (const [id, call] of pending) {
      const receipt = byId.get(id);
      if (!receipt || receipt.toolName !== call.name || receipt.inputDigest !== digest(call.input) ||
          (receipt.origin !== undefined && !matchesOrigin(session, receipt.origin, false))) return messages;
      recovered.push(resultMessage(receipt));
    }
    return [...messages, ...recovered];
  }
  const recovered: ModelMessage[] = [];
  // Do not synthesize new calls after an unrelated assistant response.
  const tail = messages.at(-1);
  if (tail && tail.role !== 'user' && tail.role !== 'tool') return messages;
  for (const receipt of journals) {
    if (calls.has(receipt.toolCallId) || results.has(receipt.toolCallId) ||
        !receipt.origin || !matchesOrigin(session, receipt.origin, true)) continue;
    recovered.push({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: receipt.toolCallId,
      toolName: receipt.toolName, input: receipt.input }] }, resultMessage(receipt));
  }
  return recovered.length ? [...messages, ...recovered] : messages;
}
