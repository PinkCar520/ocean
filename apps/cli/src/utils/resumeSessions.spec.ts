import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SessionStore } from './session-store.js';
import { resumableSessions, resolveResumeSession, searchResumeSessions, safeSessionText } from './resumeSessions.js';

it('resolves stable ids and exact titles, rejects ambiguous titles and cross-workspace ids', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-resume-'));
  const store = new SessionStore(join(root, 'sessions'));
  const workspace = join(root, 'project');
  try {
    const a = await store.create(workspace, 'Fix checkout');
    const b = await store.create(workspace, 'Other');
    const child = await store.create(workspace, 'Child');
    for (const s of [a, b, child]) await store.save(s.id, workspace, [{ role: 'user', content: 'hello' }]);
    await store.saveSubagent(child.id, workspace, { parentSessionId: a.id, toolCallId: 'call', agent: 'test', inputDigest: 'digest', status: 'succeeded' });
    expect((await resolveResumeSession(store, workspace, a.id)).id).toBe(a.id);
    expect((await resolveResumeSession(store, workspace, 'Fix checkout')).id).toBe(a.id);
    expect(searchResumeSessions(resumableSessions(await store.list(workspace), b.id), 'checkout').map(s => s.id)).toEqual([a.id]);
    expect(resumableSessions(await store.list(workspace), b.id).map(s => s.id)).toEqual([a.id]);
    await expect(resolveResumeSession(store, workspace, child.id)).rejects.toThrow('child agent');
    await expect(resolveResumeSession(store, join(root, 'another'), a.id)).rejects.toThrow('different workspace');
    const updated = await store.renameForResume(b.id, workspace, 'Fix checkout');
    expect(updated.messages).toEqual([{ role: 'user', content: 'hello' }]);
    await expect(resolveResumeSession(store, workspace, 'Fix checkout')).rejects.toThrow('Multiple sessions');
    await expect(store.renameForResume(b.id, workspace, '\u001b[31m')).rejects.toThrow('Invalid session title');
    expect(safeSessionText('hello\u001b[31m')).not.toContain('\u001b');
  } finally { await rm(root, { recursive: true, force: true }); }
});
