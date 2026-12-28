import { z } from 'zod';

/**
 * Todo driver: state is an engineering problem. Steps are declared up front
 * (open tasks: parsed from the approved plan; SOP tasks: AGP step
 * declaration), and status is derived from execution evidence events by a
 * pure state machine. The model never checks its own boxes.
 */

export const todoStepStatusSchema = z.enum([
  'pending', 'in_progress', 'completed', 'failed', 'interrupted', 'pending_confirmation',
]);
export type TodoStepStatus = z.infer<typeof todoStepStatusSchema>;

/** Mechanical completion condition. `manual` can never auto-complete. */
export const todoDoneWhenSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('test'), commandMatches: z.string().min(1).max(200).optional() }).strict(),
  z.object({ kind: z.literal('tool'), toolName: z.string().min(1).max(120) }).strict(),
  z.object({ kind: z.literal('artifact'), pathMatches: z.string().min(1).max(300).optional() }).strict(),
  z.object({ kind: z.literal('approval') }).strict(),
  z.object({ kind: z.literal('manual') }).strict(),
]);
export type TodoDoneWhen = z.infer<typeof todoDoneWhenSchema>;

export const todoStepSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(300),
  dependsOn: z.array(z.string().min(1).max(80)).max(8).default([]),
  doneWhen: todoDoneWhenSchema,
  status: todoStepStatusSchema.default('pending'),
  evidenceEventId: z.string().min(1).max(200).optional(),
  updatedAt: z.number().int().nonnegative().optional(),
}).strict();
export type TodoStep = z.infer<typeof todoStepSchema>;

export const todoSnapshotSchema = z.object({
  version: z.literal(1),
  source: z.enum(['plan', 'agp', 'confirmation', 'model']),
  revision: z.number().int().nonnegative(),
  steps: z.array(todoStepSchema).max(32),
  /** Tool calls observed since the last status change; drives stale label. */
  toolCallsSinceUpdate: z.number().int().nonnegative().default(0),
  closed: z.boolean().default(false),
}).strict().superRefine((snap, ctx) => {
  const ids = new Set<string>();
  for (const step of snap.steps) {
    if (ids.has(step.id)) ctx.addIssue({ code: 'custom', message: `duplicate step id ${step.id}` });
    ids.add(step.id);
  }
  for (const step of snap.steps) {
    for (const dep of step.dependsOn) {
      if (!ids.has(dep)) ctx.addIssue({ code: 'custom', message: `step ${step.id} depends on unknown ${dep}` });
      if (dep === step.id) ctx.addIssue({ code: 'custom', message: `step ${step.id} depends on itself` });
    }
  }
  // Cycle check (DFS).
  const byId = new Map(snap.steps.map(s => [s.id, s]));
  const visiting = new Set<string>(); const done = new Set<string>();
  const visit = (id: string): boolean => {
    if (done.has(id)) return false;
    if (visiting.has(id)) return true;
    visiting.add(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) if (visit(dep)) return true;
    visiting.delete(id); done.add(id); return false;
  };
  for (const step of snap.steps) {
    if (visit(step.id)) { ctx.addIssue({ code: 'custom', message: 'dependency cycle' }); break; }
  }
});
export type TodoSnapshot = z.infer<typeof todoSnapshotSchema>;

/**
 * AGP step declaration — the only place the AGP protocol format is used
 * (Williams 2026-12-20). Everything else from AGP stays retired per ADR-010.
 */
export const agpStepDeclarationSchema = z.object({
  protocol: z.literal('AGP/1.0'),
  steps: z.array(z.object({
    id: z.string().min(1).max(80),
    title: z.string().trim().min(1).max(300),
    dependsOn: z.array(z.string().min(1).max(80)).max(8).default([]),
    doneWhen: todoDoneWhenSchema,
  }).strict()).min(1).max(32),
}).strict();
export type AgpStepDeclaration = z.infer<typeof agpStepDeclarationSchema>;

