/**
 * Workspace binding for the unified entry: a conversation can be bound to
 * a Cloud repository or a Local workspace, which gives it a code context.
 * This module is the pure state machine and payload mapping behind the
 * binding chip; transport lives in the component.
 *
 * Server shape (contracts workspaceBindingSchema): a live binding is
 * { environment, workspaceId? | repositoryId?, branch, boundAt }; when the
 * target was deleted the server normalizes it to
 * { environment, branch, stale: true } and tools treat it as unbound.
 * Binding is orthogonal to Projects (knowledge grouping): the picker talks
 * about repositories and workspaces, never projects.
 */
import type { ConversationScene } from './conversation-escalation';

export type BindingEnvironment = 'local' | 'cloud';

export interface WorkspaceBinding {
  environment: BindingEnvironment;
  workspaceId?: string;
  repositoryId?: string;
  branch: string;
  boundAt?: string;
  /** Display label when the server provides one (list summaries do). */
  label?: string;
  /** Whether the host verified the local branch name. */
  branchVerified?: boolean;
}

export interface StaleWorkspaceBinding {
  environment: BindingEnvironment;
  branch: string;
  stale: true;
}

export type SessionBinding = WorkspaceBinding | StaleWorkspaceBinding | null;

/** What the user picked in the selector; branch omitted means server default. */
export interface BindingTarget {
  environment: BindingEnvironment;
  workspaceId?: string;
  repositoryId?: string;
  branch?: string;
  /** Host-verified local branch; only sent for local targets. */
  branchVerified?: boolean;
  label?: string;
}

type SettledBindingState =
  | { kind: 'unbound' }
  | { kind: 'bound'; binding: WorkspaceBinding; label: string | null }
  | { kind: 'stale'; environment: BindingEnvironment; branch: string }
  | { kind: 'branch-warning'; binding: WorkspaceBinding; label: string | null };

export type BindingChipState =
  | SettledBindingState
  | {
      kind: 'binding';
      /** State to roll back to when the request fails. */
      previous: SettledBindingState;
      pending: { type: 'bind'; target: BindingTarget } | { type: 'unbind' };
    };

export type BindingChipEvent =
  | { type: 'server-binding'; binding: SessionBinding; label?: string | null }
  | { type: 'bind-requested'; target: BindingTarget }
  | { type: 'unbind-requested' }
  | { type: 'bind-succeeded'; binding: SessionBinding; label?: string | null }
  | { type: 'unbind-succeeded' }
  | { type: 'request-failed' }
  | { type: 'branch-not-found' }
  | { type: 'label-resolved'; label: string };

export const unboundBindingState: BindingChipState = { kind: 'unbound' };

function settledFromBinding(
  binding: SessionBinding,
  label?: string | null,
): SettledBindingState {
  if (!binding) return { kind: 'unbound' };
  if ('stale' in binding && binding.stale) {
    return { kind: 'stale', environment: binding.environment, branch: binding.branch };
  }
  const live = binding as WorkspaceBinding;
  return { kind: 'bound', binding: live, label: label ?? live.label ?? null };
}

export function bindingStateFromServer(
  binding: SessionBinding,
  label?: string | null,
): BindingChipState {
  return settledFromBinding(binding, label);
}

export function bindingChipReducer(
  state: BindingChipState,
  event: BindingChipEvent,
): BindingChipState {
  switch (event.type) {
    case 'server-binding':
      // Refresh recovery and other authoritative reads; never clobber a
      // request the user just started.
      return state.kind === 'binding'
        ? state
        : settledFromBinding(event.binding, event.label);
    case 'bind-requested':
      return state.kind === 'binding'
        ? state
        : { kind: 'binding', previous: state, pending: { type: 'bind', target: event.target } };
    case 'unbind-requested':
      return state.kind === 'binding' || state.kind === 'unbound'
        ? state
        : { kind: 'binding', previous: state, pending: { type: 'unbind' } };
    case 'bind-succeeded': {
      const fallbackLabel =
        event.label ??
        (state.kind === 'binding' && state.pending.type === 'bind'
          ? state.pending.target.label ?? null
          : null);
      return settledFromBinding(event.binding, fallbackLabel);
    }
    case 'unbind-succeeded':
      return { kind: 'unbound' };
    case 'request-failed':
      // Roll back to exactly what the chip showed before the request.
      return state.kind === 'binding' ? state.previous : state;
    case 'branch-not-found':
      return state.kind === 'bound'
        ? { kind: 'branch-warning', binding: state.binding, label: state.label }
        : state;
    case 'label-resolved':
      return state.kind === 'bound' || state.kind === 'branch-warning'
        ? { ...state, label: event.label }
        : state;
  }
}

