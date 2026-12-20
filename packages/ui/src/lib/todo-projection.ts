import {
  applyTodoEvent, measurementRecord, stepsFromPlanMarkdown,
  type TodoEvidenceEvent, type TodoSnapshot,
} from '@ocean/contracts';

/** Derive evidence events from assistant message tool parts. */
export function evidenceFromMessages(messages: Array<{ id?: string; role: string; parts?: unknown[] }>): TodoEvidenceEvent[] {
  const events: TodoEvidenceEvent[] = [];
  let seq = 0;
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.parts)) continue;
    for (const raw of message.parts) {
      const part = raw as Record<string, unknown>;
      const type = typeof part.type === 'string' ? part.type : '';
      if (!(type === 'tool-invocation' || type === 'dynamic-tool' || type.startsWith('tool-'))) continue;
      const toolName = String(part.toolName ?? type.replace(/^tool-/, ''));
      const input = (part.input ?? part.args ?? {}) as Record<string, unknown>;
      const output = (part.output ?? part.result ?? {}) as Record<string, unknown>;
      const state = String(part.state ?? '');
      const failed = state === 'output-error' || output?.isError === true || output?.error != null;
      const done = state === 'output-available' || part.output != null || part.result != null;
      if (!done && !failed) continue;
      seq += 1;
      const eventId = `${message.id ?? 'msg'}:${toolName}:${seq}`;
      if (failed) { events.push({ type: 'tool_failed', eventId, toolName, at: seq }); continue; }
      // Approval evidence: an approved tool part, or a successful
      // ExitPlanMode (plan review granted), completes approval steps.
      const approval = part.approval as Record<string, unknown> | undefined;
      if (approval?.approved === true || toolName === 'ExitPlanMode') {
        events.push({ type: 'approval_granted', eventId: `${eventId}:approval`, at: seq });
      }
      events.push({
        type: 'tool_succeeded', eventId, toolName, at: seq,
        command: typeof input.command === 'string' ? input.command : undefined,
        // Never fabricate exitCode 0: unknown exit status must not
        // auto-complete a test step (reducer marks it pending_confirmation).
        exitCode: typeof output?.exitCode === 'number' ? output.exitCode : undefined,
        path: typeof input.path === 'string' ? input.path
          : typeof input.file_path === 'string' ? input.file_path : undefined,
      });
    }
  }
  return events;
}

export function projectTodo(
  planText: string | null,
  messages: Array<{ id?: string; role: string; parts?: unknown[] }>,
  running: boolean,
  confirmedStepIds: string[] = [],
): TodoSnapshot | null {
  if (!planText) return null;
  let snap = stepsFromPlanMarkdown(planText);
  if (!snap) return null;
  for (const event of evidenceFromMessages(messages)) snap = applyTodoEvent(snap, event);
  for (const stepId of confirmedStepIds) {
    snap = applyTodoEvent(snap, { type: 'user_confirmed', eventId: `confirm:${stepId}`, stepId, at: 10_000 });
  }
  const allTerminal = snap.steps.length > 0
    && snap.steps.every(s => ['completed', 'failed', 'interrupted'].includes(s.status));
  if (allTerminal || (!running && snap.steps.some(s => s.status === 'in_progress'))) {
    snap = applyTodoEvent(snap, { type: 'run_ended', eventId: 'run-ended', outcome: 'completed', at: 10_001 });
  }
  return snap;
}

/** Append measurement record to local log for dogfooding consistency sampling. */
export function logTodoMeasurement(snap: TodoSnapshot): void {
  try {
    const key = 'ocean.todo.measurements';
    const prev = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[];
    prev.push(measurementRecord(snap, Date.now()));
    localStorage.setItem(key, JSON.stringify(prev.slice(-200)));
  } catch { /* measurement must never break chat */ }
}
