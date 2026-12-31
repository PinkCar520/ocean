import type { SessionStore, StoredSession, ResumeCatalogEntry } from './session-store.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as path from 'node:path';
import { realpath } from 'node:fs/promises';

/** Session selection is a user-only projection of the existing durable store.
 * Never broaden the workspace authorization or load a child agent as a root. */
export function safeSessionText(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
}

export function resumableSessions(sessions: readonly StoredSession[], currentId?: string): StoredSession[] {
  return sessions.filter(session => session.id !== currentId && !session.subagent && !session.sideChat
    && !session.archivedAt
    && session.messages.length > 0 && typeof session.title === 'string');
}

export function searchResumeSessions<T extends Pick<StoredSession, 'title' | 'id' | 'worktree' | 'gitBranch' | 'tag' | 'workspace'>>(sessions: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  return sessions.filter(session => !needle || [session.title, session.id, session.worktree?.branch ?? session.gitBranch ?? '', session.tag ?? '', session.workspace]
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

const git = promisify(execFile);
async function readGit(workspace: string, args: string[]): Promise<string | undefined> {
  // No shell, no repository hooks, no network or write operations.
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  try {
    const { stdout } = await git('git', args, { cwd: workspace, timeout: 2500, maxBuffer: 256 * 1024, encoding: 'utf8', env: { ...env, GIT_OPTIONAL_LOCKS: '0' } });
    return stdout;
  } catch { return undefined; }
}

export async function currentGitBranch(workspace: string): Promise<string | undefined> {
  return (await readGit(workspace, ['symbolic-ref', '--quiet', '--short', 'HEAD']))?.trim() || undefined;
}

export async function relatedWorktrees(workspace: string): Promise<string[]> {
  const output = await readGit(workspace, ['worktree', 'list', '--porcelain', '-z']);
  if (!output) return [];
  const roots = new Set<string>();
  for (const field of output.split('\0')) {
    if (!field.startsWith('worktree ')) continue;
    const value = field.slice(9);
    if (!path.isAbsolute(value)) continue;
    roots.add(path.resolve(value));
    try { roots.add(await realpath(value)); } catch { /* stale worktree, only discovery */ }
  }
  return [...roots];
}

export function filterResumeCatalog(entries: readonly ResumeCatalogEntry[], query: string, branch?: string, worktree?: string, tag?: string): ResumeCatalogEntry[] {
  return searchResumeSessions(entries, query).filter(entry =>
    (!branch || (entry.worktree?.branch ?? entry.gitBranch) === branch) &&
    (!worktree || path.resolve(entry.worktree?.path ?? entry.workspace) === worktree) &&
    (!tag || entry.tag === tag));
}

/** POSIX shell guidance only; never evaluated by Ocean. Refuse control characters
 * and invalid session IDs instead of displaying an ambiguous shell command. */
export function crossProjectResumeCommand(workspace: string, id: string): string {
  if (!path.isAbsolute(workspace) || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(workspace) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('Invalid resume location.');
  const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
  return 'cd ' + quote(workspace) + ' && ocean --resume ' + quote(id);
}


/** Verify the target is still a registered linked worktree of the same Git
 * repository. Catalog entries are not authority: recheck before Host teardown
 * and again after destination trust is established. */
export async function isRelatedResumeWorkspace(source: string, target: string): Promise<boolean> {
  try {
    if (!path.isAbsolute(target)) return false;
    const [from, to] = await Promise.all([realpath(source), realpath(target)]);
    if (from === to) return false;
    const roots = await relatedWorktrees(from);
    if (!roots.includes(to)) return false;
    const [a, b] = await Promise.all([
      readGit(from, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
      readGit(to, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    ]);
    if (!a?.trim() || !b?.trim()) return false;
    const [commonA, commonB] = await Promise.all([realpath(a.trim()), realpath(b.trim())]);
    return commonA === commonB && (await relatedWorktrees(to)).includes(from);
  } catch { return false; }
}

export type WorktreeResumeTarget = { workspace: string; id: string; sourceWorkspace: string };

/** Resolve a foreign candidate without loading its transcript. Only an
 * explicitly selected, currently registered same-repo worktree may restart
 * the interactive Host. Unrelated projects retain shell handoff. */
export async function relatedResumeTarget(store: SessionStore, source: string, argument: string): Promise<WorktreeResumeTarget | undefined> {
  const value = argument.trim();
  if (!value) return;
  const related = await relatedWorktrees(source);
  const catalog = await store.listResumeCatalog(source, related, false);
  const exact = catalog.filter(entry => entry.id === value);
  const matches = exact.length ? exact : catalog.filter(entry => entry.title === value);
  if (matches.length > 1) throw new Error('Multiple sessions match this title. Use /resume to choose a session.');
  const entry = matches[0];
  if (!entry || entry.workspace === path.resolve(source)) return;
  if (!await isRelatedResumeWorkspace(source, entry.workspace)) throw new Error('The selected worktree is no longer registered with this repository.');
  return { workspace: entry.workspace, id: entry.id, sourceWorkspace: source };
}
