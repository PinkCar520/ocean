import { realpathSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { applyPermissionUpdates, parseSessionPermissionUpdate, hasSuspiciousWindowsPathPattern, type SessionPermissionContext } from '@ocean/core';

/** In-memory permission context, isolated by canonical workspace and session.
 * Only trusted Host/user command paths may call update. Tool inputs cannot
 * establish working directories or permission modes.
 */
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
      const canonical = realpathSync(directory);
      if (!statSync(canonical).isDirectory() || canonical === path.parse(canonical).root ||
          hasSuspiciousWindowsPathPattern(canonical)) throw new Error('Unsafe additional working directory.');
      return canonical;
    });
    return { ...update, directories };
  });
  const next = applyPermissionUpdates(readSessionPermissionContext(workspace, sessionId), updates);
  if (next.additionalWorkingDirectories.size > 128) throw new Error('Too many additional working directories.');
  contexts.set(key(workspace, sessionId), next);
  return next;
}

export function clearSessionPermissionContext(workspace: string, sessionId: string): void {
  contexts.delete(key(workspace, sessionId));
}
