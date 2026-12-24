import { RunService } from './run.service';
import { createPlanReview } from './plan-review';
import { selectedRunSkillMetadata } from './selected-run-skills';
import {
  deriveTodoSnapshot, parseStoredTodo, todoFromAgpDeclaration, todoFromAgpDeclarations, todoFromApprovedPlan,
} from './todo';

const AGP = {
  protocol: 'AGP/1.0' as const,
  steps: [
    { id: 'fix', title: '修复代码', dependsOn: [], doneWhen: { kind: 'artifact' as const } },
    { id: 'verify', title: '测试通过', dependsOn: ['fix'], doneWhen: { kind: 'test' as const } },
  ],
};

function toolStep(seq: number, name: string, input: unknown, output: unknown, status = 'succeeded') {
  return {
    seq, kind: 'tool_call', status,
    input: { id: `call-${seq}`, name, input }, output,
    completedAt: new Date(1_000 + seq),
  };
}

describe('server todo derivation', () => {
  it('derives plan todo status from RunStep evidence after the approval point', () => {
    const stored = todoFromApprovedPlan('- 修复代码\n- 测试通过', 'digest-1', 5, 1_000)!;
    const derived = deriveTodoSnapshot({ sessionId: 's', todo: stored }, [
      // Evidence before approval (planning tools) must not count.
      toolStep(3, 'file_edit', { path: 'src/early.ts' }, {}),
      toolStep(6, 'file_edit', { path: 'src/a.ts' }, {}),
      toolStep(7, 'bash', { command: 'pnpm test' }, { exitCode: 0 }),
    ], 'succeeded')!;
    expect(derived.snapshot.source).toBe('plan');
    expect(derived.snapshot.steps.map(s => s.status)).toEqual(['completed', 'completed']);
    expect(derived.snapshot.closed).toBe(true);
  });

  it('does not fabricate exitCode 0 and surfaces pending_confirmation', () => {
    const stored = todoFromApprovedPlan('- 修复代码\n- 测试通过', 'd', 0, 1_000)!;
    const derived = deriveTodoSnapshot({ todo: stored }, [
      toolStep(1, 'file_edit', { path: 'src/a.ts' }, {}),
      toolStep(2, 'bash', { command: 'pnpm test' }, {}),
    ], 'running')!;
    expect(derived.snapshot.steps.map(s => s.status)).toEqual(['completed', 'pending_confirmation']);
    expect(derived.snapshot.closed).toBe(false);
  });

  it('treats error outputs and failed steps as failure evidence', () => {
    const stored = todoFromApprovedPlan('- 修复代码\n- 测试通过', 'd', 0, 1_000)!;
    const derived = deriveTodoSnapshot({ todo: stored }, [
      toolStep(1, 'file_edit', { path: 'src/a.ts' }, { error: 'denied' }),
    ], 'failed')!;
    expect(derived.snapshot.steps[0].status).toBe('failed');
    expect(derived.snapshot.closed).toBe(true);
  });

  it('produces AGP todo from a mid-run activate_skill receipt', () => {
    const derived = deriveTodoSnapshot({ sessionId: 's' }, [
      toolStep(1, 'activate_skill', { skill_name: 'sop' },
        { source: 'registry', skill: 'sop', instructions: 'do it', agp: AGP }),
      toolStep(2, 'file_edit', { path: 'src/a.ts' }, {}),
    ], 'running')!;
    expect(derived.stored.origin).toEqual({ kind: 'agp', skillSlug: 'sop' });
    expect(derived.snapshot.steps.map(s => s.status)).toEqual(['completed', 'pending']);
  });

  it('returns null without a declaration and ignores forged/corrupt metadata', () => {
    expect(deriveTodoSnapshot({ sessionId: 's' }, [], 'running')).toBeNull();
    expect(parseStoredTodo({ todo: { snapshot: 'forged' } })).toBeNull();
    expect(deriveTodoSnapshot({ todo: { snapshot: 'forged' } }, [], 'running')).toBeNull();
  });

  it('keeps AGP declaration snapshot pending until evidence arrives', () => {
    const stored = todoFromAgpDeclaration(AGP, 'sop', 1_000);
    const derived = deriveTodoSnapshot({ todo: stored }, [], 'queued')!;
    expect(derived.snapshot.steps.map(s => s.status)).toEqual(['pending', 'pending']);
  });
});

