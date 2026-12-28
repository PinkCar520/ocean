import { z } from 'zod';
import {
  applyTodoEvent, claimTodoStep, inferTodoDoneWhen, snapshotFromAgp, snapshotFromModelSteps,
  todoSnapshotSchema,
  type AgpStepDeclaration, type TodoDoneWhen, type TodoSnapshot, type TodoStepStatus,
} from '@ocean/contracts';
import type { SessionTodoState, StoredSession } from '../utils/session-store.js';
export type { SessionTodoState };


/**
 * One todo system (编号3): the contracts TodoSnapshot is the only state
 * shape and state machine. Each execution host owns its list — this tool
 * owns the local session list; the Gateway derives the cloud Run list from
 * its persisted declaration plus RunStep evidence. State is not shared
 * across hosts (same split as Claude/Codex/dsh: one authoritative list
 * per session/run, other surfaces render a projection). The model
 * declares steps; status is
 * derived from tool-execution evidence fed by the tool host, and a model
 * completion claim passes the evidence gate (claimTodoStep) instead of
 * self-checking. `mode: 'plan'` is the legacy planning restriction only.
 */
export interface PlanStorage {
  /** Native storage resource identity; never taken from tool input. */
  permissionPath?(id: string): string;
  toolResultResource?(id: string, workspace: string, lexical: string, resolved: string): import('@ocean/core').InternalPathResource | undefined;
  sessionMemoryResource?(id: string, workspace: string, lexical: string, resolved: string): import('@ocean/core').InternalPathResource | undefined;
  sessionMemoryPath?(id: string, workspace: string): string | undefined;
  load(id: string, workspace: string): Promise<Pick<StoredSession, 'plan' | 'worktree'>>;
  saveWorktree?(id: string, workspace: string, worktree: StoredSession['worktree']): Promise<void>;
  savePlan(id: string, workspace: string, plan: SessionTodoState): Promise<StoredSession>;
}

/** Model-facing projection: stable ids/titles, evidence-derived status. */
export interface TodoTaskView {
  id: string;
  subject: string;
  status: 'todo' | 'doing' | 'done' | 'failed' | 'pending_confirmation' | 'interrupted';
  doneWhen: TodoDoneWhen['kind'];
  dependsOn: string[];
  evidenceEventId?: string;
}

export type TaskPlanToolResult =
  | { error: string; mode: 'auto' | 'plan'; revision: number; tasks: TodoTaskView[] }
  | { mode: 'auto' | 'plan'; revision: number; tasks: TodoTaskView[]; message: string };

const doneWhenInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('test'), commandMatches: z.string().min(1).max(200).optional() }).strict(),
  z.object({ kind: z.literal('tool'), toolName: z.string().min(1).max(120) }).strict(),
  z.object({ kind: z.literal('artifact'), pathMatches: z.string().min(1).max(300).optional() }).strict(),
  z.object({ kind: z.literal('approval') }).strict(),
  z.object({ kind: z.literal('manual') }).strict(),
]);

const subjectInput = z.union([
  z.string().trim().min(1).max(300),
  z.object({
    subject: z.string().trim().min(1).max(300),
    doneWhen: doneWhenInput.optional(),
    dependsOn: z.array(z.string().min(1).max(80)).max(8).optional(),
  }).strict(),
]);

const taskPlanInput = z.object({
  action: z.enum(['start', 'add', 'update', 'list', 'exit']),
  subjects: z.array(subjectInput).max(32).optional(),
  subject: z.string().trim().min(1).max(300).optional(),
  doneWhen: doneWhenInput.optional(),
  id: z.string().min(1).max(80).optional(),
  status: z.enum(['todo', 'doing', 'done', 'failed']).optional(),
}).superRefine((input, context) => {
  if (input.action === 'start' && (!input.subjects || input.subjects.length === 0)) {
    context.addIssue({ code: 'custom', path: ['subjects'], message: 'start requires 1–32 task subjects.' });
  }
  if (input.action === 'add' && !input.subject) {
    context.addIssue({ code: 'custom', path: ['subject'], message: 'add requires a subject.' });
  }
  if (input.action === 'update' && (!input.id || !input.status)) {
    context.addIssue({ code: 'custom', path: ['id'], message: 'update requires both id and status.' });
  }
});

const VIEW_STATUS: Record<TodoStepStatus, TodoTaskView['status']> = {
  pending: 'todo', in_progress: 'doing', completed: 'done',
  failed: 'failed', interrupted: 'interrupted', pending_confirmation: 'pending_confirmation',
};

