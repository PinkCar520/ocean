import * as path from 'node:path';
import { applyPermissionSettingsUpdate, parsePermissionSettingsUpdate, type PermissionSettings, type PermissionSettingsUpdate, type PermissionMode } from '../permission-policy.js';
import { hasSuspiciousWindowsPathPattern } from './filesystem.js';

/** Reference PermissionUpdate session destination. Persistent settings continue
 * through the existing source-local permission-policy reducer.
 */
export type SessionPermissionUpdate =
  | (Omit<Extract<PermissionSettingsUpdate, { type: 'setMode' }>, 'destination'> & { destination: 'session' })
  | (Omit<Extract<PermissionSettingsUpdate, { behavior: unknown }>, 'destination'> & { destination: 'session' })
  | { type: 'addDirectories' | 'removeDirectories'; directories: readonly string[]; destination: 'session' };

export interface SessionPermissionContext {
  settings: PermissionSettings;
  /** Only the host may clear this restriction after plan review. */
  planning?: boolean;
  additionalWorkingDirectories: ReadonlyMap<string, { path: string; source: 'session' }>;
}

export function parseSessionPermissionUpdate(value: unknown): SessionPermissionUpdate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session permission update.');
  const update = value as Record<string, unknown>;
  if (update.destination !== 'session') throw new Error('Expected session permission destination.');
  if (update.type === 'addDirectories' || update.type === 'removeDirectories') {
    if (!Array.isArray(update.directories) || update.directories.length > 128 ||
        update.directories.some(directory => typeof directory !== 'string' || !path.isAbsolute(directory) ||
          directory.includes('\0') || hasSuspiciousWindowsPathPattern(directory) ||
          path.resolve(directory) === path.parse(path.resolve(directory)).root)) {
      throw new Error('Invalid session working directory.');
    }
    return {
      type: update.type,
      destination: 'session',
      directories: [...new Set((update.directories as string[]).map(directory => path.resolve(directory)))],
    };
  }
  // Use the shared rule parser and serialization; no separate rule grammar.
  const parsed = parsePermissionSettingsUpdate({ ...update, destination: 'localSettings' });
  return { ...parsed, destination: 'session' };
}

/** A pure reference-style reducer. The Host must obtain consent and resolve
 * directory identities before calling it; a returned state is not an OS grant.
 */
export function applyPermissionUpdate(
  context: SessionPermissionContext,
  update: SessionPermissionUpdate,
): SessionPermissionContext {
  switch (update.type) {
    case 'addDirectories':
    case 'removeDirectories': {
      const directories = new Map(context.additionalWorkingDirectories);
      for (const directory of update.directories) {
        if (update.type === 'addDirectories') directories.set(directory, { path: directory, source: 'session' });
        else directories.delete(directory);
      }
      return { ...context, additionalWorkingDirectories: directories };
    }
    case 'setMode':
      if (update.mode === 'plan') return { ...context, planning: true };
      return { ...context, settings: applyPermissionSettingsUpdate(context.settings, { ...update, destination: 'localSettings' }) };
    case 'addRules':
    case 'replaceRules':
    case 'removeRules':
      return { ...context, settings: applyPermissionSettingsUpdate(context.settings, { ...update, destination: 'localSettings' }) };
  }
}

export function applyPermissionUpdates(
  context: SessionPermissionContext,
  updates: readonly SessionPermissionUpdate[],
): SessionPermissionContext {
  return updates.reduce(applyPermissionUpdate, context);
}


/** Reference helpers from PermissionUpdate.ts; operate on wire updates,
 * before the Host normalizes rule contents into its settings grammar. */
export function extractRules<T>(updates: readonly { type: string; rules?: readonly T[] }[] | undefined): T[] {
  if (!updates) return []
  return updates.flatMap(update => {
    switch (update.type) {
      case 'addRules':
        return update.rules ?? []
      default:
        return []
    }
  })
}

export function hasRules(updates: readonly { type: string; rules?: readonly unknown[] }[] | undefined): boolean {
  return extractRules(updates).length > 0
}

export function supportsPersistence(destination: string): destination is import('../permission-policy.js').PermissionSettingsDestination {
  return (
    destination === 'localSettings' ||
    destination === 'userSettings' ||
    destination === 'projectSettings'
  )
}

/** Planning is an independent restriction, never a replacement for the
 * selected permission policy. The caller must authorize this transition. */
export function transitionPlanningRestriction(
  state: SessionPermissionContext,
  direction: 'enter' | 'exit',
): SessionPermissionContext {
  if (Boolean(state.planning) === (direction === 'enter')) throw new Error('Invalid Plan transition.');
  return { ...state, planning: direction === 'enter' };
}

/** Host supplies authoritative policy evidence, Core owns transition rules. */
export function planningTransitionBlock(input: {
  direction: 'enter' | 'exit';
  mode: PermissionMode;
  activeSession: boolean;
  invalidPolicy: boolean;
  managedRulesOnly: boolean;
  managedMode: boolean;
  sessionPlanning: boolean;
}): string | undefined {
  const { direction, mode } = input;
  if (!input.activeSession || input.invalidPolicy || input.managedRulesOnly || input.managedMode)
    return 'Plan mode transitions are unavailable under the active permission policy.';
  if (direction === 'enter' && mode === 'plan') return 'Already in Plan mode.';
  if (direction === 'enter' && mode === 'dontAsk') return 'Plan mode entry requires interactive approval.';
  if (direction === 'exit' && !input.sessionPlanning && mode === 'plan')
    return 'A configured read-only policy cannot be ended by plan approval.';
  if (direction === 'exit' && mode !== 'plan') return 'You are not in Plan mode.';
  return undefined;
}