describe('multi-skill AGP merge + evidence branches (dogfooding gaps)', () => {
  it('namespaces ids/dependencies across skills and derives per-skill evidence', () => {
    const stored = todoFromAgpDeclarations([
      { declaration: AGP, skillSlug: 'alpha' },
      { declaration: AGP, skillSlug: 'beta' },
    ], 1_000)!;
    expect(stored.origin).toEqual({ kind: 'agp', skillSlug: 'alpha+1' });
    expect(stored.snapshot.steps.map(s => s.id)).toEqual(['alpha:fix', 'alpha:verify', 'beta:fix', 'beta:verify']);
    expect(stored.snapshot.steps[1].dependsOn).toEqual(['alpha:fix']);
    const derived = deriveTodoSnapshot({ todo: stored }, [
      toolStep(1, 'file_edit', { path: 'src/a.ts' }, {}),
    ], 'running')!;
    // One evidence event completes at most one step.
    expect(derived.snapshot.steps.filter(s => s.status === 'completed')).toHaveLength(1);
  });
  it('returns null for empty, oversized, or invalid merged declarations', () => {
    expect(todoFromAgpDeclarations([], 0)).toBeNull();
    const big = { protocol: 'AGP/1.0' as const, steps: Array.from({ length: 20 }, (_, i) => ({
      id: `s${i}`, title: `步${i}`, dependsOn: [], doneWhen: { kind: 'manual' as const },
    })) };
    expect(todoFromAgpDeclarations([
      { declaration: big, skillSlug: 'a' }, { declaration: big, skillSlug: 'b' },
    ], 0)).toBeNull();
    const cyclic = { protocol: 'AGP/1.0' as const, steps: [
      { id: 'x', title: 'X', dependsOn: ['y'], doneWhen: { kind: 'manual' as const } },
      { id: 'y', title: 'Y', dependsOn: ['x'], doneWhen: { kind: 'manual' as const } },
    ] };
    expect(todoFromAgpDeclarations([
      { declaration: cyclic, skillSlug: 'a' }, { declaration: AGP, skillSlug: 'b' },
    ], 0)).toBeNull();
  });
  it('evidence: ExitPlanMode/AskUserQuestion/approvals confirm, EnterPlanMode and pre-approval approvals do not', () => {
    const stored = todoFromApprovedPlan('- 审批方案\n- 人工关闭', 'd', 0, 1_000)!;
    const derived = deriveTodoSnapshot({ todo: stored }, [
      toolStep(1, 'EnterPlanMode', {}, {}),
      toolStep(2, 'AskUserQuestion', {}, { answer: 'yes' }),
    ], 'running', [
      { id: 'old', status: 'approved', decidedAt: new Date(500) },
      { id: 'pending', status: 'pending', decidedAt: new Date(2_000) },
    ])!;
    // Plan approval itself completes the approval-kind step; the answered
    // question completes the manual step waiting for confirmation.
    expect(derived.snapshot.steps.map(s => s.status)).toEqual(['completed', 'completed']);
  });
  it('evidence: failed status and isError outputs are failure, file_path is artifact path', () => {
    const stored = todoFromAgpDeclaration(AGP, 'sop', 1_000);
    const failed = deriveTodoSnapshot({ todo: stored }, [
      toolStep(1, 'file_edit', { file_path: 'src/a.ts' }, { isError: true }),
    ], 'running')!;
    expect(failed.snapshot.steps[0].status).toBe('failed');
    const ok = deriveTodoSnapshot({ todo: stored }, [
      toolStep(1, 'file_edit', { file_path: 'src/a.ts' }, {}),
      toolStep(2, 'bash', { command: 'pnpm test' }, {}, 'failed'),
    ], 'running')!;
    expect(ok.snapshot.steps.map(s => s.status)).toEqual(['completed', 'failed']);
  });
});

describe('selected skill AGP producer', () => {
  it('persists manifest.agp as the Run todo and strips forged todo metadata', async () => {
    const row = { id: 'skill-id', slug: 'sop', name: 'SOP', content: 'SOP guidance',
      manifest: { agp: AGP } };
    const tx = { skill: { findMany: jest.fn().mockResolvedValue([row]) } };
    const metadata = await selectedRunSkillMetadata(tx as never, 'owner', {
      selectedSkillRefs: ['sop'], todo: { forged: true },
    }) as Record<string, unknown>;
    const stored = parseStoredTodo(metadata)!;
    expect(stored.origin).toEqual({ kind: 'agp', skillSlug: 'sop' });
    expect(stored.snapshot.steps.map(s => s.id)).toEqual(['fix', 'verify']);
  });
});