/** Flat view model the chip renders; busy keeps the previous face visible. */
export interface BindingChipDisplay {
  kind: BindingChipState['kind'];
  environment: BindingEnvironment | null;
  label: string | null;
  branch: string | null;
  busy: boolean;
  warning: boolean;
  stale: boolean;
}

export function bindingChipDisplay(state: BindingChipState): BindingChipDisplay {
  const settled = state.kind === 'binding' ? state.previous : state;
  const busy = state.kind === 'binding';
  switch (settled.kind) {
    case 'unbound':
      return { kind: state.kind, environment: null, label: null, branch: null, busy, warning: false, stale: false };
    case 'stale':
      return {
        kind: state.kind, environment: settled.environment, label: null,
        branch: settled.branch, busy, warning: true, stale: true,
      };
    case 'bound':
    case 'branch-warning':
      return {
        kind: state.kind, environment: settled.binding.environment,
        label: settled.label, branch: settled.binding.branch, busy,
        warning: settled.kind === 'branch-warning', stale: false,
      };
  }
}

/** Current live binding, for branch edits and label resolution. */
export function liveBinding(state: BindingChipState): WorkspaceBinding | null {
  const settled = state.kind === 'binding' ? state.previous : state;
  return settled.kind === 'bound' || settled.kind === 'branch-warning'
    ? settled.binding
    : null;
}

// ── Payload parsing ─────────────────────────────────────────────────────────

function isEnvironment(value: unknown): value is BindingEnvironment {
  return value === 'local' || value === 'cloud';
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function parseSessionBinding(value: unknown): SessionBinding {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!isEnvironment(v.environment)) return null;
  const branch = asString(v.branch) ?? '';
  if (v.stale === true) return { environment: v.environment, branch, stale: true };
  const workspaceId = asString(v.workspaceId);
  const repositoryId = asString(v.repositoryId);
  if (v.environment === 'local' && !workspaceId) {
    return { environment: v.environment, branch, stale: true };
  }
  if (v.environment === 'cloud' && !repositoryId) {
    return { environment: v.environment, branch, stale: true };
  }
  return {
    environment: v.environment,
    ...(workspaceId ? { workspaceId } : {}),
    ...(repositoryId ? { repositoryId } : {}),
    branch,
    ...(asString(v.boundAt) ? { boundAt: asString(v.boundAt) } : {}),
    ...(asString(v.label) ? { label: asString(v.label) } : {}),
    ...(typeof v.branchVerified === 'boolean'
      ? { branchVerified: v.branchVerified }
      : {}),
  };
}

export interface BindingMutationResult {
  binding: SessionBinding;
  /** Server-derived scene after the mutation; binding reports code context. */
  scene: ConversationScene | 'code' | null;
}

function parseScene(value: unknown): BindingMutationResult['scene'] {
  return value === 'chat' || value === 'work' || value === 'code' ? value : null;
}

/** PUT/DELETE workspace-binding response: { success, data: { binding, scene } }. */
export function parseBindingMutation(payload: unknown): BindingMutationResult {
  const data = (payload as { data?: Record<string, unknown> })?.data;
  return {
    binding: parseSessionBinding(data?.binding),
    scene: parseScene(data?.scene),
  };
}

export interface SessionBindingInit {
  binding: SessionBinding;
  scene: ConversationScene | null;
}

