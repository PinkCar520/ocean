import { realpathSync, statSync } from 'node:fs';
import * as path from 'node:path';
import type { PermissionMode } from '@ocean/core/permission-policy';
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

/** Trusted Host transition; reuse the existing session reducer. No model
 * arguments may choose the restoration mode. */
export function transitionSessionPlanMode(workspace:string, sessionId:string, current:PermissionMode, direction:'enter'|'exit'):PermissionMode {
  const state=readSessionPermissionContext(workspace,sessionId);
  if(direction==='enter' && current==='plan' || direction==='exit' && current!=='plan')throw new Error('Invalid Plan mode transition.');
  const next:PermissionMode=direction==='enter'?'plan':state.prePlanMode??'default';
  const updated=applyPermissionUpdates(state,[{type:'setMode',mode:next,destination:'session'}]);
  contexts.set(key(workspace,sessionId),{...updated,prePlanMode:direction==='enter' && current!=='plan'?current:undefined});
  return next;
}

export function clearSessionPermissionContext(workspace: string, sessionId: string): void {
  contexts.delete(key(workspace, sessionId));
}
