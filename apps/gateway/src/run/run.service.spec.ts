import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

import { RunService } from './run.service';
import { createHostedPlan, applyHostedPlanFileTool, reviewDigest } from '@ocean/core';
import { assertSelectedSkillActivationApproved } from './selected-run-skills';

describe('RunService', () => {
  const runs = new Map<string, any>();
  const events = new Map<string, any[]>();
  const approvals = new Map<string, any>();
  const steps = new Map<string, any>();
  const sessions = new Map<string, any>();
  const permissionRows = new Map<string, any>();
  const breakerRows = new Map<string, any>();
  const auditRows: any[] = [];
  let nextRun = 1;

  function seedApproval(opts: {
    runId: string;
    status: string;
    stepInput?: any;
    sessionId?: string;
    scope?: string;
    policyVersion?: string;
    argsHash?: string;
    policyRuleId?: string;
  }) {
    const id = `appr_${nextRun}`;
    if (opts.status === 'pending' && runs.has(opts.runId)) runs.get(opts.runId).status = 'waiting_for_approval';
    const step = {
      id,
      runId: opts.runId,
      seq: 2,
      kind: 'approval',
      status: 'started',
      input: opts.stepInput ?? null,
      startedAt: new Date('2026-09-15T03:00:00.000Z'),
    };
    steps.set(id, step);
    approvals.set(id, {
      id,
      runId: opts.runId,
      userId: 'user_1',
      toolCallId: 'tc_1',
      toolName: 'notify.send',
      args: { to: 'alice' },
      status: opts.status,
      scope: opts.scope ?? 'once',
      policyVersion: opts.policyVersion ?? null,
      policyRuleId: opts.policyRuleId ?? null,
      argsHash: opts.argsHash ?? null,
      sessionId: opts.sessionId ?? null,
      expiresAt: new Date(Date.now() + 60000),
      decidedBy: null,
      decidedAt: null,
    });
    return id;
  }

  const agentRun = {
    findUnique: jest.fn(async ({ where, include }: any) => {
      let run = where.id ? runs.get(where.id) : undefined;
      if (where.userId_idempotencyKey) {
        run = [...runs.values()].find(
          (item) =>
            item.userId === where.userId_idempotencyKey.userId &&
            item.idempotencyKey === where.userId_idempotencyKey.idempotencyKey,
        );
      }
      return run && include
        ? { ...run, events: events.get(run.id) ?? [] }
        : (run ?? null);
    }),
    create: jest.fn(async ({ data }: any) => {
      const now = new Date('2026-09-14T04:30:00.000Z');
      const run = {
        id: `run_${nextRun++}`,
        metadata: null,
        idempotencyKey: null,
        ...data,
        createdAt: now,
        updatedAt: now,
      };
      runs.set(run.id, run);
      return run;
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const run = {
        ...runs.get(where.id),
        ...data,
        updatedAt: new Date('2026-09-14T04:31:00.000Z'),
      };
      runs.set(run.id, run);
      return run;
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const run = runs.get(where.id);
      if (!run || (where.userId && run.userId !== where.userId) || (typeof where.status === 'string' && run.status !== where.status) || (where.status?.in && !where.status.in.includes(run.status))) return { count: 0 };
      runs.set(where.id, { ...run, ...data, updatedAt: new Date() });
      return { count: 1 };
    }),
  };
  const runEvent = {
    create: jest.fn(async ({ data }: any) => {
      const row = { ...data };
      events.set(data.runId, [...(events.get(data.runId) ?? []), row]);
      return row;
    }),
    findFirst: jest.fn(async ({ where }: any) => {
      const all = events.get(where?.runId) ?? [];
      return all.length > 0
        ? all.reduce((max, e) => (e.sequence > max.sequence ? e : max))
        : null;
    }),
    findMany: jest.fn(async ({ where, orderBy }: any) => {
      const all = events.get(where?.runId) ?? [];
      const filtered =
        where?.sequence?.gt !== undefined
          ? all.filter((e) => e.sequence > where.sequence.gt)
          : all;
      return filtered.sort((a, b) => a.sequence - b.sequence);
    }),
  };
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    agentRun,
    runEvent,
    session: {
      findFirst: jest.fn(async ({ where }: any) => {
        const row = sessions.get(where.id);
        return row && row.userId === where.userId ? row : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = sessions.get(where.id);
        if (!row || row.userId !== where.userId) return { count: 0 };
        sessions.set(where.id, { ...row, ...data });
        return { count: 1 };
      }),
    },
    userPermissionSettings: {
      findUnique: jest.fn(async ({ where }: any) => permissionRows.get(where.userId) ?? null),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = permissionRows.get(where.userId);
        if (!row || row.version !== where.version) return { count: 0 };
        permissionRows.set(where.userId, { ...row, ...data });
        return { count: 1 };
      }),
      create: jest.fn(async ({ data }: any) => {
        if (permissionRows.has(data.userId)) {
          const error = new Error('unique') as Error & { code: string };
          error.code = 'P2002';
          throw error;
        }
        permissionRows.set(data.userId, { ...data });
        return data;
      }),
    },
    auditLog: {
      create: jest.fn(async ({ data }: any) => { auditRows.push(data); return { id: `audit_${auditRows.length}` }; }),
    },
    classifierBreakerState: {
      findUnique: jest.fn(async ({ where }: any) => {
        const { userId, sessionKey } = where.userId_sessionKey;
        return breakerRows.get(`${userId}\u0000${sessionKey}`) ?? null;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const { userId, sessionKey } = where.userId_sessionKey;
        const row = { ...breakerRows.get(`${userId}\u0000${sessionKey}`), ...data, updatedAt: new Date() };
        breakerRows.set(`${userId}\u0000${sessionKey}`, row);
        return row;
      }),
      // Conditional updateMany with Prisma semantics (exact match,
      // gte/lte, OR): resume()'s CAS clear only lands when the row
      // still carries the counters it read.
      updateMany: jest.fn(async ({ where, data }: any) => {
        const matches = (row: any, cond: Record<string, any>): boolean =>
          Object.entries(cond).every(([field, expected]) => {
            if (field === 'OR') return (expected as any[]).some(c => matches(row, c));
            const value = row[field];
            if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
              if ('gte' in expected) return value >= expected.gte;
              if ('lte' in expected) return value <= expected.lte;
              return false;
            }
            return value === expected;
          });
        let count = 0;
        for (const [key, row] of breakerRows) {
          if (!matches(row, where)) continue;
          const next = { ...row, updatedAt: new Date() };
          for (const [field, value] of Object.entries(data)) {
            next[field] = value && typeof value === 'object' && 'increment' in (value as any)
              ? row[field] + (value as any).increment
              : value;
          }
          breakerRows.set(key, next);
          count++;
        }
        return { count };
      }),
    },
    skill: { findMany: jest.fn() },
    outboxEvent: {
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    runApproval: {
      findUnique: jest.fn(async ({ where }: any) => {
        return approvals.get(where.id) ?? null;
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        for (const row of approvals.values()) {
          if (where.id && row.id !== where.id) continue;
          if (where.runId && row.runId !== where.runId) continue;
          if (where.toolCallId && row.toolCallId !== where.toolCallId) continue;
          if (where.decidedBy && row.decidedBy !== where.decidedBy) continue;
          if (where.userId && row.userId !== where.userId) continue;
          if (where.sessionId && row.sessionId !== where.sessionId) continue;
          if (where.toolName && row.toolName !== where.toolName) continue;
          if (where.argsHash && row.argsHash !== where.argsHash) continue;
          if (where.scope && row.scope !== where.scope) continue;
          if (where.policyVersion && row.policyVersion !== where.policyVersion) continue;
          if (where.status && row.status !== where.status) continue;
          if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt)) continue;
          return row;
        }
        return null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `appr_${nextRun++}`, status: 'pending', ...data };
        approvals.set(row.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = { ...approvals.get(where.id), ...data };
        approvals.set(row.id, row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const [id, row] of approvals) {
          if ((where.id && id !== where.id) || (where.userId && row.userId !== where.userId) || (where.status && row.status !== where.status) || (where.runId !== undefined && (row.runId ?? null) !== where.runId)) continue;
          approvals.set(id, { ...row, ...data });
          count++;
        }
        return { count };
      }),
    },
    runStep: {
      create: jest.fn(async ({ data }: any) => { const row = { startedAt: new Date(), ...data }; steps.set(row.id, row); return row; }),
      findUnique: jest.fn(async ({ where }: any) => {
        return steps.get(where.id) ?? null;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = { ...steps.get(where.id), ...data };
        steps.set(row.id, row);
        return row;
      }),
    },
    $transaction: jest.fn(async (operation: (transaction: any) => unknown) =>
      operation(prisma),
    ),
  };
  const outbox = {
    enqueueRunRequested: jest.fn(async () => undefined),
    enqueueToolRequested: jest.fn(async () => undefined),
  };
  const spaceService = {
    requireAccessibleSpace: jest
      .fn()
      .mockResolvedValue({ id: 'work', type: 'work' }),
  };
  const metrics = { inc: jest.fn() };
  const service = new RunService(
    prisma as never,
    outbox as never,
    spaceService as never,
    {
      save: jest
        .fn()
        .mockResolvedValue({ id: 'art_1', runId: 'run_1', name: 'out.txt' }),
      load: jest.fn(),
    } as never,
    metrics as never,
    undefined as never,
    { record: async (data: any, tx: any) => tx.auditLog.create({ data }) } as never,
  );

  beforeEach(() => {
    runs.clear();
    events.clear();
    approvals.clear();
    steps.clear();
    sessions.clear();
    breakerRows.clear();
    permissionRows.clear();
    auditRows.length = 0;
    (service as any).permissions.invalidateCache();
    nextRun = 1;
    jest.clearAllMocks();
  });

  it('approves a frozen Skill selection before the first model delivery, never as a generic tool or session grant', async () => {
    const row = { id: 'skill-id', slug: 'review', name: 'review', content: 'Review guidance',
      manifest: { 'allowed-tools': ['Bash(git diff:*)'] } };
    prisma.skill.findMany.mockResolvedValue([row]);
    const permission = jest.spyOn((service as any).permissions, 'evaluateToolDecision').mockReturnValue({
      action: 'ask', source: 'rule', reason: 'review', policyVersion: 'v1',
    });
    try {
      const created = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'review',
        metadata: { selectedSkillRefs: ['skill-id'], selectedSkillActivationApprovalId: 'forged' } });
      expect(created.run.status).toBe('waiting_for_approval');
      expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
      const metadata = created.run.metadata as Record<string, unknown>;
      const id = metadata.selectedSkillActivationApprovalId as string;
      expect(id).not.toBe('forged');
      expect(approvals.get(id)).toMatchObject({ toolName: 'skill.activate_selection', scope: 'once',
        args: { skills: [{ skill: 'review', allowedTools: ['Bash(git diff:*)'] }] } });
      await expect(assertSelectedSkillActivationApproved(prisma as never, metadata, created.run.id, 'user_1')).rejects.toThrow('not approved');
      await expect(service.decideApproval(created.run.id, id, 'user_1', 'approved', 'session')).rejects.toThrow('Invalid Skill activation');
      permission.mockReturnValue({ action: 'ask', source: 'rule', reason: 'review', policyVersion: 'v2' });
      await expect(service.decideApproval(created.run.id, id, 'user_1', 'approved')).rejects.toThrow('policy changed');
      expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
      permission.mockReturnValue({ action: 'ask', source: 'rule', reason: 'review', policyVersion: 'v1' });
      await service.decideApproval(created.run.id, id, 'user_1', 'approved');
      await expect(assertSelectedSkillActivationApproved(prisma as never, metadata, created.run.id, 'user_1')).resolves.toBe(true);
      expect(outbox.enqueueRunRequested).toHaveBeenCalledTimes(1);
      expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
      await service.decideApproval(created.run.id, id, 'user_1', 'approved');
      expect(outbox.enqueueRunRequested).toHaveBeenCalledTimes(1);
    } finally { permission.mockRestore(); }
  });

  it('separates branch context from cumulative measured model and summary usage', async () => {
    const offPeak = new Date('2026-12-17T04:30:00Z'); // Thu 12:30 Beijing
    prisma.$queryRaw.mockResolvedValueOnce([
      { modelId: 'deepseek-flash', userMessageId: 'other-branch', summary: false, at: offPeak, usage: { inputTokens: 30, outputTokens: 4 } },
      { modelId: 'deepseek-flash', userMessageId: 'current', summary: false, at: offPeak, usage: { inputTokens: 20, outputTokens: 3, cacheReadTokens: 12 } },
      { modelId: 'deepseek-flash', userMessageId: 'current', summary: true, at: offPeak, usage: { inputTokens: 10, outputTokens: 2 } },
      { modelId: 'deepseek-flash', userMessageId: 'previous', summary: false, at: offPeak, usage: null },
    ]);
    expect(await service.getSessionTokenUsage('session', 'owner', 'deepseek-flash', ['current', 'previous'])).toEqual({
      context: { promptTokens: 20, estimatedTokens: 23, contextWindow: 1_000_000 },
      totals: { inputTokens: 60, outputTokens: 9, cacheReadTokens: 12, cacheTrackedInputTokens: 20, unknownCalls: 1, measuredCalls: 3, estimatedCostUsd: 0.000003036, unknownCostCalls: 3 },
    });
  });

  it('prices auto runs by the actual step-output model and takes context from the latest non-summary call', async () => {
    const at = new Date('2026-12-17T02:00:00Z'); // Thu 10:00 Beijing, peak
    prisma.$queryRaw.mockResolvedValueOnce([
      // Newest is a summary call: priced, but never the context source.
      { modelId: 'deepseek-flash', priceTier: 'offPeak', userMessageId: 'current', summary: true, at, usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0 } },
      // Auto routed to Luna at peak; metadata has no modelId for auto.
      { modelId: 'gpt-6-luna', priceTier: 'peak', userMessageId: 'current', summary: false, at, usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 40 } },
      { modelId: 'deepseek-flash', priceTier: 'peak', userMessageId: 'previous', summary: false, at, usage: { inputTokens: 50, outputTokens: 5, cacheReadTokens: 0 } },
    ]);
    expect(await service.getSessionTokenUsage('session', 'owner', undefined, ['current', 'previous'])).toEqual({
      context: { promptTokens: 100, estimatedTokens: 110, contextWindow: null },
      totals: { inputTokens: 160, outputTokens: 17, cacheReadTokens: 40, cacheTrackedInputTokens: 160, unknownCalls: 0, measuredCalls: 3, estimatedCostUsd: 0.0000351, unknownCostCalls: 0 },
    });
    // The query prefers the actual model on step output over metadata.
    const sql = (prisma.$queryRaw.mock.calls.at(-1)?.[0] as string[]).join('?');
    expect(sql).toContain("s.output->'model'->>'modelId'");
    expect(sql).toContain("r.metadata->>'modelId'");
  });

  it('validates inquiry ownership and answers, then resumes exactly once', async () => {
    const step = { id: 'step', status: 'started', input: {
      id: 'call', name: 'ask_user', input: { inquiries: [
        { id: 'q', header: 'Choice', question: 'Which options?', type: 'multi_select', options: ['A', 'B'] },
      ] },
    } };
    const tx = {
      agentRun: { findFirst: jest.fn().mockResolvedValue({ status: 'waiting_for_input', priority: 'interactive' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      runStep: { findFirst: jest.fn().mockResolvedValue(step),
        update: jest.fn(async ({ data }) => { step.status = data.status; }) },
      runEvent: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
    };
    const outbox = { enqueueRunRequested: jest.fn() };
    const service = new RunService({ $transaction: async (callback: any) => callback(tx) } as never,
      outbox as never, {} as never, {} as never, {} as never);
    const response = { status: 'answered', answers: { 'Which options?': ['B'] } };
    tx.agentRun.findFirst.mockResolvedValueOnce(null);
    await expect(service.answerInquiry('run', 'stranger', 'call', response)).rejects.toThrow('Run not found');
    await expect(service.answerInquiry('run', 'owner', 'call', {
      status: 'answered', answers: { 'Which options?': ['invalid'] },
    })).rejects.toThrow('Answers must match');
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
    await expect(service.answerInquiry('run', 'owner', 'call', response)).resolves.toEqual({ accepted: true });
    await expect(service.answerInquiry('run', 'owner', 'call', response)).resolves.toEqual({ accepted: true });
    expect(tx.runStep.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'succeeded', output: response }),
    }));
    expect(outbox.enqueueRunRequested).toHaveBeenCalledTimes(1);
  });

  it.each(['manual','auto'])('checks the pinned canonical inquiry policy in %s before accepting and resuming', async interactionMode => {
    const call = {id:'question',name:'AskUserQuestion',input:{questions:[{header:'Choice',question:'Which target?',multiSelect:false,
      options:[{label:'A',description:'First'},{label:'B',description:'Second'}]}]}};
    const answer = {status:'answered',answers:{'Which target?':'A'}};
    const step = {id:'step',status:'started',input:call,checkpoint:{inquiry:true,questionPolicyVersion:'v1'},output:undefined as unknown};
    const run = {status:'waiting_for_input',priority:'interactive',metadata:{sessionId:'s',chatUserMessageId:'m',interactionMode,interactionModeSource:'session'}};
    const tx = {agentRun:{findFirst:jest.fn().mockResolvedValue(run),updateMany:jest.fn().mockResolvedValue({count:1})},
      runStep:{findFirst:jest.fn().mockResolvedValue(step),update:jest.fn(async ({data})=>{step.status=data.status;step.output=data.output;})},
      runEvent:{findFirst:jest.fn().mockResolvedValue(null),create:jest.fn()}};
    const outbox = {enqueueRunRequested:jest.fn()};
    const permissions = {ensureUserPolicy:jest.fn().mockResolvedValue({}),getPlanPolicyVersion:jest.fn().mockReturnValue('v1'),
      getMode:jest.fn().mockReturnValue(interactionMode==='auto'?'auto':'manual'),
      getAutoPolicies:jest.fn().mockReturnValue(undefined),
      evaluateToolDecision:jest.fn().mockReturnValue({action:'ask',policyVersion:'v2'})};
    const service = new RunService({$transaction:async (callback:any)=>callback(tx)} as never,outbox as never,
      {} as never,{} as never,{} as never,permissions as never);
    await expect(service.answerInquiry('r','owner','question',answer)).rejects.toThrow('permission changed');
    permissions.evaluateToolDecision.mockReturnValue({action:'deny',policyVersion:'v1'});
    await expect(service.answerInquiry('r','owner','question',answer)).rejects.toThrow('permission changed');
    permissions.evaluateToolDecision.mockReturnValue({action:'ask',policyVersion:'v1'});
    permissions.getMode.mockReturnValueOnce('unknown-value');
    await expect(service.answerInquiry('r','owner','question',answer)).rejects.toThrow('permission changed');
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
    await expect(service.answerInquiry('r','owner','question',answer)).resolves.toEqual({accepted:true});
    await expect(service.answerInquiry('r','owner','question',answer)).resolves.toEqual({accepted:true});
    await expect(service.answerInquiry('r','owner','question',{status:'answered',answers:{'Which target?':'B'}})).rejects.toThrow('already answered');
    expect(outbox.enqueueRunRequested).toHaveBeenCalledTimes(1);
  });

  it('persists only an exact pending plan mode selection, without resuming or settling the review', async () => {
    const original = createHostedPlan('r','s','v1');
    const hostedPlan = applyHostedPlanFileTool(original,'Write',{path:original.path,content:'Plan A'}).plan;
    const digest = reviewDigest('r','review','Plan A');
    const metadata = {sessionId:'s',chatUserMessageId:'m',reviewBeforeExecution:true,hostedPlan,interactionMode:'manual'};
    const run = {status:'waiting_for_input',metadata,parentRunId:null};
    const step = {id:'step',status:'started',input:{id:'review',name:'ExitPlanMode',input:{planReview:{text:'Plan A',digest},inquiries:[]}}};
    const tx = {agentRun:{findFirst:jest.fn().mockResolvedValue(run),updateMany:jest.fn().mockResolvedValue({count:1})},
      runStep:{findFirst:jest.fn().mockResolvedValue(step),updateMany:jest.fn().mockResolvedValue({count:1})}};
    const outbox = {enqueueRunRequested:jest.fn()};
    const permissions = {ensureUserPolicy:jest.fn().mockResolvedValue({}),getPlanPolicyVersion:jest.fn().mockReturnValue('v1'),getMode:jest.fn().mockReturnValue('manual'),getAutoPolicies:jest.fn().mockReturnValue(undefined),evaluateToolDecision:jest.fn().mockReturnValue({action:'ask',source:'mode',policyVersion:'v1'})};
    const service = new RunService({$transaction:async (cb:any)=>cb(tx)} as never,outbox as never,{} as never,{} as never,{} as never,permissions as never);
    const body = {interactionMode:'auto',digest};
    tx.agentRun.findFirst.mockResolvedValueOnce(null);
    await expect(service.selectPlanReviewMode('r','other','review',body)).rejects.toThrow('Run not found');
    await expect(service.selectPlanReviewMode('r','owner','review',{...body,digest:'wrong'})).rejects.toThrow('Plan review has changed');
    await expect(service.selectPlanReviewMode('r','owner','review',{...body,interactionMode:'forged-mode'})).rejects.toThrow('Invalid');
    await expect(service.selectPlanReviewMode('r','owner','review',body)).resolves.toEqual({interactionMode:'auto'});
    expect(tx.agentRun.updateMany).toHaveBeenCalledWith({where:{id:'r',userId:'owner',status:'waiting_for_input',metadata:{equals:metadata}},
      data:{metadata:{...metadata,interactionMode:'auto',interactionModeSource:'plan-review'}}});
    // Bypass is a selectable plan-review execution mode too.
    await expect(service.selectPlanReviewMode('r','owner','review',{interactionMode:'bypass',digest}))
      .resolves.toEqual({interactionMode:'bypass'});
    expect(tx.runStep.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{status:'started'}}));
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
    tx.agentRun.updateMany.mockResolvedValueOnce({count:0});
    await expect(service.selectPlanReviewMode('r','owner','review',body)).rejects.toThrow('selection changed');
  });

  it('counts a committed Run once, never its idempotent reread or rolled-back enqueue', async () => {
    metrics.inc.mockClear();
    const payload = { space: { id: 'space_1', type: 'work' as const }, input: 'Metric fixture', idempotencyKey: 'run-count-fixture' };
    const first = await service.create('user_1', payload);
    const duplicate = await service.create('user_1', payload);
    expect(duplicate.run.id).toBe(first.run.id);
    expect(metrics.inc.mock.calls).toEqual([['run.created', { spaceId: 'work' }]]);
    outbox.enqueueRunRequested.mockRejectedValueOnce(new Error('outbox transaction failed'));
    await expect(service.create('user_1', { ...payload, idempotencyKey: 'run-count-abort' })).rejects.toThrow('outbox transaction failed');
    expect(metrics.inc).toHaveBeenCalledTimes(1);
  });

  it.each(['echo', null, { echo: true }, ['echo', 1]])('rejects malformed tool scope before enqueue (%p)', async (toolNames) => {
    await expect(service.create('user_1', { space: { id: 'space_1', type: 'work' }, input: 'scope fixture',
      metadata: { toolNames } })).rejects.toThrow('Invalid Run tool scope');
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
  });

  it('freezes the operator product ceiling into newly created Runs without widening requests', async () => {
    const previous = process.env.OCEAN_GATEWAY_TOOL_NAMES;
    process.env.OCEAN_GATEWAY_TOOL_NAMES = '["echo"]';
    try {
      const request = { space: { id: 'space_1', type: 'work' as const }, input: 'profile fixture' };
      const first = await service.create('user_1', { ...request, metadata: { toolNames: ['echo', 'notify.send'] } });
      expect(first.run.metadata).toMatchObject({ toolNames: ['echo'] });
      const second = await service.create('user_1', request);
      expect(second.run.metadata).toMatchObject({ toolNames: ['echo'] });
      const empty = await service.create('user_1', { ...request, metadata: { toolNames: [] } });
      expect(empty.run.metadata).toMatchObject({ toolNames: [] });
    } finally {
      if (previous === undefined) delete process.env.OCEAN_GATEWAY_TOOL_NAMES;
      else process.env.OCEAN_GATEWAY_TOOL_NAMES = previous;
    }
  });

  it('persists a queued run and its first validated event', async () => {
    const snapshot = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'Prepare a report',
    });

    expect(snapshot.run.status).toBe('queued');
    expect(snapshot.events).toMatchObject([
      { type: 'run.created', sequence: 0 },
    ]);
    expect(outbox.enqueueRunRequested).toHaveBeenCalledWith(
      prisma,
      { version: 1, runId: snapshot.run.id, userId: 'user_1' },
      1, // interactive 默认档
    );
  });

  it('resumes a Run when its approval is decided through the shared approval panel endpoint', async () => {
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'edit notebook' });
    const runId = snapshot.run.id;
    runs.get(runId).status = 'waiting_for_approval';
    const toolCall = { id: 'tc_1', name: 'NotebookEdit', input: { path: 'n.ipynb', cell_id: 'c', new_source: 'x' }, idempotencyKey: 'tc_1' };
    const approvalId = seedApproval({ runId, status: 'pending', stepInput: toolCall });
    const result = await service.decideExternalApproval(approvalId, 'user_1', 'approved');
    expect(result.status).toBe('approved');
    expect(runs.get(runId).status).toBe('queued');
    expect(outbox.enqueueToolRequested).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ runId, userId: 'user_1', toolCall }), expect.any(Number));
  });

  it('approving a classifier-paused action resumes the session breaker (issue 6)', async () => {
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'edit notebook' });
    const runId = snapshot.run.id;
    runs.get(runId).metadata = { sessionId: 'session_1' };
    runs.get(runId).status = 'waiting_for_approval';
    breakerRows.set('user_1\u0000session_1', {
      userId: 'user_1', sessionKey: 'session_1',
      consecutiveBlocks: 3, totalBlocks: 5, consecutiveNoVerdict: 0,
      paused: true, updatedAt: new Date(),
    });
    const approvalId = seedApproval({
      runId, status: 'pending', sessionId: 'session_1',
      policyRuleId: 'auto:classifier-paused',
      stepInput: { id: 'tc_1', name: 'NotebookEdit', input: { path: 'n.ipynb' } },
    });
    await service.decideApproval(runId, approvalId, 'user_1', 'approved');
    const row = breakerRows.get('user_1\u0000session_1');
    expect(row.paused).toBe(false);
    expect(row.consecutiveBlocks).toBe(0);
    expect(row.totalBlocks).toBe(5); // cumulative survives a consecutive resume
  });

  it('stores session scope only for session-scoped approvals', async () => {
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'edit notebook' });
    const runId = snapshot.run.id;
    runs.get(runId).status = 'waiting_for_approval';
    const noSession = seedApproval({ runId, status: 'pending', stepInput: { id: 'tc_1', name: 'NotebookEdit', input: { path: 'n.ipynb' } } });
    await expect(service.decideApproval(runId, noSession, 'user_1', 'approved', 'session')).rejects.toThrow('session-scoped');
    const withSession = seedApproval({ runId, status: 'pending', sessionId: 'session_1', stepInput: { id: 'tc_2', name: 'NotebookEdit', input: { path: 'n.ipynb' } } });
    await service.decideApproval(runId, withSession, 'user_1', 'approved', 'session');
    expect(approvals.get(withSession).scope).toBe('session');
  });

  it('looks up an exact unexpired session grant and rejects different arguments', async () => {
    const { createHash } = require('crypto');
    const { canonicalPermissionInput } = require('@ocean/core');
    const args = { to: 'alice' };
    const argsHash = createHash('sha256').update(canonicalPermissionInput(args)).digest('hex');
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'notify' });
    const approvalId = seedApproval({ runId: snapshot.run.id, status: 'approved', sessionId: 'session_1', scope: 'session', argsHash, policyVersion: 'cli-v1' });
    expect(approvalId).toBeDefined();
    await expect(service.lookupSessionGrant('user_1', { sessionId: 'session_1', toolName: 'notify.send', args, policyVersion: 'cli-v1' })).resolves.toEqual({ granted: true });
    await expect(service.lookupSessionGrant('user_1', { sessionId: 'session_1', toolName: 'notify.send', args: { to: 'bob' }, policyVersion: 'cli-v1' })).resolves.toEqual({ granted: false });
    await expect(service.lookupSessionGrant('other', { sessionId: 'session_1', toolName: 'notify.send', args, policyVersion: 'cli-v1' })).resolves.toEqual({ granted: false });
  });

  it('cancels a Run on rejection and refuses another user’s approval decision', async () => {
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'edit notebook' });
    const runId = snapshot.run.id;
    runs.get(runId).status = 'waiting_for_approval';
    const approvalId = seedApproval({ runId, status: 'pending', stepInput: { id: 'tc_1', name: 'NotebookEdit', input: { path: 'n.ipynb' } } });
    await expect(service.decideExternalApproval(approvalId, 'other', 'approved')).rejects.toThrow('not found');
    const result = await service.decideExternalApproval(approvalId, 'user_1', 'rejected');
    expect(result.status).toBe('rejected');
    expect(runs.get(runId).status).toBe('cancelled');
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  });

  it('allows only one concurrent Run approval decision and never resumes a cancelled Run', async () => {
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'edit notebook' });
    const runId = snapshot.run.id;
    const approvalId = seedApproval({ runId, status: 'pending', stepInput: { id: 'tc_1', name: 'NotebookEdit', input: { path: 'n.ipynb' } } });
    await Promise.all([
      service.decideApproval(runId, approvalId, 'user_1', 'approved'),
      service.decideApproval(runId, approvalId, 'user_1', 'rejected'),
    ]);
    expect(approvals.get(approvalId).status).toBe('approved');
    expect(runs.get(runId).status).toBe('queued');
    expect(outbox.enqueueToolRequested).toHaveBeenCalledTimes(1);

    const second = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'another' });
    const secondApproval = seedApproval({ runId: second.run.id, status: 'pending' });
    runs.get(second.run.id).status = 'cancelled';
    await service.decideApproval(second.run.id, secondApproval, 'user_1', 'approved');
    expect(runs.get(second.run.id).status).toBe('cancelled');
    expect(outbox.enqueueToolRequested).toHaveBeenCalledTimes(1);
  });

  it('cancels pending approvals and undispatched device requests with the Run', async () => {
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'edit notebook' });
    const runId = snapshot.run.id;
    const approvalId = seedApproval({ runId, status: 'pending' });
    await service.cancel(runId, 'user_1');
    expect(approvals.get(approvalId).status).toBe('rejected');
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ topic: 'device.rpc', aggregateId: runId, status: 'pending' }) }));
    await service.decideApproval(runId, approvalId, 'user_1', 'approved');
    expect(runs.get(runId).status).toBe('cancelled');
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  });

  it('persists priority and maps critical to outbox rank 0 (Phase 4.6)', async () => {
    const snapshot = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'urgent',
      priority: 'critical',
    });

    expect(snapshot.run.priority).toBe('critical');
    expect(outbox.enqueueRunRequested).toHaveBeenCalledWith(
      prisma,
      { version: 1, runId: snapshot.run.id, userId: 'user_1' },
      0,
    );
  });

  it('returns the existing run for the same user idempotency key', async () => {
    const request = {
      space: { id: 'space_1', type: 'code' as const },
      input: 'Review',
      idempotencyKey: 'request_1',
    };
    const first = await service.create('user_1', request);
    const second = await service.create('user_1', request);

    expect(second.run.id).toBe(first.run.id);
    expect(agentRun.create).toHaveBeenCalledTimes(1);
  });

  it('rejects access from another user', async () => {
    const snapshot = await service.create('user_1', {
      space: { id: 'space_1', type: 'life' },
      input: 'Plan',
    });

    await expect(service.get(snapshot.run.id, 'user_2')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('cancels a queued run and appends a sequenced event', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'Prepare',
    });
    const cancelled = await service.cancel(created.run.id, 'user_1');

    expect(cancelled.run.status).toBe('cancelled');
    expect(cancelled.events.at(-1)).toMatchObject({
      type: 'run.status_changed',
      status: 'cancelled',
      sequence: 1,
    });
  });

  it('lists events after a sequence for the owner and rejects other users', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    const runningEvent = {
      id: 'evt_2',
      runId: created.run.id,
      sequence: 1,
      occurredAt: '2026-09-15T03:00:00.000Z',
      type: 'run.status_changed',
      status: 'running',
    };
    await runEvent.create({
      data: {
        id: runningEvent.id,
        runId: runningEvent.runId,
        sequence: runningEvent.sequence,
        type: runningEvent.type,
        payload: runningEvent,
        occurredAt: new Date(runningEvent.occurredAt),
      },
    });

    // after=0 → 只回放 sequence>0 的事件（断线续读语义）
    const next = await service.listEvents(created.run.id, 'user_1', 0);
    expect(next.map((e) => e.sequence)).toEqual([1]);
    expect(next[0]).toMatchObject({
      type: 'run.status_changed',
      status: 'running',
    });

    // 缺省 after → 全量
    const all = await service.listEvents(created.run.id, 'user_1');
    expect(all.map((e) => e.sequence)).toEqual([0, 1]);

    // 越权访问被拒
    await expect(
      service.listEvents(created.run.id, 'user_2', 0),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.listEvents('missing', 'user_1', 0)).rejects.toThrow(
      /not found/,
    );
  });

  it('preserves historic event ids and normalizes stored sequence in both projections', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' }, input: 'hi',
    });
    const runId = created.run.id;
    const payload = { id: 'historic-payload-id', runId, sequence: 0,
      type: 'approval.requested', occurredAt: '2026-09-15T03:00:00.000Z',
      approval: { id: 'approval-history', runId, toolCallId: 'tc-history', status: 'pending' } };
    await runEvent.create({ data: { id: 'historic-row-id', runId, sequence: 1,
      type: payload.type, occurredAt: new Date(payload.occurredAt), payload } });
    const expected = { ...payload, sequence: 1 };
    expect(await service.listEvents(runId, 'user_1', 0)).toEqual([expected]);
    expect((await service.get(runId, 'user_1')).events.at(-1)).toEqual(expected);
  });

  it.each(['envelope', 'approval', 'step', 'artifact'])('rejects cross-Run %s identity in snapshot and event replay', async (kind) => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' }, input: 'hi',
    });
    const runId = created.run.id;
    const other = await service.create('user_2', {
      space: { id: 'space_1', type: 'work' }, input: 'other',
    });
    const base = { id: 'mismatched-event', runId, sequence: 1, occurredAt: '2026-09-15T03:00:00.000Z' };
    const payload = kind === 'approval' ? { ...base, type: 'approval.requested',
      approval: { id: 'foreign-approval', runId: other.run.id, toolCallId: 'tc', status: 'pending' } }
      : kind === 'step' ? { ...base, type: 'run.step_started',
        step: { id: 'foreign-step', runId: other.run.id, seq: 0, kind: 'tool_call', status: 'started', startedAt: base.occurredAt } }
      : kind === 'artifact' ? { ...base, type: 'artifact.created',
        artifact: { id: 'foreign-artifact', runId: other.run.id, kind: 'file', name: 'private.txt', contentType: 'text/plain', uri: 'fixture://private' } }
      : { ...base, runId: other.run.id, type: 'run.output_delta', delta: 'foreign output' };
    await runEvent.create({ data: { id: base.id, runId, sequence: 1,
      type: payload.type, occurredAt: new Date(base.occurredAt), payload } });
    await expect(service.listEvents(runId, 'user_1', 0)).rejects.toThrow('Run event identity mismatch');
    await expect(service.get(runId, 'user_1')).rejects.toThrow('Run event identity mismatch');
  });

  it('enqueues a tool call request for an owned run (Phase 4.4)', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    const result = await service.createToolCall(created.run.id, 'user_1', {
      id: 'tc_1',
      name: 'echo',
      input: { text: 'hi' },
      idempotencyKey: 'k1',
    });

    expect(result).toEqual({
      accepted: true,
      runId: created.run.id,
      toolCallId: 'tc_1',
    });
    expect(outbox.enqueueToolRequested).toHaveBeenCalledWith(
      prisma,
      {
        version: 1,
        runId: created.run.id,
        userId: 'user_1',
        toolCall: {
          id: 'tc_1',
          name: 'echo',
          input: { text: 'hi' },
          idempotencyKey: 'k1',
        },
      },
      1,
    );
  });

  it('rejects tool call requests from another user or a missing run', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    const toolCall = { id: 'tc_1', name: 'echo', input: { text: 'hi' } };

    await expect(
      service.createToolCall(created.run.id, 'user_2', toolCall),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.createToolCall('missing', 'user_1', toolCall),
    ).rejects.toThrow(/not found/);
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  });

  it('approves a pending approval: run → queued and tool.requested redelivered (Phase 4.5)', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    const approvalId = seedApproval({
      runId: created.run.id,
      status: 'pending',
      stepInput: {
        id: 'tc_1',
        name: 'notify.send',
        input: { to: 'alice' },
        idempotencyKey: 'k_app',
      },
    });

    const snapshot = await service.decideApproval(
      created.run.id,
      approvalId,
      'user_1',
      'approved',
    );

    // Run 回到 queued（续跑），审批记录 approved，审批步骤 succeeded + checkpoint
    expect(snapshot.run.status).toBe('queued');
    expect(approvals.get(approvalId).status).toBe('approved');
    expect(approvals.get(approvalId).decidedBy).toBe('user_1');
    const step = steps.get(approvalId);
    expect(step.status).toBe('succeeded');
    expect(step.checkpoint).toMatchObject({ approval: 'approved' });
    // 同一 toolCall（含 idempotencyKey）被重新投递
    expect(outbox.enqueueToolRequested).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        runId: created.run.id,
        userId: 'user_1',
        toolCall: {
          id: 'tc_1',
          name: 'notify.send',
          input: { to: 'alice' },
          idempotencyKey: 'k_app',
        },
      }),
      1,
    );
    // 事件：approval 步骤完成 + run → queued
    const eventTypes = (events.get(created.run.id) ?? []).map(
      (e) => e.payload.type,
    );
    expect(eventTypes).toContain('run.step_completed');
    expect(eventTypes).toContain('run.status_changed');
  });

  it('rejects a pending approval: run → cancelled and nothing redelivered (Phase 4.5)', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    const approvalId = seedApproval({
      runId: created.run.id,
      status: 'pending',
      stepInput: {
        id: 'tc_1',
        name: 'notify.send',
        input: { to: 'alice' },
      },
    });

    const snapshot = await service.decideApproval(
      created.run.id,
      approvalId,
      'user_1',
      'rejected',
    );

    expect(snapshot.run.status).toBe('cancelled');
    expect(approvals.get(approvalId).status).toBe('rejected');
    expect(steps.get(approvalId).status).toBe('failed');
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  });

  it('rejected with feedback resumes the run and pins feedback for the model (A8)', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    const approvalId = seedApproval({
      runId: created.run.id,
      status: 'pending',
      stepInput: { id: 'tc_1', name: 'notify.send', input: { to: 'alice' } },
    });
    const snapshot = await service.decideApproval(
      created.run.id, approvalId, 'user_1', 'rejected', 'once',
      undefined, false, '  use email instead  ',
    );
    expect(snapshot.run.status).toBe('queued');
    expect(approvals.get(approvalId)).toMatchObject({
      status: 'rejected', feedback: 'use email instead',
    });
    expect(steps.get(approvalId).checkpoint).toMatchObject({
      approval: 'rejected', continueOnDeny: true, feedback: 'use email instead',
    });
    expect(outbox.enqueueToolRequested).toHaveBeenCalled();
    // Already decided: a second decision is idempotent, note or not.
    const again = await service.decideApproval(
      created.run.id, approvalId, 'user_1', 'approved', 'once',
      undefined, false, 'nope',
    );
    expect(again.run.status).toBe('queued');
    expect(approvals.get(approvalId)).toMatchObject({ status: 'rejected' });
  });

  it('approve-and-switch-to-auto moves the run and session tier together', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    sessions.set('sess_1', { id: 'sess_1', userId: 'user_1', permissionMode: 'manual' });
    runs.get(created.run.id).metadata = { sessionId: 'sess_1', interactionMode: 'manual' };
    const approvalId = seedApproval({
      runId: created.run.id,
      status: 'pending',
      sessionId: 'sess_1',
      stepInput: { id: 'tc_1', name: 'notify.send', input: { to: 'alice' } },
    });
    const snapshot = await service.decideApproval(
      created.run.id, approvalId, 'user_1', 'approved', 'auto',
      undefined, false, 'go ahead',
    );
    expect(snapshot.run.status).toBe('queued');
    expect(approvals.get(approvalId)).toMatchObject({
      status: 'approved', scope: 'auto', feedback: 'go ahead',
    });
    expect(runs.get(created.run.id).metadata).toMatchObject({
      interactionMode: 'auto', interactionModeSource: 'approval',
    });
    expect(sessions.get('sess_1').permissionMode).toBe('auto');
    expect(outbox.enqueueToolRequested).toHaveBeenCalled();
  });

  it('is idempotent for an already-decided approval (Phase 4.5)', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    const approvalId = seedApproval({
      runId: created.run.id,
      status: 'approved',
    });

    const snapshot = await service.decideApproval(
      created.run.id,
      approvalId,
      'user_1',
      'rejected',
    );

    // 已决策 → 幂等返回，不再改状态/不重复投递
    expect(snapshot.run.status).toBe('queued');
    expect(prisma.runApproval.update).not.toHaveBeenCalled();
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  });

  it('rejects approval decisions from another user or a mismatched approval', async () => {
    const created = await service.create('user_1', {
      space: { id: 'space_1', type: 'work' },
      input: 'hi',
    });
    const approvalId = seedApproval({
      runId: created.run.id,
      status: 'pending',
    });

    await expect(
      service.decideApproval(created.run.id, approvalId, 'user_2', 'approved'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.decideApproval(
        created.run.id,
        'appr_missing',
        'user_1',
        'approved',
      ),
    ).rejects.toThrow(/not found/);
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  });
  it('stamps the session permission mode server-side and discards forged client modes (A3)', async () => {
    sessions.set('s1', { id: 's1', userId: 'user_1', permissionMode: 'manual', executionEnvironment: 'cloud', cliSessionId: null, cliSyncEnabled: false });
    const forged = await service.create('user_1', {
      space: { id: 'work', type: 'work' }, input: 'hi',
      metadata: { sessionId: 's1', interactionMode: 'bypass', interactionModeSource: 'session' },
    });
    expect(forged.run.metadata).toMatchObject({ interactionMode: 'manual', interactionModeSource: 'session' });

    // Another user's session, a local session, and a CLI-sync mirror stamp nothing.
    sessions.set('s2', { id: 's2', userId: 'other', permissionMode: 'bypass', executionEnvironment: 'cloud', cliSessionId: null, cliSyncEnabled: false });
    sessions.set('s3', { id: 's3', userId: 'user_1', permissionMode: 'bypass', executionEnvironment: 'local', cliSessionId: null, cliSyncEnabled: false });
    sessions.set('s4', { id: 's4', userId: 'user_1', permissionMode: 'bypass', executionEnvironment: 'cloud', cliSessionId: 'cli-1', cliSyncEnabled: true });
    for (const sessionId of ['s2', 's3', 's4']) {
      const created = await service.create('user_1', {
        space: { id: 'work', type: 'work' }, input: 'hi',
        metadata: { sessionId, interactionMode: 'bypass' },
      });
      expect(created.run.metadata).not.toHaveProperty('interactionMode');
      expect(created.run.metadata).not.toHaveProperty('interactionModeSource');
    }
    // No session at all: forged mode is dropped, not trusted.
    const bare = await service.create('user_1', {
      space: { id: 'work', type: 'work' }, input: 'hi',
      metadata: { interactionMode: 'bypass', interactionModeSource: 'session' },
    });
    expect(bare.run.metadata).not.toHaveProperty('interactionMode');
  });

  it('persistent approval appends an allow rule to the approver own row, deduplicated and audited (A4)', async () => {
    permissionRows.set('user_1', { userId: 'user_1', settings: { mode: 'manual', allow: ['echo'] }, version: 4 });
    permissionRows.set('other', { userId: 'other', settings: { mode: 'manual' }, version: 1 });
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'notify' });
    const runId = snapshot.run.id;
    runs.get(runId).status = 'waiting_for_approval';
    runs.get(runId).spaceId = 'work';
    const approvalId = seedApproval({ runId, status: 'pending', stepInput: { id: 'tc_1', name: 'notify.send', input: { to: 'alice' } } });
    await service.decideApproval(runId, approvalId, 'user_1', 'approved', 'persistent');
    expect(approvals.get(approvalId)).toMatchObject({ status: 'approved', scope: 'persistent' });
    // A8: the rule pins this exact operation (argsHash), not the tool name.
    const pattern = permissionRows.get('user_1').settings.rules[0].pattern;
    expect(pattern).toMatch(/^notify\.send\(argsHash:[0-9a-f]{64}\)$/);
    expect(permissionRows.get('user_1')).toEqual({
      userId: 'user_1', version: 5,
      settings: { mode: 'manual', allow: ['echo'], rules: [{ action: 'allow', pattern }] },
    });
    expect(permissionRows.get('other').version).toBe(1);
    expect(auditRows).toEqual([expect.objectContaining({
      actorUserId: 'user_1', action: 'permission.rule_added', spaceId: 'work', runId,
      toolName: 'notify.send',
      inputJson: expect.objectContaining({ pattern, version: 5 }),
    })]);

    // A second persistent approval for the same exact operation
    // deduplicates: no new rule, no version bump, no second audit row.
    const second = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'notify again' });
    runs.get(second.run.id).status = 'waiting_for_approval';
    runs.get(second.run.id).spaceId = 'work';
    const secondApproval = seedApproval({ runId: second.run.id, status: 'pending', stepInput: { id: 'tc_2', name: 'notify.send', input: { to: 'bob' } } });
    await service.decideApproval(second.run.id, secondApproval, 'user_1', 'approved', 'persistent');
    expect(permissionRows.get('user_1').version).toBe(5);
    expect(permissionRows.get('user_1').settings.rules).toHaveLength(1);
    expect(auditRows).toHaveLength(1);
  });

  it('persistent approval is forbidden under allowManagedPermissionRulesOnly (A4)', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-managed-run-'));
    const file = path.join(root, 'managed.json');
    fs.writeFileSync(file, JSON.stringify({ allowManagedPermissionRulesOnly: true }));
    const original = process.env.OCEAN_MANAGED_SETTINGS_PATH;
    process.env.OCEAN_MANAGED_SETTINGS_PATH = file;
    try {
      const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'notify' });
      const runId = snapshot.run.id;
      runs.get(runId).status = 'waiting_for_approval';
      const approvalId = seedApproval({ runId, status: 'pending', stepInput: { id: 'tc_1', name: 'notify.send', input: {} } });
      await expect(service.decideApproval(runId, approvalId, 'user_1', 'approved', 'persistent'))
        .rejects.toThrow(/allowManagedPermissionRulesOnly/);
      expect(approvals.get(approvalId).status).toBe('pending');
      expect(permissionRows.has('user_1')).toBe(false);
    } finally {
      if (original === undefined) delete process.env.OCEAN_MANAGED_SETTINGS_PATH;
      else process.env.OCEAN_MANAGED_SETTINGS_PATH = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('strips forged life-scene markers from ordinary Run creation (docs/specs/olo-device.md)', async () => {
    const snapshot = await service.create('user_1', {
      space: { id: 'work', type: 'work' }, input: 'hello',
      metadata: {
        productProfile: 'olo',
        lifePermissionProfile: 'conservative',
        oloTurn: { subjectId: 'person_1', sourceBodyId: 'iphone_1' },
        interactionMode: 'bypass',
      },
    } as never);
    const metadata = snapshot.run.metadata as Record<string, unknown>;
    expect(metadata.productProfile).toBeUndefined();
    expect(metadata.lifePermissionProfile).toBeUndefined();
    expect(metadata.oloTurn).toBeUndefined();
    expect(metadata.interactionMode).toBeUndefined();
  });

  it('forced life confirmation approves once only: auto/session/persistent are refused', async () => {
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'send' });
    const runId = snapshot.run.id;
    const approvalId = seedApproval({
      runId, status: 'pending', sessionId: 'session_1',
      policyRuleId: 'life:forced-confirmation:message',
      stepInput: { id: 'tc_1', name: 'notify.send', input: { to: 'alice', message: 'hi' } },
    });
    for (const scope of ['auto', 'session', 'persistent'] as const) {
      await expect(service.decideApproval(runId, approvalId, 'user_1', 'approved', scope))
        .rejects.toThrow('one-time confirmation');
    }
    expect(approvals.get(approvalId).status).toBe('pending');
    await service.decideApproval(runId, approvalId, 'user_1', 'approved', 'once');
    expect(approvals.get(approvalId)).toMatchObject({ status: 'approved', scope: 'once' });
  });

  it('pending interaction projection carries forcedConfirmation without a rule pattern', async () => {
    const snapshot = await service.create('user_1', { space: { id: 'work', type: 'work' }, input: 'pay' });
    const runId = snapshot.run.id;
    runs.get(runId).metadata = { sessionId: 'session_1', chatUserMessageId: 'msg_1' };
    runs.get(runId).status = 'waiting_for_approval';
    seedApproval({
      runId, status: 'pending',
      policyRuleId: 'life:forced-confirmation:payment',
      stepInput: { id: 'tc_1', name: 'pay_invoice', input: { amount: 1 } },
    });
    (prisma as any).agentRun.findFirst = jest.fn(async () => runs.get(runId));
    const pending = await service.getPendingChatInteraction('session_1', 'user_1', ['msg_1']);
    expect(pending).toMatchObject({
      kind: 'approval',
      data: { forcedConfirmation: 'payment', toolName: 'notify.send' },
    });
    expect((pending as any).data.rulePattern).toBeUndefined();
  });


});

