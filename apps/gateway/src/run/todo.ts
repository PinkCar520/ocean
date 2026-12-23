import { z } from 'zod';
import {
  agpStepDeclarationSchema,
  applyTodoEvent,
  measurementRecord,
  snapshotFromAgp,
  stepsFromPlanMarkdown,
  todoSnapshotSchema,
  type AgpStepDeclaration,
  type TodoEvidenceEvent,
  type TodoMeasurementRecord,
  type TodoSnapshot,
} from '@ocean/contracts';

/**
 * A9 server todo. The declaration snapshot is produced and persisted by the
 * Gateway in Run metadata (plan approval or AGP step declaration); status is
 * derived on read from durable RunStep evidence by the shared state machine.
 * Clients never supply this metadata: Run creation strips the key, and only
 * the producers below write it. Deriving on read keeps one source of truth
 * (RunSteps) instead of a second mutable copy updated by every worker path.
 */
export const TODO_METADATA_KEY = 'todo';
export const TODO_MEASUREMENT_ACTION = 'todo.measurement';

const storedTodoSchema = z.object({
  snapshot: todoSnapshotSchema,
  confirmedStepIds: z.array(z.string().min(1).max(80)).max(32).default([]),
  /** Evidence counts only from RunSteps after this seq (plan approval point). */
  producedAfterSeq: z.number().int().nonnegative(),
  producedAt: z.number().int().nonnegative(),
  origin: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('plan'), digest: z.string().min(1).max(200) }).strict(),
    z.object({ kind: z.literal('agp'), skillSlug: z.string().min(1).max(128) }).strict(),
  ]),
}).strict();
export type StoredTodo = z.infer<typeof storedTodoSchema>;

export function parseStoredTodo(metadata: unknown): StoredTodo | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const raw = (metadata as Record<string, unknown>)[TODO_METADATA_KEY];
  if (raw === undefined) return null;
  const parsed = storedTodoSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Plan-approval producer. Returns null when the plan has no step list. */
export function todoFromApprovedPlan(
  planText: string, digest: string, producedAfterSeq: number, at: number,
): StoredTodo | null {
  const snapshot = stepsFromPlanMarkdown(planText);
  if (!snapshot) return null;
  return {
    snapshot, confirmedStepIds: [], producedAfterSeq, producedAt: at,
    origin: { kind: 'plan', digest },
  };
}

/** AGP producer for a skill selected before the Run starts. */
export function todoFromAgpDeclaration(
  declaration: AgpStepDeclaration, skillSlug: string, at: number,
): StoredTodo {
  return {
    snapshot: snapshotFromAgp(declaration), confirmedStepIds: [],
    producedAfterSeq: 0, producedAt: at, origin: { kind: 'agp', skillSlug },
  };
}

/** Merge AGP declarations from several selected skills (ids namespaced). */
export function todoFromAgpDeclarations(
  declarations: Array<{ declaration: AgpStepDeclaration; skillSlug: string }>, at: number,
): StoredTodo | null {
  if (!declarations.length) return null;
  if (declarations.length === 1) {
    return todoFromAgpDeclaration(declarations[0].declaration, declarations[0].skillSlug, at);
  }
  const steps = declarations.flatMap(({ declaration, skillSlug }) =>
    declaration.steps.map(step => ({
      ...step,
      id: `${skillSlug}:${step.id}`.slice(0, 80),
      dependsOn: step.dependsOn.map(dep => `${skillSlug}:${dep}`.slice(0, 80)),
      status: 'pending' as const,
    })));
  if (steps.length > 32) return null;
  const snapshot = todoSnapshotSchema.safeParse({
    version: 1, source: 'agp', revision: 0, toolCallsSinceUpdate: 0, closed: false, steps,
  });
  if (!snapshot.success) return null;
  return {
    snapshot: snapshot.data, confirmedStepIds: [], producedAfterSeq: 0, producedAt: at,
    origin: { kind: 'agp', skillSlug: `${declarations[0].skillSlug}+${declarations.length - 1}`.slice(0, 128) },
  };
}

export interface TodoEvidenceStep {
  seq: number;
  kind: string;
  status: string;
  input: unknown;
  output: unknown;
  completedAt?: Date | null;
}

