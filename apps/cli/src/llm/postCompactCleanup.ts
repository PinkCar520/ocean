import type { LifecycleHooks } from '../utils/lifecycle-hooks.js';

/** After a durable compact boundary, invalidate only the compacting run's
 * request-derived state. Keep Skill bindings, tool journals, permissions and
 * sibling sessions intact. Ocean reconstructs dynamic system/Skill context
 * from the host on the next request; do not clear unrelated process caches. */
export async function runPostCompactCleanup(options: {
  hooks?: Pick<LifecycleHooks, 'run'>;
  trigger: 'manual' | 'auto';
  summary: string;
  sessionId?: string;
  signal?: AbortSignal;
  invalidateRequestContext?: () => void;
}): Promise<void> {
  try { options.invalidateRequestContext?.(); }
  catch { /* Observers cannot roll back a committed boundary. */ }
  try {
    const post = await options.hooks?.run('PostCompact', {
      trigger: options.trigger, compact_summary: options.summary,
    }, options.signal);
    if (post?.blocked) console.error('PostCompact hook reported a failure after compaction was saved.');
  } catch {
    if (!options.signal?.aborted) console.error('PostCompact hook failed after compaction was saved.');
  }
  if (options.sessionId && options.hooks) {
    try {
      await options.hooks.run('SessionStart', { source: 'compact', session_id: options.sessionId }, options.signal);
    } catch {
      if (!options.signal?.aborted) console.error('SessionStart compact hook failed after compaction was saved.');
    }
  }
}