describe('plan approval producer', () => {
  it('writes the todo declaration in the approval transaction', async () => {
    const call = createPlanReview('r', '- 修复代码\n- 测试通过');
    const tx = {
      agentRun: {
        findFirst: jest.fn().mockResolvedValue({ status: 'waiting_for_input', priority: 'interactive',
          metadata: { sessionId: 's', interactionMode: 'auto', reviewBeforeExecution: true } }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      runStep: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({ id: 'step', input: call, status: 'started' })
          .mockResolvedValueOnce({ seq: 9 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      runEvent: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
    };
    const service = new RunService(
      { $transaction: async (cb: any) => cb(tx) } as never,
      { enqueueRunRequested: jest.fn() } as never,
      {} as never, {} as never, {} as never);
    await service.answerInquiry('r', 'user', call.id,
      { status: 'answered', answers: { digest: call.input.planReview.digest, decision: 'approve' } });
    const data = tx.agentRun.updateMany.mock.calls[0][0].data;
    const stored = parseStoredTodo(data.metadata)!;
    expect(stored.origin).toEqual({ kind: 'plan', digest: call.input.planReview.digest });
    expect(stored.producedAfterSeq).toBe(9);
    expect(stored.snapshot.steps).toHaveLength(2);
  });
});

describe('todo confirm + measurement endpoints (service)', () => {
  function fixture() {
    const stored = todoFromApprovedPlan('- 修复代码\n- 测试通过', 'd', 0, 1_000)!;
    const run = { id: 'run-1', status: 'succeeded',
      metadata: { sessionId: 's', todo: stored } as Record<string, unknown> };
    const steps = [
      toolStep(1, 'file_edit', { path: 'src/a.ts' }, {}),
      toolStep(2, 'bash', { command: 'pnpm test' }, {}),
    ];
    const auditRows: unknown[] = [];
    const prisma: any = {
      session: { findFirst: jest.fn().mockResolvedValue({ id: 's', spaceId: 'work' }) },
      agentRun: {
        findFirst: jest.fn(async () => run),
        findUnique: jest.fn(async () => ({ ...run, userId: 'user' })),
        updateMany: jest.fn(async ({ data }: any) => { run.metadata = data.metadata; return { count: 1 }; }),
      },
      runStep: { findMany: jest.fn().mockResolvedValue(steps) },
      runApproval: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: {
        findFirst: jest.fn(async () => auditRows[0] ?? null),
        create: jest.fn(async ({ data }: any) => { auditRows.push(data); return { id: 'a1' }; }),
      },
      $transaction: async (cb: any) => cb(prisma),
    };
    const service = new RunService(prisma, {} as never, {} as never, {} as never, {} as never);
    return { service, prisma, run, auditRows };
  }

  it('confirms a pending_confirmation step persistently', async () => {
    const { service, run } = fixture();
    const todo = await service.confirmSessionTodoStep('s', 'user', 'step-2');
    expect(todo.snapshot.steps.map(s => s.status)).toEqual(['completed', 'completed']);
    expect(parseStoredTodo(run.metadata)!.confirmedStepIds).toEqual(['step-2']);
    // Idempotent re-confirm.
    await expect(service.confirmSessionTodoStep('s', 'user', 'step-2')).resolves.toBeDefined();
    await expect(service.confirmSessionTodoStep('s', 'user', 'step-1'))
      .rejects.toThrow('not awaiting confirmation');
  });

  it('records server-computed measurement exactly once per closed snapshot', async () => {
    const { service, prisma, auditRows } = fixture();
    const first = await service.recordTodoMeasurement('s', 'user');
    expect(first.recorded).toBe(true);
    expect(first.measurement).toMatchObject({ source: 'plan', total: 2, completed: 1, pendingConfirmation: 1 });
    const second = await service.recordTodoMeasurement('s', 'user');
    expect(second.recorded).toBe(false);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(auditRows[0]).toMatchObject({ action: 'todo.measurement', runId: 'run-1', sessionId: 's' });
  });

  it('stores a validated client record for local sessions without a server todo', async () => {
    const { service, prisma } = fixture();
    prisma.agentRun.findFirst.mockResolvedValue(null);
    const record = {
      at: 1_000, source: 'plan' as const, revision: 0, total: 1, completed: 1,
      failed: 0, interrupted: 0, pendingConfirmation: 0, pending: 0,
      steps: [{ id: 'step-1', title: '修复代码', status: 'completed' as const }],
    };
    await expect(service.recordTodoMeasurement('s', 'user', record))
      .resolves.toMatchObject({ recorded: true });
    await expect(service.recordTodoMeasurement('s', 'user'))
      .rejects.toThrow('measurement record is required');
  });
});
