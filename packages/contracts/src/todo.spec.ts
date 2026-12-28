import { describe, expect, it } from 'vitest';
import {
  applyTodoEvent, claimTodoStep, measurementRecord, parseAgpStepDeclaration, reviseTodoSteps,
  snapshotFromAgp, snapshotFromModelSteps, stepsFromPlanMarkdown, todoSnapshotSchema,
} from './todo.js';

const plan = '- 复现缺陷\n- 修复代码\n- 测试通过\n- 确认关闭';

describe('todo state machine', () => {
  it('parses plan steps with dependency chain and inferred conditions', () => {
    const snap = stepsFromPlanMarkdown(plan)!;
    expect(snap.steps).toHaveLength(4);
    expect(snap.steps[1].dependsOn).toEqual(['step-1']);
    expect(snap.steps[2].doneWhen.kind).toBe('test');
  });

  it('evidence advances one step at a time and respects dependencies', () => {
    let snap = stepsFromPlanMarkdown(plan)!;
    // Test evidence before dependencies done: must not check step-3.
    snap = applyTodoEvent(snap, { type: 'tool_succeeded', eventId: 'e1', toolName: 'bash', command: 'pnpm test', exitCode: 0, at: 1 });
    expect(snap.steps[2].status).not.toBe('completed');
    snap = applyTodoEvent(snap, { type: 'tool_succeeded', eventId: 'e2', toolName: 'bash', command: 'repro', exitCode: 0, at: 2 });
    // step-1 is manual: surfaces pending_confirmation, not fabricated completion
    expect(snap.steps[0].status).toBe('pending_confirmation');
    snap = applyTodoEvent(snap, { type: 'user_confirmed', eventId: 'e3', stepId: 'step-1', at: 3 });
    expect(snap.steps[0].status).toBe('completed');
    snap = applyTodoEvent(snap, { type: 'tool_succeeded', eventId: 'e4', toolName: 'file_edit', path: 'src/a.ts', at: 4 });
    expect(snap.steps[1].status).toBe('completed');
    snap = applyTodoEvent(snap, { type: 'tool_succeeded', eventId: 'e5', toolName: 'bash', command: 'pnpm test', exitCode: 0, at: 5 });
    expect(snap.steps[2].status).toBe('completed');
    snap = applyTodoEvent(snap, { type: 'approval_granted', eventId: 'e6', at: 6 });
    expect(snap.steps[3].status).toBe('completed');
  });

  it('closeout never fabricates completion', () => {
    let snap = stepsFromPlanMarkdown(plan)!;
    snap = applyTodoEvent(snap, { type: 'tool_succeeded', eventId: 'e1', toolName: 'grep', at: 1 });
    snap = applyTodoEvent(snap, { type: 'run_ended', eventId: 'e2', outcome: 'interrupted', at: 2 });
    expect(snap.closed).toBe(true);
    expect(snap.steps.some(s => s.status === 'completed')).toBe(false);
    expect(applyTodoEvent(snap, { type: 'approval_granted', eventId: 'e3', at: 3 })).toBe(snap);
  });

  it('rejects cycles and unknown dependencies', () => {
    expect(() => todoSnapshotSchema.parse({
      version: 1, source: 'plan', revision: 0,
      steps: [
        { id: 'a', title: 'A', dependsOn: ['b'], doneWhen: { kind: 'manual' }, status: 'pending' },
        { id: 'b', title: 'B', dependsOn: ['a'], doneWhen: { kind: 'manual' }, status: 'pending' },
      ],
    })).toThrow();
  });

  it('confirmation revision keeps executed record', () => {
    let snap = stepsFromPlanMarkdown(plan)!;
    snap = applyTodoEvent(snap, { type: 'user_confirmed', eventId: 'e1', stepId: 'step-1', at: 1 });
    const revised = reviseTodoSteps(snap, snap.steps.map(s => ({ ...s, status: 'pending' as const })));
    expect(revised.revision).toBe(snap.revision + 1);
    expect(revised.steps[0].status).toBe('completed');
  });

  it('explicit confirmation completes an inconclusive test step', () => {
    let snap = stepsFromPlanMarkdown('- 修复代码\n- 测试通过')!;
    snap = applyTodoEvent(snap, { type: 'tool_succeeded', eventId: 'e1', toolName: 'file_edit', path: 'src/a.ts', at: 1 });
    snap = applyTodoEvent(snap, { type: 'tool_succeeded', eventId: 'e2', toolName: 'bash', command: 'pnpm test', at: 2 });
    expect(snap.steps[1].status).toBe('pending_confirmation');
    snap = applyTodoEvent(snap, { type: 'user_confirmed', eventId: 'e3', stepId: 'step-2', at: 3 });
    expect(snap.steps[1].status).toBe('completed');
  });

  it('measurement record counts statuses', () => {
    const snap = stepsFromPlanMarkdown(plan)!;
    const rec = measurementRecord(snap, 99);
    expect(rec.total).toBe(4); expect(rec.pending).toBe(4);
  });
});