export function todoTaskViews(todo: TodoSnapshot | null): TodoTaskView[] {
  return (todo?.steps ?? []).map(step => ({
    id: step.id, subject: step.title, status: VIEW_STATUS[step.status],
    doneWhen: step.doneWhen.kind, dependsOn: step.dependsOn,
    ...(step.evidenceEventId ? { evidenceEventId: step.evidenceEventId } : {}),
  }));
}

export function formatTodoState(state?: SessionTodoState): string {
  const tasks = todoTaskViews(state?.todo ?? null);
  if (!tasks.length) return state?.mode === 'plan' ? 'Plan mode is active; no steps have been declared.' : 'No todo list in this session.';
  const icon: Record<TodoTaskView['status'], string> = {
    todo: '○', doing: '◐', done: '✓', failed: '✗', pending_confirmation: '?', interrupted: '⊘',
  };
  return [
    `${state?.mode === 'plan' ? 'Plan mode: plan' : 'Todo list'} · revision ${state?.revision ?? 0}`,
    ...tasks.map(task => `${icon[task.status]} ${task.id}. ${task.subject} [${task.doneWhen}]${task.dependsOn.length ? ` ← ${task.dependsOn.join(', ')}` : ''}`),
  ].join('\n');
}

const emptyState = (): SessionTodoState => ({ revision: 0, mode: 'auto', todo: null });

