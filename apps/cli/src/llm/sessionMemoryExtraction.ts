import type { ModelMessage } from 'ai';
import { compactContext, contextTokens, type Compaction, type ContextBudgetOptions } from './compaction.js';
import { isValidSessionMemory, hasClosedToolPairs } from '../utils/compactBoundary.js';
import { coreReplyText, type SessionStore, type StoredSession } from '../utils/session-store.js';

// Reference SessionMemory/sessionMemoryUtils.ts. Keep the experimental
// feature opt-in, as the reference does. No second agent loop or database.
export const SESSION_MEMORY_THRESHOLDS = { initialTokens: 10000, updateTokens: 5000, toolCalls: 3 } as const;
export function sessionMemoryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true)$/i.test(env.OCEAN_SESSION_MEMORY ?? '');
}

function baseline(session: StoredSession): Compaction | undefined {
  const candidates = [session.sessionMemory, session.compaction].filter((value): value is Compaction => isValidSessionMemory(session.messages, value));
  return candidates.sort((a, b) => b.covered - a.covered)[0];
}

export function shouldExtractSessionMemory(session: StoredSession): boolean {
  if (session.subagent || session.coreTurn?.ownerPid !== undefined || !session.messages.length ||
      !hasClosedToolPairs(session.messages)) return false;
  const previous = baseline(session);
  const suffix = session.messages.slice(previous?.covered ?? 0);
  if (!suffix.length) return false;
  if (contextTokens(suffix) < (previous ? SESSION_MEMORY_THRESHOLDS.updateTokens : SESSION_MEMORY_THRESHOLDS.initialTokens)) return false;
  const toolCalls = suffix.reduce((count, message) => count + (message.role === 'assistant' && Array.isArray(message.content)
    ? message.content.filter(part => part.type === 'tool-call').length : 0), 0);
  const last = session.messages.at(-1);
  return toolCalls >= SESSION_MEMORY_THRESHOLDS.toolCalls || coreReplyText(last) !== undefined;
}

/** Called only after a settled user turn by local CLI hosts. A bounded
 * tool-free summary is best-effort; failure never changes the turn result.
 * The candidate is fenced against concurrent edits and never authorizes tools. */
export async function maybeExtractSessionMemory(options: ContextBudgetOptions & {
  store: SessionStore; session: StoredSession; model: any; summaryModel?: any; systemPrompt: string;
  signal?: AbortSignal; verifyTrust?: () => void; enabled?: boolean;
}): Promise<StoredSession> {
  const { store, session } = options;
  if (!(options.enabled ?? sessionMemoryEnabled()) || options.signal?.aborted || !shouldExtractSessionMemory(session) ||
      coreReplyText(session.messages.at(-1)) === undefined) return session;
  try {
    options.verifyTrust?.();
    const signal = AbortSignal.any([AbortSignal.timeout(15000), ...(options.signal ? [options.signal] : [])]);
    if (await store.hasUnresolvedToolOutcome(session.id, session.workspace)) return session;
    let saved = session;
    await compactContext(session.messages, {
      ...options, signal, scope: session.id + ':memory', previous: baseline(session),
      manual: {}, memoryExtraction: true, boundary: 'any',
      projectToolBatches: messages => store.projectToolBatches(session.id, session.workspace, messages, signal),
      persist: async candidate => {
        signal.throwIfAborted();
        options.verifyTrust?.();
        saved = await store.saveSessionMemory(session.id, session.workspace, candidate, session.revision ?? 0);
      },
    });
    return saved;
  } catch {
    // Best-effort extraction never makes a completed user turn fail.
    return session;
  }
}
