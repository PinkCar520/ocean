import { realpathSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { applyPermissionUpdates, parseSessionPermissionUpdate, hasSuspiciousWindowsPathPattern, type SessionPermissionContext } from '@ocean/core';

/** In-memory permission context, isolated by canonical workspace and session.
 * Only trusted Host/user command paths may call update. Tool inputs cannot
 * establish working directories or permission modes.
 */
/** Resolve an explicitly granted existing directory without accepting a drive root. */
export function resolveWorkingDirectory(value: string, workspace: string, home: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || hasSuspiciousWindowsPathPattern(value)) throw new Error('Invalid working directory.');
  const expanded = value === '~' ? home : /^~[/\\]/.test(value) ? path.join(home, value.slice(2)) : value;
  const canonical = realpathSync(path.resolve(workspace, expanded));
  if (!statSync(canonical).isDirectory() || canonical === path.parse(canonical).root ||
      hasSuspiciousWindowsPathPattern(canonical)) throw new Error('Unsafe additional working directory.');
  return canonical;
}

const contexts = new Map<string, SessionPermissionContext>();
const key = (workspace: string, sessionId: string) => JSON.stringify([realpathSync(workspace), sessionId]);
const empty = (): SessionPermissionContext => ({ settings: {}, additionalWorkingDirectories: new Map() });

export function readSessionPermissionContext(workspace: string, sessionId: string | undefined): SessionPermissionContext {
  return sessionId ? contexts.get(key(workspace, sessionId)) ?? empty() : empty();
}

export function updateSessionPermissionContext(workspace: string, sessionId: string, values: readonly unknown[]): SessionPermissionContext {
  if (!sessionId || values.length > 128) throw new Error('Invalid session permission update batch.');
  const updates = values.map(parseSessionPermissionUpdate).map(update => {
    if (update.type !== 'addDirectories') return update;
    const directories = update.directories.map(directory => {
      return resolveWorkingDirectory(directory, workspace, workspace);
    });
    return { ...update, directories };
  });
  const next = applyPermissionUpdates(readSessionPermissionContext(workspace, sessionId), updates);
  if (next.additionalWorkingDirectories.size > 128) throw new Error('Too many additional working directories.');
  contexts.set(key(workspace, sessionId), next);
  return next;
}

// Keep selection independent of the temporary read-only restriction.
export function transitionSessionPlanMode(workspace: string, sessionId: string, direction: 'enter' | 'exit'): void {
  const state = readSessionPermissionContext(workspace, sessionId);
  if (Boolean(state.planning) === (direction === 'enter')) throw new Error('Invalid Plan transition.');
  contexts.set(key(workspace, sessionId), { ...state, planning: direction === 'enter' });
}

export function clearSessionPermissionContext(workspace: string, sessionId: string): void {
  const id = key(workspace, sessionId);
  if (contexts.get(id)?.planning) contexts.set(id, { ...empty(), planning: true });
  else contexts.delete(id);
}
