import { expect, it, vi } from 'vitest';
import { runPostCompactCleanup } from './postCompactCleanup.js';

it('invalidates only the committed run before hooks and never rejects a saved boundary for a hook failure', async () => {
  const events: string[] = [];
  const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
  const run = vi.fn(async (event: string) => {
    events.push(event);
    if (event === 'PostCompact') throw new Error('fixture');
    return { blocked: false, reason: '' };
  });
  try {
    await runPostCompactCleanup({ trigger: 'auto', summary: 'saved', sessionId: 'fixture',
      hooks: { run }, invalidateRequestContext: () => { events.push('invalidate'); } });
    expect(events).toEqual(['invalidate', 'PostCompact', 'SessionStart']);
    expect(warn).toHaveBeenCalledOnce();
  } finally { warn.mockRestore(); }
});