/** GET session response extension used for refresh recovery. */
export function parseSessionBindingInit(payload: unknown): SessionBindingInit {
  const data = (payload as { data?: Record<string, unknown> })?.data;
  const scene = parseScene(data?.scene);
  return {
    binding: parseSessionBinding(data?.binding),
    scene: scene === 'chat' || scene === 'work' ? scene : null,
  };
}

// ── Selector choices ────────────────────────────────────────────────────────

export interface RepositoryChoice {
  id: string;
  name: string;
  defaultBranch: string;
  /** Url-only repositories have no materialized path and cannot be bound. */
  available: boolean;
}

export function parseRepositoryChoices(payload: unknown): RepositoryChoice[] {
  const rows = (payload as { data?: unknown })?.data;
  if (!Array.isArray(rows)) return [];
  const choices: RepositoryChoice[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const id = asString(r.id);
    const name = asString(r.name);
    if (!id || !name) continue;
    choices.push({
      id,
      name,
      defaultBranch: asString(r.defaultBranch) ?? 'main',
      // A null path is a url-only repository; an absent field means the
      // server does not expose paths, so availability is not judged here.
      available: r.path === undefined ? true : Boolean(asString(r.path)),
    });
  }
  return choices;
}

export interface WorkspaceChoice {
  id: string;
  name: string;
}

export function parseWorkspaceChoices(payload: unknown): WorkspaceChoice[] {
  const rows = (payload as { data?: unknown })?.data;
  if (!Array.isArray(rows)) return [];
  const choices: WorkspaceChoice[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const id = asString(r.id);
    const name = asString(r.name);
    if (!id || !name || r.status === 'archived') continue;
    choices.push({ id, name });
  }
  return choices;
}

// ── Errors and stream signals ───────────────────────────────────────────────

const BINDING_ERROR_CODES = new Set([
  'INVALID_BINDING',
  'SPACE_ACCESS_DENIED',
  'SESSION_NOT_FOUND',
  'REPOSITORY_NOT_FOUND',
  'WORKSPACE_NOT_FOUND',
  'SESSION_ARCHIVED',
  'BRANCH_NOT_FOUND',
]);

/** Machine-readable error code from an api-client failure, if the server sent one. */
export function bindingErrorCode(error: unknown): string | null {
  const data = (error as { data?: Record<string, unknown> })?.data;
  const nested = (data?.error as Record<string, unknown> | undefined)?.code;
  for (const candidate of [data?.code, nested, data?.message]) {
    if (typeof candidate === 'string' && BINDING_ERROR_CODES.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function bindingErrorMessageKey(code: string | null): string {
  return code
    ? `chat.binding.error.${code.toLowerCase()}`
    : 'chat.binding.error.generic';
}

/**
 * Count branch-missing tool results in the stream data parts. The chip
 * compares counts so an old failure does not re-warn after the user has
 * already fixed the branch.
 */
export function countBranchNotFound(data: unknown): number {
  if (!Array.isArray(data)) return 0;
  let count = 0;
  const visit = (value: unknown, depth: number) => {
    if (depth > 6 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const record = value as Record<string, unknown>;
    if (record.code === 'BRANCH_NOT_FOUND' || record.error === 'BRANCH_NOT_FOUND') {
      count += 1;
    }
    for (const item of Object.values(record)) visit(item, depth + 1);
  };
  visit(data, 0);
  return count;
}

// ── Paths ───────────────────────────────────────────────────────────────────

export const REPOSITORIES_PATH = '/api/code/repositories';
export const WORKSPACES_PATH = '/api/workspaces';

export function sessionPath(sessionId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}`;
}

export function workspaceBindingPath(sessionId: string): string {
  return `${sessionPath(sessionId)}/workspace-binding`;
}

/** Request body for PUT workspace-binding. */
export function bindingRequestBody(target: BindingTarget): Record<string, unknown> {
  return {
    environment: target.environment,
    ...(target.environment === 'cloud'
      ? { repositoryId: target.repositoryId }
      : { workspaceId: target.workspaceId }),
    ...(target.branch ? { branch: target.branch } : {}),
    ...(target.environment === 'local' && typeof target.branchVerified === 'boolean'
      ? { branchVerified: target.branchVerified }
      : {}),
  };
}
