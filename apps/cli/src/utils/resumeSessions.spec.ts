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


it('discovers other projects only as metadata, keeps load and tag workspace-scoped, and escapes shell guidance', async () => {
  const { crossProjectResumeCommand, filterResumeCatalog } = await import('./resumeSessions.js');
  const root = await mkdtemp(join(tmpdir(), 'ocean-resume-catalog-'));
  const store = new SessionStore(join(root, 'sessions'));
  const first = join(root, 'first'), second = join(root, "other's project");
  try {
    const a = await store.create(first, 'First');
    const b = await store.create(second, 'Second');
    await store.save(a.id, first, [{ role: 'user', content: 'visible' }]);
    await store.save(b.id, second, [{ role: 'user', content: 'private other project' }]);
    await store.tagForResume(a.id, first, 'release');
    const own = await store.listResumeCatalog(first, [], false);
    expect(own.map(x => x.id)).toEqual([a.id]);
    const related = await store.listResumeCatalog(first, [second], false);
    const all = await store.listResumeCatalog(first, [], true);
    expect(related).toEqual(all);
    expect(all.find(x => x.id === b.id)?.messages).toBeUndefined();
    expect(all.find(x => x.id === a.id)?.messages).toHaveLength(1);
    expect(filterResumeCatalog(all, '', undefined, undefined, 'release').map(x => x.id)).toEqual([a.id]);
    await expect(store.tagForResume(b.id, first, 'no')).rejects.toThrow('different workspace');
    await expect(store.openInteractive(first, { resume: 'First' })).resolves.toMatchObject({ id: a.id });
    expect(crossProjectResumeCommand(second, b.id)).toContain("'\\''");
    expect(() => crossProjectResumeCommand('/tmp/test\nbad', b.id)).toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