/** Read a validated AGP declaration stored on a skill manifest (`manifest.agp`). */
export function agpDeclarationFromManifest(manifest: unknown): AgpStepDeclaration | null {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const raw = (manifest as Record<string, unknown>).agp;
  if (raw === undefined) return null;
  const parsed = agpStepDeclarationSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function snapshotFromAgp(decl: AgpStepDeclaration): TodoSnapshot {
  return todoSnapshotSchema.parse({
    version: 1, source: 'agp', revision: 0, toolCallsSinceUpdate: 0, closed: false,
    steps: decl.steps.map(s => ({ ...s, status: 'pending' })),
  });
}

/** Execution evidence. Model self-report is deliberately not an event kind. */
export type TodoEvidenceEvent =
  | { type: 'tool_succeeded'; eventId: string; toolName: string; command?: string; exitCode?: number; path?: string; at: number }
  | { type: 'tool_failed'; eventId: string; toolName: string; at: number }
  | { type: 'approval_granted'; eventId: string; at: number }
  | { type: 'user_confirmed'; eventId: string; stepId?: string; at: number }
  | { type: 'run_ended'; eventId: string; outcome: 'completed' | 'failed' | 'interrupted'; at: number };

const TERMINAL: ReadonlySet<TodoStepStatus> = new Set(['completed', 'failed', 'interrupted']);

function depsCompleted(step: TodoStep, steps: TodoStep[]): boolean {
  const byId = new Map(steps.map(s => [s.id, s]));
  return step.dependsOn.every(dep => byId.get(dep)?.status === 'completed');
}

function matches(step: TodoStep, event: TodoEvidenceEvent): boolean {
  const d = step.doneWhen;
  switch (d.kind) {
    case 'manual': return event.type === 'user_confirmed' && event.stepId === step.id;
    case 'approval': return event.type === 'approval_granted';
    case 'tool': return event.type === 'tool_succeeded' && event.toolName === d.toolName;
    case 'artifact':
      return event.type === 'tool_succeeded' && Boolean(event.path)
        && (!d.pathMatches || event.path!.includes(d.pathMatches));
    case 'test':
      return event.type === 'tool_succeeded' && event.exitCode === 0
        && Boolean(event.command)
        && (!d.commandMatches || event.command!.includes(d.commandMatches))
        && /test|vitest|jest|pytest|typecheck|lint|build|check/.test(event.command!);
  }
}

/**
 * Pure reducer. Illegal transitions are rejected (state unchanged):
 * dependencies unmet, terminal step, closed snapshot. Completion
 * conditions gate checking only — execution itself is never blocked.
 * Prefer missing a check over a false check.
 */
export function applyTodoEvent(snap: TodoSnapshot, event: TodoEvidenceEvent): TodoSnapshot {
  if (snap.closed) return snap;
  let steps = snap.steps.map(s => ({ ...s }));
  let changed = false;

  if (event.type === 'run_ended') {
    // Forced closeout: never fabricate completion.
    steps = steps.map(s => TERMINAL.has(s.status) ? s : {
      ...s,
      status: event.outcome === 'interrupted' && s.status === 'in_progress'
        ? 'interrupted' as const
        : s.status === 'pending_confirmation' ? 'pending_confirmation' as const
        : event.outcome === 'failed' && s.status === 'in_progress' ? 'failed' as const
        : s.status,
      updatedAt: event.at,
    });
    return { ...snap, steps, closed: true, revision: snap.revision + 1 };
  }

  if (event.type === 'tool_failed') {
    // A failure is evidence against the current runnable step even when no
    // prior success started it; otherwise first-tool failures vanish.
    const current = steps.find(s => s.status === 'in_progress')
      ?? steps.find(s => s.status === 'pending' && depsCompleted(s, steps));
    if (current) { current.status = 'failed'; current.evidenceEventId = event.eventId; current.updatedAt = event.at; changed = true; }
    return { ...snap, steps, revision: changed ? snap.revision + 1 : snap.revision, toolCallsSinceUpdate: changed ? 0 : snap.toolCallsSinceUpdate + 1 };
  }

  // Start the first runnable pending step when evidence activity begins.
  for (const step of steps) {
    if (step.status === 'pending' && depsCompleted(step, steps)
      && !steps.some(s => s.status === 'in_progress')) {
      step.status = 'in_progress'; step.updatedAt = 'at' in event ? event.at : undefined; changed = true;
      break;
    }
  }

  let completedAny = false;
  for (const step of steps) {
    if (TERMINAL.has(step.status)) continue;
    if (step.status === 'pending_confirmation' && event.type !== 'user_confirmed') continue;
    if (!depsCompleted(step, steps)) continue; // illegal: dependency gate
    // Explicit confirmation completes a step that surfaced as
    // pending_confirmation (manual, or test evidence without an exit code).
    const confirmed = event.type === 'user_confirmed'
      && step.status === 'pending_confirmation'
      && (!event.stepId || event.stepId === step.id);
    if (confirmed || matches(step, event)) {
      step.status = 'completed';
      step.evidenceEventId = event.eventId;
      step.updatedAt = event.at;
      changed = true;
      completedAny = true;
      break; // one evidence event completes at most one step
    }
  }

  // Manual steps whose dependencies are done surface as pending_confirmation
  // once execution activity reaches them, instead of silently staying pending.
  if (!completedAny && event.type === 'tool_succeeded') {
    const manual = steps.find(s => s.status === 'in_progress' && s.doneWhen.kind === 'manual');
    if (manual) { manual.status = 'pending_confirmation'; manual.updatedAt = event.at; changed = true; }
    // Test-like command without a known exit code: evidence is
    // inconclusive, so surface for confirmation instead of auto-checking.
    const inconclusive = !manual && event.exitCode === undefined && Boolean(event.command)
      && /test|vitest|jest|pytest|typecheck|lint|build|check/.test(event.command!)
      ? steps.find(s => s.status === 'in_progress' && s.doneWhen.kind === 'test')
      : undefined;
    if (inconclusive) { inconclusive.status = 'pending_confirmation'; inconclusive.updatedAt = event.at; changed = true; }
  }
  if (event.type === 'user_confirmed' && !event.stepId && !completedAny) {
    // Confirmation sync: an answered question also completes a manual step
    // that never surfaced (no tool activity reached it yet).
    const waiting = steps.find(s => s.status === 'pending_confirmation')
      ?? steps.find(s => (s.status === 'in_progress' || s.status === 'pending')
        && s.doneWhen.kind === 'manual' && depsCompleted(s, steps));
    if (waiting) {
      waiting.status = 'completed'; waiting.evidenceEventId = event.eventId; waiting.updatedAt = event.at; changed = true;
    }
  }

  return {
    ...snap, steps,
    revision: changed ? snap.revision + 1 : snap.revision,
    toolCallsSinceUpdate: changed ? 0
      : snap.toolCallsSinceUpdate + (event.type === 'tool_succeeded' ? 1 : 0),
  };
}

/** Confirmation sync: replace steps after AskUserQuestion, keep executed record. */
export function reviseTodoSteps(snap: TodoSnapshot, next: TodoStep[]): TodoSnapshot {
  const prev = new Map(snap.steps.map(s => [s.id, s]));
  const merged = next.map(s => {
    const old = prev.get(s.id);
    return old && TERMINAL.has(old.status) ? { ...s, status: old.status, evidenceEventId: old.evidenceEventId } : s;
  });
  return todoSnapshotSchema.parse({
    ...snap, steps: merged, revision: snap.revision + 1, source: 'confirmation', closed: false,
  });
}

/** Parse open-task steps from approved plan markdown (list items, max 8). */
export function stepsFromPlanMarkdown(plan: string): TodoSnapshot | null {
  const titles: string[] = [];
  for (const line of plan.split('\n')) {
    if (line.length > 320) continue;
    const m = line.match(/^\s{0,8}(?:[-*]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s*)?(.{2,300})$/);
    if (!m) continue;
    const title = m[1].replace(/\*\*/g, '').trim();
    if (title && !titles.includes(title)) titles.push(title);
    if (titles.length >= 8) break;
  }
  if (titles.length < 2) return null;
  return todoSnapshotSchema.parse({
    version: 1, source: 'plan', revision: 0, toolCallsSinceUpdate: 0, closed: false,
    steps: titles.map((title, i) => ({
      id: `step-${i + 1}`, title,
      dependsOn: i === 0 ? [] : [`step-${i}`],
      doneWhen: inferTodoDoneWhen(title),
      status: 'pending',
    })),
  });
}

/** Infer a mechanical completion condition from a step title. */
export function inferTodoDoneWhen(title: string): TodoDoneWhen {
  if (/测试|test|验证|CI|typecheck|lint/i.test(title)) return { kind: 'test' };
  if (/确认|审批|批准|review/i.test(title)) return { kind: 'approval' };
  if (/修改|实现|修复|新增|删除|重构|编写|创建|更新|edit|fix|implement/i.test(title)) return { kind: 'artifact' };
  return { kind: 'manual' };
}


/** Model-declared steps (open tasks without an approved plan / SOP). */
export function snapshotFromModelSteps(
  declared: Array<{ title: string; doneWhen?: TodoDoneWhen; dependsOn?: string[] }>,
): TodoSnapshot {
  return todoSnapshotSchema.parse({
    version: 1, source: 'model', revision: 0, toolCallsSinceUpdate: 0, closed: false,
    steps: declared.map((step, i) => ({
      id: `step-${i + 1}`, title: step.title,
      dependsOn: step.dependsOn ?? (i === 0 ? [] : [`step-${i}`]),
      doneWhen: step.doneWhen ?? inferTodoDoneWhen(step.title),
      status: 'pending',
    })),
  });
}

export type TodoClaim = 'start' | 'complete' | 'fail' | 'reset';
export interface TodoClaimResult {
  snapshot: TodoSnapshot;
  accepted: boolean;
  /** Gate feedback for the model when a claim is refused. */
  reason?: string;
}

/**
 * Evidence gate for model claims (编号3, Anthropic TaskCompleted-hook
 * equivalent): the model declares and may start/fail a step, but a
 * completion claim only lands when execution evidence already completed
 * the step. A manual step claim surfaces as pending_confirmation for a
 * human; it never self-checks. Refusals carry feedback, state unchanged
 * except the pending_confirmation surfacing.
 */
export function claimTodoStep(
  snap: TodoSnapshot, stepId: string, claim: TodoClaim, at: number,
): TodoClaimResult {
  const step = snap.steps.find(s => s.id === stepId);
  if (!step) return { snapshot: snap, accepted: false, reason: `Step ${stepId} was not found.` };
  if (snap.closed) return { snapshot: snap, accepted: false, reason: 'Todo list is closed.' };
  const patch = (status: TodoStepStatus): TodoSnapshot => ({
    ...snap, revision: snap.revision + 1, toolCallsSinceUpdate: 0,
    steps: snap.steps.map(s => s.id === stepId ? { ...s, status, updatedAt: at } : s),
  });
  switch (claim) {
    case 'start': {
      if (TERMINAL.has(step.status)) return { snapshot: snap, accepted: false, reason: `Step ${stepId} is already ${step.status}.` };
      if (!depsCompleted(step, snap.steps)) {
        const open = step.dependsOn.filter(dep => snap.steps.find(s => s.id === dep)?.status !== 'completed');
        return { snapshot: snap, accepted: false, reason: `Step ${stepId} is blocked by unfinished steps: ${open.join(', ')}.` };
      }
      return { snapshot: patch('in_progress'), accepted: true };
    }
    case 'fail':
      if (TERMINAL.has(step.status)) return { snapshot: snap, accepted: false, reason: `Step ${stepId} is already ${step.status}.` };
      return { snapshot: patch('failed'), accepted: true };
    case 'reset':
      if (step.status === 'completed') return { snapshot: snap, accepted: false, reason: `Step ${stepId} completed on evidence and cannot be reset.` };
      return { snapshot: patch('pending'), accepted: true };
    case 'complete': {
      if (step.status === 'completed') return { snapshot: snap, accepted: true };
      if (TERMINAL.has(step.status)) return { snapshot: snap, accepted: false, reason: `Step ${stepId} is already ${step.status}.` };
      if (step.doneWhen.kind === 'manual' || step.status === 'pending_confirmation') {
        return {
          snapshot: step.status === 'pending_confirmation' ? snap : patch('pending_confirmation'),
          accepted: false,
          reason: `Step ${stepId} needs human confirmation; it cannot be self-checked. Ask the user to confirm.`,
        };
      }
      return {
        snapshot: snap, accepted: false,
        reason: `Step ${stepId} has no matching execution evidence yet (doneWhen: ${step.doneWhen.kind}). Run the verifying tool/test first; completion is derived from evidence, not self-report.`,
      };
    }
  }
}

/** Measurement record for the 90% consistency audit (dogfooding sampling). */
export const todoMeasurementRecordSchema = z.object({
  at: z.number().int().nonnegative(),
  source: z.enum(['plan', 'agp', 'confirmation', 'model']),
  revision: z.number().int().nonnegative(),
  total: z.number().int().nonnegative().max(32),
  completed: z.number().int().nonnegative().max(32),
  failed: z.number().int().nonnegative().max(32),
  interrupted: z.number().int().nonnegative().max(32),
  pendingConfirmation: z.number().int().nonnegative().max(32),
  pending: z.number().int().nonnegative().max(32),
  steps: z.array(z.object({
    id: z.string().min(1).max(80),
    title: z.string().trim().min(1).max(300),
    status: todoStepStatusSchema,
    evidenceEventId: z.string().min(1).max(200).optional(),
  }).strict()).max(32),
}).strict().superRefine((record, ctx) => {
  if (record.total !== record.steps.length) {
    ctx.addIssue({ code: 'custom', message: 'total must equal steps length' });
  }
  const counted = record.completed + record.failed + record.interrupted
    + record.pendingConfirmation + record.pending;
  if (counted !== record.total) {
    ctx.addIssue({ code: 'custom', message: 'status counts must sum to total' });
  }
});
export type TodoMeasurementRecord = z.infer<typeof todoMeasurementRecordSchema>;

/** Server-owned todo projection for one Run (A9). The snapshot is derived
 * on the Gateway from the persisted declaration plus RunStep evidence;
 * clients render it, they never produce it. */
export const serverTodoSchema = z.object({
  runId: z.string().min(1).max(200),
  sessionId: z.string().min(1).max(200).nullable(),
  runStatus: z.string().min(1).max(40),
  snapshot: todoSnapshotSchema,
}).strict();
export type ServerTodo = z.infer<typeof serverTodoSchema>;
export function measurementRecord(snap: TodoSnapshot, at: number): TodoMeasurementRecord {
  const count = (st: TodoStepStatus) => snap.steps.filter(s => s.status === st).length;
  return {
    at, source: snap.source, revision: snap.revision, total: snap.steps.length,
    completed: count('completed'), failed: count('failed'), interrupted: count('interrupted'),
    pendingConfirmation: count('pending_confirmation'), pending: count('pending') + count('in_progress'),
    steps: snap.steps.map(s => ({ id: s.id, title: s.title, status: s.status, evidenceEventId: s.evidenceEventId })),
  };
}

/**
 * Parse an AGP step declaration from Markdown frontmatter:
 * ---
 * protocol: AGP/1.0
 * steps:
 *   - id: fix
 *     title: 修复代码
 *     dependsOn: [reproduce]
 *     doneWhen: artifact
 * ---
 * doneWhen accepts `test`, `artifact`, `approval`, `manual`, or
 * `tool:<name>`, `test:<command substring>`, `artifact:<path substring>`.
 * Only the step declaration uses AGP; no other AGP semantics are revived.
 */
export function parseAgpStepDeclaration(markdown: string): AgpStepDeclaration | null {
  if (!markdown.startsWith('---\n')) return null;
  const fmEnd = markdown.indexOf('\n---', 4);
  if (fmEnd < 0 || fmEnd > 8192) return null;
  const body = markdown.slice(4, fmEnd);
  if (!/^protocol:\s*AGP\/1\.0\s*$/m.test(body)) return null;
  const steps: Array<Record<string, unknown>> = [];
  let current: Record<string, unknown> | null = null;
  let inSteps = false;
  for (const raw of body.split('\n')) {
    if (/^steps:\s*$/.test(raw)) { inSteps = true; continue; }
    if (!inSteps) continue;
    const item = raw.match(/^\s*-\s+id:\s*(\S+)\s*$/);
    if (item) { current = { id: item[1], dependsOn: [] }; steps.push(current); continue; }
    if (!current) continue;
    const kv = raw.match(/^\s+(title|dependsOn|doneWhen):\s*(.+?)\s*$/);
    if (!kv) continue;
    const [, key, value] = kv;
    if (key === 'title') current.title = value.replace(/^["']|["']$/g, '');
    if (key === 'dependsOn') {
      current.dependsOn = value.replace(/^\[|\]$/g, '').split(',').map(s => s.trim()).filter(Boolean);
    }
    if (key === 'doneWhen') current.doneWhen = parseDoneWhen(value);
  }
  const parsed = agpStepDeclarationSchema.safeParse({ protocol: 'AGP/1.0', steps });
  return parsed.success ? parsed.data : null;
}

function parseDoneWhen(value: string): TodoDoneWhen {
  const [kind, rest] = value.split(/:(.+)/).filter(Boolean);
  switch (kind) {
    case 'test': return rest ? { kind: 'test', commandMatches: rest } : { kind: 'test' };
    case 'artifact': return rest ? { kind: 'artifact', pathMatches: rest } : { kind: 'artifact' };
    case 'tool': return { kind: 'tool', toolName: rest ?? '' };
    case 'approval': return { kind: 'approval' };
    default: return { kind: 'manual' };
  }
}