describe('AGP step declaration', () => {
  it('parses frontmatter steps', () => {
    const md = ['---', 'protocol: AGP/1.0', 'steps:',
      '  - id: reproduce', '    title: 复现缺陷', '    doneWhen: manual',
      '  - id: fix', '    title: 修复代码', '    dependsOn: [reproduce]', '    doneWhen: artifact',
      '  - id: test', '    title: 测试通过', '    dependsOn: [fix]', '    doneWhen: test:vitest',
      '---', '# SOP'].join('\n');
    const decl = parseAgpStepDeclaration(md)!;
    expect(decl.steps).toHaveLength(3);
    expect(decl.steps[2].doneWhen).toEqual({ kind: 'test', commandMatches: 'vitest' });
    expect(snapshotFromAgp(decl).source).toBe('agp');
  });
  it('rejects non-AGP frontmatter', () => {
    expect(parseAgpStepDeclaration('---\nname: x\n---\nbody')).toBeNull();
  });
});

describe('model declaration + evidence gate (编号3)', () => {
  const declared = () => snapshotFromModelSteps([
    { title: '修复代码', doneWhen: { kind: 'artifact' } },
    { title: '确认关闭', doneWhen: { kind: 'manual' } },
  ]);
  it('refuses a self-checked completion without evidence', () => {
    const snap = declared();
    expect(snap.source).toBe('model');
    const refused = claimTodoStep(snap, 'step-1', 'complete', 1);
    expect(refused.accepted).toBe(false);
    expect(refused.reason).toContain('no matching execution evidence');
    expect(refused.snapshot).toBe(snap);
  });
  it('accepts completion only after evidence, manual surfaces for confirmation', () => {
    let snap = applyTodoEvent(declared(), { type: 'tool_succeeded', eventId: 'e1', toolName: 'file_edit', path: 'src/a.ts', at: 1 });
    expect(claimTodoStep(snap, 'step-1', 'complete', 2).accepted).toBe(true);
    const manual = claimTodoStep(snap, 'step-2', 'complete', 3);
    expect(manual.accepted).toBe(false);
    expect(manual.snapshot.steps[1].status).toBe('pending_confirmation');
    snap = applyTodoEvent(manual.snapshot, { type: 'user_confirmed', eventId: 'e2', stepId: 'step-2', at: 4 });
    expect(snap.steps[1].status).toBe('completed');
  });
  it('gates start on dependencies and protects evidence-completed steps', () => {
    const snap = declared();
    expect(claimTodoStep(snap, 'step-2', 'start', 1).reason).toContain('blocked by');
    expect(claimTodoStep(snap, 'missing', 'start', 1).accepted).toBe(false);
    const done = applyTodoEvent(snap, { type: 'tool_succeeded', eventId: 'e1', toolName: 'file_edit', path: 'src/a.ts', at: 1 });
    expect(claimTodoStep(done, 'step-1', 'reset', 2).accepted).toBe(false);
    expect(claimTodoStep(done, 'step-1', 'fail', 2).accepted).toBe(false);
  });
});