describe('RunService retry/resume (Phase 3 尾项：resume/retry 产品 API)', () => {
  const runs = new Map<string, any>();
  const events = new Map<string, any[]>();
  let nextRun = 100;
  const agentRun = {
    findUnique: jest.fn(async ({ where, include }: any) => {
      const run = runs.get(where.id) ?? null;
      return run && include
        ? { ...run, events: events.get(run.id) ?? [] }
        : run;
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const run = {
        ...runs.get(where.id),
        ...data,
        updatedAt: new Date('2026-09-15T05:00:00.000Z'),
      };
      runs.set(run.id, run);
      return run;
    }),
  };
  const runEvent = {
    create: jest.fn(async ({ data }: any) => {
      const row = { ...data };
      events.set(data.runId, [...(events.get(data.runId) ?? []), row]);
      return row;
    }),
    findFirst: jest.fn(async ({ where }: any) => {
      const all = events.get(where?.runId) ?? [];
      return all.length
        ? all.reduce((max, e) => (e.sequence > max.sequence ? e : max))
        : null;
    }),
    findMany: jest.fn(async () => []),
  };
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    agentRun,
    runEvent,
    outboxEvent: { findFirst: jest.fn().mockResolvedValue(null) },
    runApproval: { findUnique: jest.fn(), update: jest.fn() },
    runStep: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn(), update: jest.fn() },
    runtimeCoreEvent: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (operation: (t: any) => unknown) =>
      operation(prisma),
    ),
  };
  const outbox = {
    enqueueRunRequested: jest.fn(),
    enqueueToolRequested: jest.fn(),
  };
  const spaceService = {
    requireAccessibleSpace: jest
      .fn()
      .mockResolvedValue({ id: 'work', type: 'work' }),
  };
  const service = new RunService(
    prisma as never,
    outbox as never,
    spaceService as never,
    {
      save: jest
        .fn()
        .mockResolvedValue({ id: 'art_1', runId: 'run_1', name: 'out.txt' }),
      load: jest.fn(),
    } as never,
    { inc: jest.fn() } as never,
  );

  function seedRun(status: string, priority = 'interactive') {
    const id = `run_${nextRun++}`;
    const now = new Date('2026-09-15T04:00:00.000Z');
    runs.set(id, {
      id,
      userId: 'user_1',
      spaceId: 'space_1',
      spaceType: 'work',
      input: 'hello',
      status,
      priority,
      idempotencyKey: null,
      metadata: null,
      createdAt: now,
      updatedAt: now,
    });
    events.set(id, [
      {
        sequence: 0,
        payload: {
          id: `ev_${id}`,
          runId: id,
          sequence: 0,
          type: 'run.created',
          status: 'queued',
          occurredAt: now.toISOString(),
        },
      },
    ]);
    return id;
  }

  beforeEach(() => {
    runs.clear();
    events.clear();
    nextRun = 100;
    jest.clearAllMocks();
    (prisma.outboxEvent.findFirst as jest.Mock).mockResolvedValue(null);
  });

  it('retry 将 failed run 重新入队并投递 run.requested', async () => {
    const id = seedRun('failed');
    const snapshot = await service.retry(id, 'user_1');
    expect(snapshot.run.status).toBe('queued');
    expect(runs.get(id).status).toBe('queued');
    expect(outbox.enqueueRunRequested).toHaveBeenCalledTimes(1);
    const lastEvent = events.get(id)!.at(-1)!;
    expect(lastEvent.type).toBe('run.status_changed');
    expect(lastEvent.payload.status).toBe('queued');
  });

  it('rejects retry before delivery when a tool outcome is unknown', async () => {
    const id = seedRun('cancelled');
    prisma.runStep.findFirst.mockResolvedValueOnce({ id: 'unresolved-step' });
    await expect(service.retry(id, 'user_1')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.runStep.findFirst).toHaveBeenCalledWith({
      where: { runId: id, kind: 'tool_call', status: 'unknown' }, select: { id: true },
    });
    expect(runEvent.create).not.toHaveBeenCalled();
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
  });

  it('retry 幂等：存在 pending run.requested 时不重复投递', async () => {
    const id = seedRun('failed');
    (prisma.outboxEvent.findFirst as jest.Mock).mockResolvedValue({
      id: 'm1',
      status: 'pending',
    });
    await service.retry(id, 'user_1');
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
  });

  it('retry 拒绝非终态状态（queued / running / succeeded）', async () => {
    await expect(
      service.retry(seedRun('queued'), 'user_1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.retry(seedRun('running'), 'user_1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.retry(seedRun('succeeded'), 'user_1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('resume 仅允许 paused / waiting_for_input', async () => {
    await expect(
      service.resume(seedRun('paused'), 'user_1'),
    ).resolves.toMatchObject({ run: { status: 'queued' } });
    await expect(
      service.resume(seedRun('waiting_for_input'), 'user_1'),
    ).resolves.toMatchObject({ run: { status: 'queued' } });
    await expect(
      service.resume(seedRun('waiting_for_approval'), 'user_1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.resume(seedRun('failed'), 'user_1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('retry 越权抛 Forbidden', async () => {
    const id = seedRun('failed');
    await expect(service.retry(id, 'other_user')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });


});