const TERMINAL_RUN: Record<string, 'completed' | 'failed' | 'interrupted'> = {
  succeeded: 'completed', failed: 'failed', cancelled: 'interrupted',
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/**
 * A skill activated mid-Run (activate_skill receipt) may carry the AGP
 * declaration frozen into its receipt; that becomes the todo declaration
 * when no plan/selected-skill todo exists yet.
 */
function todoFromActivationReceipt(steps: TodoEvidenceStep[]): StoredTodo | null {
  for (const step of steps) {
    if (step.kind !== 'tool_call' || step.status !== 'succeeded') continue;
    const call = record(step.input);
    const output = record(step.output);
    if (call?.name !== 'activate_skill' || !output || output.error != null) continue;
    const declaration = agpStepDeclarationSchema.safeParse(output.agp);
    if (!declaration.success || typeof output.skill !== 'string') continue;
    return {
      snapshot: snapshotFromAgp(declaration.data), confirmedStepIds: [],
      producedAfterSeq: step.seq,
      producedAt: step.completedAt?.getTime() ?? 0,
      origin: { kind: 'agp', skillSlug: output.skill },
    };
  }
  return null;
}

function evidenceEvents(
  stored: StoredTodo, steps: TodoEvidenceStep[],
  approvals: Array<{ id: string; status: string; decidedAt?: Date | null }>,
): TodoEvidenceEvent[] {
  const events: TodoEvidenceEvent[] = [];
  // Plan approval itself is approval evidence for approval-kind steps.
  if (stored.origin.kind === 'plan') {
    events.push({ type: 'approval_granted', eventId: `plan-approval:${stored.origin.digest}`, at: stored.producedAt });
  }
  for (const approval of approvals) {
    if (approval.status !== 'approved') continue;
    const at = approval.decidedAt?.getTime();
    if (at === undefined || at < stored.producedAt) continue;
    events.push({ type: 'approval_granted', eventId: `approval:${approval.id}`, at });
  }
  for (const step of steps) {
    if (step.kind !== 'tool_call' || step.seq <= stored.producedAfterSeq) continue;
    if (step.status !== 'succeeded' && step.status !== 'failed') continue;
    const call = record(step.input);
    if (!call || typeof call.name !== 'string') continue;
    const at = step.completedAt?.getTime() ?? stored.producedAt + step.seq;
    const eventId = `step:${step.seq}:${typeof call.id === 'string' ? call.id : call.name}`;
    if (call.name === 'EnterPlanMode') continue;
    if (call.name === 'ExitPlanMode') {
      if (step.status === 'succeeded') events.push({ type: 'approval_granted', eventId, at });
      continue;
    }
    if (call.name === 'AskUserQuestion') {
      // Confirmation sync: an answered question completes a step that was
      // waiting for confirmation; it never fabricates other completions.
      if (step.status === 'succeeded') events.push({ type: 'user_confirmed', eventId, at });
      continue;
    }
    const output = record(step.output);
    const failed = step.status === 'failed' || output?.isError === true || output?.error != null;
    if (failed) {
      events.push({ type: 'tool_failed', eventId, toolName: call.name, at });
      continue;
    }
    const input = record(call.input) ?? {};
    events.push({
      type: 'tool_succeeded', eventId, toolName: call.name, at,
      command: typeof input.command === 'string' ? input.command : undefined,
      // Never fabricate exitCode 0: unknown exit status must not
      // auto-complete a test step (reducer marks it pending_confirmation).
      exitCode: typeof output?.exitCode === 'number' ? output.exitCode : undefined,
      path: typeof input.path === 'string' ? input.path
        : typeof input.file_path === 'string' ? input.file_path : undefined,
    });
  }
  return events.sort((a, b) => a.at - b.at);
}

/**
 * Derive the current snapshot for a Run. Returns null when the Run has no
 * todo declaration (no approved plan steps, no AGP declaration).
 */
export function deriveTodoSnapshot(
  metadata: unknown,
  steps: TodoEvidenceStep[],
  runStatus: string,
  approvals: Array<{ id: string; status: string; decidedAt?: Date | null }> = [],
): { stored: StoredTodo; snapshot: TodoSnapshot } | null {
  const stored = parseStoredTodo(metadata) ?? todoFromActivationReceipt(steps);
  if (!stored) return null;
  let snapshot = stored.snapshot;
  for (const event of evidenceEvents(stored, steps, approvals)) {
    snapshot = applyTodoEvent(snapshot, event);
  }
  for (const stepId of stored.confirmedStepIds) {
    snapshot = applyTodoEvent(snapshot, {
      type: 'user_confirmed', eventId: `confirm:${stepId}`, stepId, at: stored.producedAt,
    });
  }
  const allTerminal = snapshot.steps.length > 0
    && snapshot.steps.every(s => ['completed', 'failed', 'interrupted'].includes(s.status));
  const outcome = TERMINAL_RUN[runStatus];
  if (allTerminal || outcome) {
    snapshot = applyTodoEvent(snapshot, {
      type: 'run_ended', eventId: 'run-ended', outcome: outcome ?? 'completed', at: Date.now(),
    });
  }
  return { stored, snapshot };
}

export function todoMeasurement(snapshot: TodoSnapshot, at: number): TodoMeasurementRecord {
  return measurementRecord(snapshot, at);
}

/** Stable fingerprint so a closed snapshot is measured exactly once. */
export function todoMeasurementFingerprint(runId: string, snapshot: TodoSnapshot): string {
  return [runId, snapshot.source, snapshot.revision,
    ...snapshot.steps.map(s => `${s.id}:${s.status}:${s.evidenceEventId ?? ''}`)].join('|');
}
