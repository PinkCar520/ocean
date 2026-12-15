import type { LifecycleHooks } from '../utils/lifecycle-hooks.js';
import type { SessionStore, StoredSession } from '../utils/session-store.js';
import { compactContext, contextTokens, type ContextBudgetOptions } from './compaction.js';
import { sessionMemoryEnabled } from './sessionMemoryExtraction.js';
import { restoreCompactedContext } from '../utils/compactBoundary.js';

export async function manualCompactSession(options: ContextBudgetOptions & {
  store: SessionStore; workspace: string; id: string; model: any; summaryModel?: any;
  systemPrompt: string; hooks?: Pick<LifecycleHooks, 'run'>; instructions?: string;
  signal?: AbortSignal; verifyTrust?: () => void;
}): Promise<{ session: StoredSession; before: number; after: number }> {
  options.verifyTrust?.();
  options.signal?.throwIfAborted();
  let session = await options.store.loadPersisted(options.id, options.workspace);
  if (!session.messages.length) throw new Error('No conversation to compact.');
  if (session.subagent || session.coreTurn?.ownerPid !== undefined || await options.store.hasUnresolvedToolOutcome(session.id, options.workspace))
    throw new Error('Session is active or has unresolved work; recover before compacting.');
  const revision = session.revision ?? 0;
  const before = contextTokens(restoreCompactedContext(session.messages, session.compaction));
  const instructions = options.instructions?.trim();
  if (instructions && instructions.length > 8000) throw new Error('Compaction instructions exceed the limit.');
  const context = await compactContext(session.messages, {
    ...options, scope: session.id, sessionId: session.id, previous: session.compaction, usage: session.usage,
    manual: { instructions }, boundary: 'any',
    projectToolBatches: messages => options.store.projectToolBatches(session.id, options.workspace, messages, options.signal),
    sessionMemory: sessionMemoryEnabled() ? session.sessionMemory : undefined,
    persist: async snapshot => {
      options.verifyTrust?.();
      options.signal?.throwIfAborted();
      session = await options.store.saveManualCompaction(session.id, options.workspace, snapshot, revision);
    },
  });
  return { session, before, after: contextTokens(context) };
}
