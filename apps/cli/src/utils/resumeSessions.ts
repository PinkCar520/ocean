import type { SessionStore, StoredSession } from './session-store.js';

/** Session selection is a user-only projection of the existing durable store.
 * Never broaden the workspace authorization or load a child agent as a root. */
export function safeSessionText(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
}

export function resumableSessions(sessions: readonly StoredSession[], currentId?: string): StoredSession[] {
  return sessions.filter(session => session.id !== currentId && !session.subagent
    && session.messages.length > 0 && typeof session.title === 'string');
}

export function searchResumeSessions(sessions: readonly StoredSession[], query: string): StoredSession[] {
  const needle = query.trim().toLowerCase();
  return sessions.filter(session => !needle || [session.title, session.id, session.worktree?.branch ?? '']
    .some(value => safeSessionText(value).toLowerCase().includes(needle)));
}

export async function resolveResumeSession(store: SessionStore, workspace: string, argument: string): Promise<StoredSession> {
  const value = argument.trim();
  if (!value) throw new Error('A session id or title is required.');
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(value)) {
    try {
      const session = await store.load(value, workspace);
      if (session.subagent) throw new Error('Cannot resume a child agent as a root session.');
      return session;
    } catch (error) {
      // Only a missing id permits title resolution. Trust, integrity and
      // workspace errors must never fall through to another conversation.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const matches = resumableSessions(await store.list(workspace)).filter(session => session.title === value);
  if (matches.length > 1) throw new Error('Multiple sessions match this title. Use /resume to choose a session.');
  if (!matches.length) throw new Error('Session not found. Use /resume to choose a session.');
  const session = await store.load(matches[0].id, workspace);
  if (session.subagent) throw new Error('Cannot resume a child agent as a root session.');
  return session;
}