/** Session-persistent todo tool for Ocean's native coding agent. */
export function createTaskPlanTool(options: {
  workspace: string;
  getSessionId: () => string;
  storage?: PlanStorage;
}) {
  const volatileStates = new Map<string, SessionTodoState>();

  async function load(sessionId: string): Promise<SessionTodoState> {
    if (options.storage) {
      const session = await options.storage.load(sessionId, options.workspace);
      return session.plan ?? emptyState();
    }
    return volatileStates.get(sessionId) ?? emptyState();
  }

  async function save(sessionId: string, state: SessionTodoState): Promise<void> {
    if (options.storage) await options.storage.savePlan(sessionId, options.workspace, state);
    else volatileStates.set(sessionId, state);
  }

  const view = (state: SessionTodoState) => ({
    mode: state.mode, revision: state.revision, tasks: todoTaskViews(state.todo),
  });

  return {
    name: 'task_plan',
    description: 'Declare and track the current session todo list. start refuses to replace an active list with unfinished steps (exit it first); add refuses a closed list (start a new one). Use start with ordered subjects (optionally {subject, doneWhen, dependsOn} per step), update to start/fail a step, and exit to clear when work is complete. Completion is derived from tool-execution evidence: update status="done" only confirms a step the evidence already completed, otherwise it is refused with feedback — run the verifying test/tool first. Manual steps surface for human confirmation. Task tracking does not enter permission Plan mode or authorize changes.',
    inputSchema: taskPlanInput,
    async isPlanMode() {
      return (await load(options.getSessionId())).mode === 'plan';
    },
    /** Feed one tool-execution evidence event into the derived status. */
    async observeToolResult(name: string, input: unknown, result: unknown): Promise<void> {
      if (name === 'task_plan') return;
      const sessionId = options.getSessionId();
      const state = await load(sessionId);
      if (!state.todo || state.todo.closed) return;
      const record = (v: unknown): Record<string, unknown> | null =>
        v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
      const out = record(result);
      const data = record(out?.data) ?? out;
      const failed = Boolean(out?.error) || data?.isError === true || data?.error != null;
      const at = Date.now();
      const eventId = `tool:${name}:${at}:${state.revision}`;
      let todo: TodoSnapshot;
      if (name === 'ExitPlanMode' && !failed) {
        todo = applyTodoEvent(state.todo, { type: 'approval_granted', eventId, at });
      } else if (name === 'AskUserQuestion' && !failed) {
        todo = applyTodoEvent(state.todo, { type: 'user_confirmed', eventId, at });
      } else if (name === 'EnterPlanMode') {
        return;
      } else if (failed) {
        todo = applyTodoEvent(state.todo, { type: 'tool_failed', eventId, toolName: name, at });
      } else {
        const args = record(input) ?? {};
        todo = applyTodoEvent(state.todo, {
          type: 'tool_succeeded', eventId, toolName: name, at,
          command: typeof args.command === 'string' ? args.command : undefined,
          // Never fabricate exitCode 0 (same rule as the server derivation).
          exitCode: typeof data?.exitCode === 'number' ? data.exitCode : undefined,
          path: typeof args.path === 'string' ? args.path
            : typeof args.file_path === 'string' ? args.file_path : undefined,
        });
      }
      if (todo !== state.todo) {
        // One revision counter: the snapshot's. Session state mirrors it.
        await save(sessionId, { ...state, revision: todo.revision, todo });
      }
    },
    /**
     * SOP instantiation: an activated skill's AGP step declaration becomes
     * the todo list (same snapshot the Gateway produces server-side). An
     * existing active list is never silently replaced.
     */
    async declareAgp(declaration: AgpStepDeclaration): Promise<boolean> {
      const sessionId = options.getSessionId();
      const state = await load(sessionId);
      if (state.todo && !state.todo.closed && state.todo.steps.length) return false;
      const todo = { ...snapshotFromAgp(declaration), revision: state.revision + 1 };
      await save(sessionId, { ...state, revision: todo.revision, todo });
      return true;
    },
    async execute(input: z.infer<typeof taskPlanInput>): Promise<TaskPlanToolResult> {
      const sessionId = options.getSessionId();
      try {
        const state = await load(sessionId);
        const at = Date.now();
        switch (input.action) {
          case 'start': {
            if (!input.subjects?.length) return { error: 'Provide 1–32 task subjects to start a plan.', ...view(state) };
            // Never silently overwrite an active list (same guard as
            // declareAgp): unfinished steps must be finished or the list
            // explicitly exited first. A closed/all-terminal list may be
            // replaced by a new declaration.
            if (state.todo && !state.todo.closed
              && state.todo.steps.some(s => !['completed', 'failed', 'interrupted'].includes(s.status))) {
              return { error: 'An active todo list with unfinished steps already exists. Update its steps, or exit it before starting a new list.', ...view(state) };
            }
            const declared = snapshotFromModelSteps(input.subjects.map(subject =>
              typeof subject === 'string'
                ? { title: subject }
                : { title: subject.subject, doneWhen: subject.doneWhen, dependsOn: subject.dependsOn }));
            const todo = { ...declared, revision: state.revision + 1 };
            const next = { revision: todo.revision, mode: state.mode, todo };
            await save(sessionId, next);
            return { ...view(next), message: `Todo revision ${next.revision} saved with ${todo.steps.length} step(s). Completion derives from execution evidence.` };
          }
          case 'add': {
            if (!input.subject) return { error: 'Provide a subject to add a task.', ...view(state) };
            // A closed list is terminal: adding must not revive it with
            // its old steps. Start a new list instead.
            if (state.todo?.closed) {
              return { error: 'This todo list is closed. Use start to declare a new list.', ...view(state) };
            }
            const steps = state.todo?.steps ?? [];
            if (steps.length >= 32) return { error: 'A todo list can contain at most 32 steps.', ...view(state) };
            const id = `step-${steps.reduce((max, s) => Math.max(max, Number(s.id.replace('step-', '')) || 0), 0) + 1}`;
            const todo = todoSnapshotSchema.parse({
              version: 1, source: state.todo?.source ?? 'model',
              revision: state.revision + 1,
              toolCallsSinceUpdate: 0, closed: false,
              steps: [...steps, {
                id, title: input.subject,
                dependsOn: steps.length ? [steps[steps.length - 1].id] : [],
                doneWhen: input.doneWhen ?? inferTodoDoneWhen(input.subject),
                status: 'pending',
              }],
            });
            const next = { revision: todo.revision, mode: state.mode, todo };
            await save(sessionId, next);
            return { ...view(next), message: `Todo revision ${next.revision} saved with ${todo.steps.length} step(s).` };
          }
          case 'update': {
            if (!input.id || !input.status) return { error: 'Provide a task id and status to update.', ...view(state) };
            if (!state.todo) return { error: 'No active todo list. Use start first.', ...view(state) };
            const claim = { doing: 'start', done: 'complete', failed: 'fail', todo: 'reset' }[input.status] as
              'start' | 'complete' | 'fail' | 'reset';
            const result = claimTodoStep(state.todo, input.id, claim, at);
            const claimed = result.snapshot === state.todo ? state.todo
              : { ...result.snapshot, revision: Math.max(result.snapshot.revision, state.revision + 1) };
            const next = claimed === state.todo
              ? state
              : { revision: claimed.revision, mode: state.mode, todo: claimed };
            if (next !== state) await save(sessionId, next);
            if (!result.accepted) return { error: result.reason ?? 'Claim refused by the evidence gate.', ...view(next) };
            return { ...view(next), message: `Step ${input.id} ${input.status}.` };
          }
          case 'list':
            return { ...view(state), message: `Current todo list has ${state.todo?.steps.length ?? 0} step(s).` };
          case 'exit': {
            const next = { revision: state.revision + 1, mode: 'auto' as const, todo: null };
            await save(sessionId, next);
            return { ...view(next), message: state.mode === 'plan' ? 'Legacy plan ended; the todo list was cleared.' : 'Task list cleared.' };
          }
        }
      } catch (error) {
        const state = await load(sessionId).catch(() => emptyState());
        return { error: (error as Error).message || 'Unable to update the todo list.', ...view(state) };
      }
    },
  };
}
