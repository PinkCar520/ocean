import { createHash, randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';

export interface MessageIdentity {
  uuid: string;
  parentUuid: string | null;
  digest: string;
}
export interface MessageChain {
  version: 1;
  sessionId: string;
  headUuid: string | null;
  entries: MessageIdentity[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = (message: ModelMessage) => createHash('sha256').update(JSON.stringify(message)).digest('hex');

/** Reference sessionStorage.ts recordTranscript / insertMessageChain:
 * preserve the recorded prefix, advance the parent cursor only for new
 * messages. Unlike reference JSONL, this first migration keeps the chain in
 * Ocean's atomic snapshot; no second authority or UI progress entries.
 *
 * A rewritten suffix receives fresh identities even if some text matches an
 * older message. Never deduplicate messages by content globally: identical
 * user requests or assistant replies at different positions are distinct.
 * The previous chain must have been validated by the SessionStore read path.
 */
export function advanceMessageChain(sessionId: string, previous: MessageChain | undefined,
  messages: readonly ModelMessage[]): MessageChain {
  if (previous && previous.sessionId !== sessionId) throw new Error('Message chain session mismatch');
  const entries: MessageIdentity[] = [];
  let parentUuid: string | null = null;
  let samePrefix = true;
  for (let i = 0; i < messages.length; i++) {
    const hash = digest(messages[i]);
    const prior = previous?.entries[i];
    if (samePrefix && prior && prior.digest === hash) {
      entries.push({ ...prior });
      parentUuid = prior.uuid;
    } else {
      samePrefix = false;
      const uuid = randomUUID();
      entries.push({ uuid, parentUuid, digest: hash });
      parentUuid = uuid;
    }
  }
  return { version: 1, sessionId, headUuid: parentUuid, entries };
}

/** Fail closed on a dangling parent, duplicate ID, mismatched content or
 * session stamp. Keep full ModelMessage data and provider metadata unchanged.
 * This is integrity/consistency checking, not authentication of local files.
 */
export function assertMessageChain(sessionId: string, messages: readonly ModelMessage[],
  chain: MessageChain): void {
  const invalid = () => new Error('Saved session message chain is inconsistent; manual recovery is required.');
  if (!chain || chain.version !== 1 || chain.sessionId !== sessionId ||
      !Array.isArray(chain.entries) || chain.entries.length !== messages.length) throw invalid();
  const seen = new Set<string>();
  let parentUuid: string | null = null;
  for (let i = 0; i < chain.entries.length; i++) {
    const entry = chain.entries[i];
    if (!entry || typeof entry.uuid !== 'string' || !UUID.test(entry.uuid) ||
        seen.has(entry.uuid) || entry.parentUuid !== parentUuid ||
        entry.digest !== digest(messages[i])) throw invalid();
    seen.add(entry.uuid);
    parentUuid = entry.uuid;
  }
  if (chain.headUuid !== parentUuid) throw invalid();
}
