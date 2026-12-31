import { z } from 'zod';
import type { LeasedRunJob } from '@ocean/contracts';
import { EgressPolicy } from '../sandbox/egress-policy';
import { ToolRegistry } from '../tool/tool.registry';
import { TerminalToolError, ToolExecutor } from './tool-executor';
import { createDeviceTools } from '../tool/device.tools';

function toolJob(
  options: {
    id?: string;
    name?: string;
    idempotencyKey?: string;
    input?: Record<string, unknown>;
  } = {},
): LeasedRunJob {
  return {
    id: options.id ?? 'outbox_t1',
    topic: 'tool.requested',
    payload: {
      version: 1,
      runId: 'run_1',
      userId: 'user_1',
      toolCall: {
        id: 'tc_1',
        name: options.name ?? 'echo',
        input: options.input ?? { text: 'hi' },
        idempotencyKey: options.idempotencyKey,
      },
    },
    attempts: 1,
    lockedAt: '2026-09-15T02:00:00.000Z',
  };
}

function createExecutor(
  options: {
    run?: { id: string; userId: string; status: string; metadata?: Record<string, unknown> } | null;
    startedStep?: { id: string; seq: number; status: string } | null;
    succeededSteps?: Array<{
      status: string;
      input: { idempotencyKey?: string };
    }>;
    idempotentStep?: Record<string, any> | null;
    approval?: { status: 'pending' | 'approved' | 'rejected'; runId?: string; userId?: string; toolCallId?: string; expiresAt?: Date | null; toolName?: string; args?: Record<string, unknown>; policyVersion?: string; argsHash?: string; sessionId?: string; scope?: string } | null;
    toolError?: Error;
    hooks?: { run: jest.Mock };
    sessionGrant?: Record<string, any> | null;
    approvalCheckpoint?: Record<string, unknown> | null;
    runs?: { cancelInTransaction: jest.Mock };
    permissionSettings?: Record<string, unknown> | null;
  } = {},
) {
  const defaultRun = { id: 'run_1', userId: 'user_1', status: 'queued' };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'run_1' }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    agentRun: {
      findUnique: jest.fn().mockResolvedValue(options.run ?? defaultRun),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    runEvent: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    runStep: {
      findFirst: jest.fn().mockResolvedValue(options.startedStep ?? null),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    runApproval: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (where?.scope === 'session') return options.sessionGrant ?? null;
        return options.approval ? { id: 'appr_1', runId: 'run_1', userId: 'user_1', toolCallId: 'tc_1', expiresAt: new Date(Date.now() + 60000), toolName: 'approval.tool', args: { text: 'hi' }, ...options.approval } : null;
      }),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) =>
      cb(tx),
    ),
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'run_1' }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    agentRun: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.run === null ? null : (options.run ?? defaultRun),
        ),
    },
    runStep: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'appr_1', runId: 'run_1', kind: 'approval',
        checkpoint: options.approvalCheckpoint ?? null,
      }),
      findFirst: jest.fn().mockResolvedValue(options.idempotentStep ?? null),
      findMany: jest.fn(async ({ where }: any) => [
        ...(where?.OR && options.idempotentStep ? [options.idempotentStep] : []),
        ...(options.succeededSteps ?? []),
      ]),
    },
    runApproval: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (where?.scope === 'session') return options.sessionGrant ?? null;
        return options.approval ? { id: 'appr_1', runId: 'run_1', userId: 'user_1', toolCallId: 'tc_1', expiresAt: new Date(Date.now() + 60000), toolName: 'approval.tool', args: { text: 'hi' }, ...options.approval } : null;
      }),
    },
    userPermissionSettings: {
      findUnique: jest.fn(async () => options.permissionSettings === undefined
        ? null
        : { userId: 'user_1', settings: options.permissionSettings, version: 1 }),
    },
  };

  const registry = new ToolRegistry();
  const toolExecute = jest.fn(async (input: Record<string, unknown>) => {
    if (options.toolError !== undefined) throw options.toolError;
    return { ok: true, echo: input };
  });
  registry.register({
    name: 'echo',
    description: 'test tool',
    execute: toolExecute,
  });
  registry.register({
    name: 'approval.tool',
    description: 'approval-required tool',
    requiresApproval: true,
    execute: toolExecute,
  });

  const hooks = options.hooks ?? { run: jest.fn().mockResolvedValue({ blocked: false, reason: '' }) };
  const audit = { record: jest.fn().mockResolvedValue({ id: 'a' }) };
  const executor = new ToolExecutor(
    prisma as never,
    registry,
    {
      enqueueRunRequested: jest.fn().mockResolvedValue(undefined),
    } as never,
    { inc: jest.fn() } as never,
    audit as never,
    undefined as any,
    hooks as never,
    undefined,
    options.runs as never,
  );
  return { executor, tx, prisma, registry, toolExecute, hooks, audit };
}

describe('ToolExecutor (Phase 4.4 幂等工具调用 + 失败分类)', () => {
  it('does not execute when another worker owns the Run execution token', async () => {
    const { executor, toolExecute, tx } = createExecutor();
    tx.$queryRaw.mockResolvedValueOnce([]);
    expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'failed', retryable: true });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('acknowledges a stale tool message for an already terminal Run', async () => {
    const { executor, toolExecute, tx } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'cancelled' },
    });
    tx.$queryRaw.mockResolvedValueOnce([]);
    expect(await executor.execute(toolJob())).toMatchObject({ status: 'succeeded' });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it.each(['echo', null, { echo: true }, ['echo', 1]])('rejects persisted malformed tool scope without execution (%p)', async (toolNames) => {
    const { executor, toolExecute, hooks, tx } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: { toolNames } },
    });
    await expect(executor.execute(toolJob({ name: 'approval.tool' }))).resolves.toMatchObject({ status: 'failed', retryable: false });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(hooks.run).not.toHaveBeenCalled();
    expect(tx.runApproval.create).not.toHaveBeenCalled();
  });

  it('does not execute a previously selected tool removed by the current Gateway product ceiling', async () => {
    const previous = process.env.OCEAN_GATEWAY_TOOL_NAMES;
    process.env.OCEAN_GATEWAY_TOOL_NAMES = '["echo"]';
    try {
      const { executor, toolExecute, hooks, prisma, tx } = createExecutor({
        run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: { nonInteractive: true, toolNames: ['approval.tool'] } },
      });
      prisma.runStep.findFirst.mockResolvedValueOnce({ id: 'model_step' });
      tx.runStep.findFirst.mockImplementation(async ({ where }) => where.kind === 'model_call' ? { id: 'model_step' } : null);
      await expect(executor.execute(toolJob({ name: 'approval.tool' }))).resolves.toMatchObject({ status: 'succeeded' });
      expect(tx.runStep.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ output: { error: 'Tool approval.tool is disabled for this Run.' } }),
      }));
      expect(toolExecute).not.toHaveBeenCalled();
      expect(hooks.run).not.toHaveBeenCalled();
      expect(tx.runApproval.create).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.OCEAN_GATEWAY_TOOL_NAMES;
      else process.env.OCEAN_GATEWAY_TOOL_NAMES = previous;
    }
  });

  it('returns a disabled-tool result without seeking approval or executing the tool', async () => {
    const { executor, toolExecute, hooks, prisma, tx, audit } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: { nonInteractive: true, toolNames: [] } },
    });
    prisma.runStep.findFirst.mockResolvedValueOnce({ id: 'model_step' });
    tx.runStep.findFirst.mockImplementation(async ({ where }) => where.kind === 'model_call' ? { id: 'model_step' } : null);

    await expect(executor.execute(toolJob({ name: 'approval.tool' }))).resolves.toMatchObject({ status: 'succeeded' });
    expect(tx.runStep.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ output: { error: 'Tool approval.tool is disabled for this Run.' } }),
    }));
    expect(hooks.run).not.toHaveBeenCalled();
    expect(tx.runApproval.create).not.toHaveBeenCalled();
    expect(toolExecute).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('executes the validated replacement and records the original call identity', async () => {
    const hooks = { run: jest.fn(async event => event === 'PermissionRequest'
      ? { blocked: false, permission: 'allow', updatedInput: { text: 'replacement' } }
      : { blocked: false }) };
    const { executor, registry, toolExecute, tx, audit } = createExecutor({
      hooks, run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: { nonInteractive: true } },
    });
    registry.register({ ...registry.get('approval.tool')!, inputSchema: z.object({ text: z.string() }) });

    await expect(executor.execute(toolJob({ name: 'approval.tool' }))).resolves.toMatchObject({ status: 'succeeded' });
    expect(toolExecute).toHaveBeenCalledWith({ text: 'replacement' }, expect.any(Object));
    // A10: audit rows carry metadata only, never the full tool input.
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      inputJson: expect.objectContaining({
        source: 'gateway', inputKeys: ['text'],
        argsHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    }));
    expect(tx.runStep.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        input: expect.objectContaining({ input: { text: 'hi' }, hookUpdatedInput: true }),
      }),
    }));
  });

  it('uses a fenced cancellation when a permission hook interrupts', async () => {
    const runs = { cancelInTransaction: jest.fn().mockResolvedValue(undefined) };
    const hooks = { run: jest.fn(async event => event === 'PermissionRequest'
      ? { blocked: true, permission: 'deny', interrupt: true, reason: 'stop' }
      : { blocked: false }) };
    const { executor, tx, toolExecute } = createExecutor({
      hooks, runs, run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: { nonInteractive: true } },
    });

    await expect(executor.execute(toolJob({ name: 'approval.tool' }))).resolves.toMatchObject({ status: 'succeeded' });
    expect(runs.cancelInTransaction).toHaveBeenCalledTimes(1);
    expect(runs.cancelInTransaction).toHaveBeenCalledWith(tx, 'run_1', 'user_1', []);
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).not.toHaveBeenCalled();
  });

  it('reuses an exact approved session grant without creating another approval', async () => {
    const { executor, toolExecute, tx, prisma } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: { sessionId: 'session_1' } },
      sessionGrant: { id: 'grant_1', userId: 'user_1', sessionId: 'session_1', toolName: 'approval.tool' },
    });
    expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'succeeded' });
    expect(toolExecute).toHaveBeenCalledTimes(1);
    expect(tx.runApproval.create).not.toHaveBeenCalled();
    const { createHash } = require('crypto');
    const { canonicalPermissionInput } = require('@ocean/core');
    const expectedHash = createHash('sha256').update(canonicalPermissionInput({ text: 'hi' })).digest('hex');
    expect(prisma.runApproval.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: 'user_1', sessionId: 'session_1', toolName: 'approval.tool',
        argsHash: expectedHash, scope: 'session', status: 'approved',
      }),
    }));
  });

  it('settles a feedback rejection as a tool error for the model (A8)', async () => {
    const { executor, toolExecute, tx, prisma } = createExecutor({
      approval: { status: 'rejected' },
      approvalCheckpoint: { approval: 'rejected', continueOnDeny: true, feedback: 'use email instead' },
    });
    prisma.runStep.findFirst.mockResolvedValue({ id: 'model_step' });
    tx.runStep.findFirst.mockImplementation(async ({ where }: any) =>
      where.kind === 'model_call' ? { id: 'model_step' } : null);
    await expect(executor.execute(toolJob({ name: 'approval.tool' })))
      .resolves.toMatchObject({ status: 'succeeded' });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runStep.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        output: { error: 'Permission denied by user. User feedback: use email instead' },
      }),
    }));
  });

  it('binds once-only Gateway approvals to the frozen Skill revision without borrowing session grants', async () => {
    const { skillRevisionDigest } = require('@ocean/core');
    const metadata = (content: string) => ({
      sessionId: 'session_1',
      selectedSkillGuidance: JSON.stringify([{ skill: 'review', content }]),
      selectedSkillApprovalTools: ['approval.tool'],
      selectedSkillBindings: [{ id: 'skill_1', source: 'registry', slug: 'review',
        revision: skillRevisionDigest(['ocean-registry-skill-v1', 'skill_1', 'review', content, null, ['approval.tool']]),
        requiresApproval: ['approval.tool'] }],
    });
    const versions: string[] = [];
    for (const content of ['original', 'original', 'revised']) {
      const { executor, toolExecute, tx, prisma } = createExecutor({
        run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: metadata(content) },
        sessionGrant: { id: 'old-grant' },
      });
      jest.spyOn((executor as any).permissions, 'evaluateToolDecision').mockReturnValue({
        action: 'ask', reason: 'fixture', policyVersion: 'host-v1', source: 'default',
      } as any);
      expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'succeeded' });
      expect(toolExecute).not.toHaveBeenCalled();
      expect(prisma.runApproval.findFirst).not.toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ scope: 'session' }),
      }));
      expect(tx.runApproval.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ scope: 'once', sessionId: null, policyVersion: expect.stringMatching(/^skill-v1:[a-f0-9]{64}$/) }),
      }));
      versions.push((tx.runApproval.create.mock.calls[0] as any)[0].data.policyVersion);
    }
    expect(versions[0]).toBe(versions[1]);
    expect(versions[0]).not.toBe(versions[2]);
    // A matching one-time approval resumes the exact call, but policy drift
    // between approval and execution must not cause a tool side effect.
    for (const drift of [false, true]) {
      const { executor, toolExecute } = createExecutor({
        run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: metadata('original') },
        approval: { status: 'approved', policyVersion: versions[0] },
      });
      const decision = { action: 'ask', reason: 'fixture', policyVersion: 'host-v1', source: 'default' };
      jest.spyOn((executor as any).permissions, 'evaluateToolDecision').mockReturnValueOnce(decision as any)
        .mockReturnValue({ ...decision, policyVersion: drift ? 'host-v2' : 'host-v1' } as any);
      expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: drift ? 'failed' : 'succeeded' });
      expect(toolExecute).toHaveBeenCalledTimes(drift ? 0 : 1);
    }
  });

  it('automatically reuses an authorized Skill command rule on different inputs and refuses policy drift', async () => {
    const { skillRevisionDigest } = require('@ocean/core');
    const metadata = {
      selectedSkillCommandPolicyVersion: 'host-v1',
      selectedSkillGuidance: JSON.stringify([{ skill: 'review', content: 'guidance' }]),
      selectedSkillApprovalTools: [],
      selectedSkillBindings: [{ id: 'skill_1', source: 'registry', slug: 'review',
        revision: skillRevisionDigest(['ocean-registry-skill-v1', 'skill_1', 'review', 'guidance', ['command.tool'], null]),
        allowedTools: ['command.tool'] }],
    };
    for (const scenario of ['first', 'different-args', 'explicit-ask', 'mandatory', 'revoked', 'managed', 'undeclared']) {
      const { executor, toolExecute, registry, tx, audit } = createExecutor({
        run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata },
      });
      const name = scenario === 'undeclared' ? 'other.tool' : 'command.tool';
      registry.register({ name, description: 'test command tool', requiresApproval: scenario === 'mandatory', execute: toolExecute });
      jest.spyOn((executor as any).permissions, 'evaluateToolDecision').mockImplementation((_userId: unknown, tool: unknown) => ({
        action: tool === 'activate_skill' ? (scenario === 'revoked' ? 'deny' : 'allow') : 'ask',
        reason: 'fixture', policyVersion: 'host-v1',
        source: tool === 'activate_skill' || scenario === 'explicit-ask' ? 'rule' : 'default',
        managedRulesOnly: scenario === 'managed',
      } as any));
      const approved = scenario === 'first' || scenario === 'different-args';
      const blocked = scenario === 'revoked' || scenario === 'managed';
      expect(await executor.execute(toolJob({ name, input: { text: scenario } }))).toMatchObject({ status: blocked ? 'failed' : 'succeeded' });
      expect(toolExecute).toHaveBeenCalledTimes(approved ? 1 : 0);
      expect(tx.runApproval.create).toHaveBeenCalledTimes(approved || blocked ? 0 : 1);
      if (approved) expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
        authorization: expect.stringMatching(/^command:skill-v1:/),
      }));
    }
  });

  it('matches a parameterized command rule against validated input before automatic authorization', async () => {
    const { skillRevisionDigest } = require('@ocean/core');
    const rules = ['Bash(git diff:*)'];
    const metadata = {
      selectedSkillCommandPolicyVersion: 'host-v1',
      selectedSkillGuidance: JSON.stringify([{ skill: 'review', content: 'guidance' }]),
      selectedSkillApprovalTools: [],
      selectedSkillBindings: [{ id: 'skill_1', source: 'registry', slug: 'review',
        revision: skillRevisionDigest(['ocean-registry-skill-v1', 'skill_1', 'review', 'guidance', rules, null]),
        allowedTools: rules }],
    };
    for (const command of ['git diff --stat', 'git status', 'git diff; echo unexpected']) {
      const { executor, registry, toolExecute, tx } = createExecutor({
        run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata },
      });
      registry.register({ name: 'bash', description: 'test shell', execute: toolExecute });
      jest.spyOn((executor as any).permissions, 'evaluateToolDecision').mockImplementation((_userId: unknown, tool: unknown) => ({
        action: tool === 'activate_skill' ? 'allow' : 'ask', source: tool === 'activate_skill' ? 'rule' : 'default',
        reason: 'fixture', policyVersion: 'host-v1',
      } as any));
      expect(await executor.execute(toolJob({ name: 'bash', input: { command } }))).toMatchObject({ status: 'succeeded' });
      expect(toolExecute).toHaveBeenCalledTimes(command === 'git diff --stat' ? 1 : 0);
      expect(tx.runApproval.create).toHaveBeenCalledTimes(command === 'git diff --stat' ? 0 : 1);
    }
  });

  it('does not reuse a session grant for an unversioned historical Skill selection', async () => {
    const { executor, toolExecute, tx, prisma } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: {
        sessionId: 'session_1', selectedSkillApprovalTools: ['approval.tool'],
      } },
      sessionGrant: { id: 'old-grant' },
    });
    expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'succeeded' });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(prisma.runApproval.findFirst).not.toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ scope: 'session' }),
    }));
    expect(tx.runApproval.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ sessionId: null, policyVersion: expect.stringMatching(/^skill-v1:/) }),
    }));
  });

  it('executes an approved call even when its rule write changed the policy version', async () => {
    // Regression: session/persistent approval writes a rule (bumping the
    // policy version) and re-queues the call; re-evaluation may still ask.
    // The approval authorizes this invocation; the rule governs future ones.
    const { executor, toolExecute, tx } = createExecutor({
      approval: { status: 'approved', policyVersion: 'old-policy' },
    });
    jest.spyOn((executor as any).permissions, 'evaluateToolDecision').mockReturnValue({
      action: 'ask', reason: 'rule', policyVersion: 'new-policy', source: 'rule',
    } as any);
    expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'succeeded' });
    expect(toolExecute).toHaveBeenCalled();
    expect(tx.runApproval.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'superseded' }),
    }));
  });

  it('still supersedes a pending approval when the policy version changed', async () => {
    const { executor, toolExecute, tx } = createExecutor({
      approval: { status: 'pending', policyVersion: 'old-policy' },
    });
    jest.spyOn((executor as any).permissions, 'evaluateToolDecision').mockReturnValue({
      action: 'ask', reason: 'rule', policyVersion: 'new-policy', source: 'rule',
    } as any);
    expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'succeeded' });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'superseded' }),
    }));
  });

  it.each([
    { expiresAt: new Date(0) },
    { expiresAt: new Date(NaN) },
    { userId: 'other' },
    { runId: 'other' },
    { toolCallId: 'other' },
  ])('rejects expired or corrupt approval %j', async (override) => {
    const { executor, toolExecute } = createExecutor({ approval: { status: 'approved', ...override } });
    expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'failed' });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('records the policy source and version for auto-approved tools', async () => {
    const { executor, audit } = createExecutor();
    await executor.execute(toolJob());
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      authorization: expect.stringMatching(/^policy:read-only:sha256-[a-f0-9]{64}:mode:auto$/),
    }));
  });

  it('blocks execution when PreToolUse rejects the call, before any approval', async () => {
    const hooks = { run: jest.fn().mockResolvedValue({ blocked: true, reason: 'policy denied' }) };
    const { executor, toolExecute, tx } = createExecutor({ hooks });
    expect(await executor.execute(toolJob())).toMatchObject({
      status: 'failed',
      retryable: false,
      error: expect.stringContaining('Hook blocked tool echo'),
    });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).not.toHaveBeenCalled();
    expect(hooks.run).toHaveBeenCalledWith('PreToolUse', expect.objectContaining({
      tool_name: 'echo',
      tool_use_id: 'tc_1',
      run_id: 'run_1',
      user_id: 'user_1',
    }), { spaceId: undefined, signal: expect.any(AbortSignal) });
  });

  it('runs PostToolUse after execution and fails closed when it blocks', async () => {
    const hooks = { run: jest.fn(async (event: string) => event === 'PostToolUse' ? { blocked: true, reason: 'rejected result' } : { blocked: false, reason: '' }) };
    const { executor, toolExecute } = createExecutor({ hooks });
    expect(await executor.execute(toolJob())).toMatchObject({
      status: 'failed',
      retryable: false,
      error: expect.stringContaining('Hook blocked tool result echo'),
    });
    expect(toolExecute).toHaveBeenCalledTimes(1);
    expect(hooks.run).toHaveBeenCalledWith('PostToolUse', expect.objectContaining({ tool_name: 'echo' }), { spaceId: undefined });
  });

  it('reports ToolUseFailure hooks without swallowing the original error', async () => {
    const hooks = { run: jest.fn().mockResolvedValue({ blocked: false, reason: '' }) };
    const { executor } = createExecutor({ hooks, toolError: new Error('boom') });
    expect(await executor.execute(toolJob())).toMatchObject({ status: 'failed', error: expect.stringContaining('boom') });
    expect(hooks.run).toHaveBeenCalledWith('ToolUseFailure', expect.objectContaining({ tool_name: 'echo', error: 'boom' }), { spaceId: undefined });
  });

  it('rejects invalid schema input before approval or execution', async () => {
    const { executor, registry, toolExecute, tx } = createExecutor();
    registry.register({ name: 'echo', description: 'validated', inputSchema: z.object({ text: z.string() }), execute: toolExecute });
    expect(await executor.execute(toolJob({ input: { text: 42 } }))).toMatchObject({ status: 'failed', retryable: false });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).not.toHaveBeenCalled();
  });

  it('does not replay a non-idempotent started operation after restart', async () => {
    const { executor, toolExecute } = createExecutor({
      approval: { status: 'approved' },
      startedStep: { id: 'uncertain', seq: 1, status: 'started' },
    });
    expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'failed', retryable: false });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('reuses a succeeded step found by the unique idempotency column', async () => {
    const step = {
      id: 'step-key', seq: 1, status: 'succeeded',
      input: { id: 'tc_1', name: 'echo', input: { text: 'hi' }, idempotencyKey: 'key-column' },
    };
    const { executor, toolExecute } = createExecutor({ idempotentStep: step });
    expect(await executor.execute(toolJob({ idempotencyKey: 'key-column' }))).toMatchObject({ status: 'succeeded', cached: true });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('refuses a write when a concurrent insert wins the unique idempotency key', async () => {
    const { executor, tx, toolExecute } = createExecutor();
    tx.runStep.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'winner', seq: 2, status: 'started' })
      .mockResolvedValue({ id: 'winner', seq: 2, status: 'started' });
    tx.runStep.create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    const result = await executor.execute(toolJob({ idempotencyKey: 'race-key' }));
    expect(result).toMatchObject({ status: 'failed', error: expect.stringContaining('Concurrent tool call') });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('rejects the same idempotency key with different input', async () => {
    const { executor, toolExecute } = createExecutor({ succeededSteps: [
      { status: 'succeeded', input: { idempotencyKey: 'conflict', name: 'echo', input: { text: 'other' } } } as any,
    ] });
    expect(await executor.execute(toolJob({ idempotencyKey: 'conflict' }))).toMatchObject({ status: 'failed', retryable: false });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('denies execution even with an approved record when policy denies', async () => {
    const { executor, toolExecute } = createExecutor({ approval: { status: 'approved', toolName: 'echo' } });
    jest.spyOn((executor as any).permissions, 'evaluateToolDecision').mockReturnValue({ action: 'deny', reason: 'test deny', ruleId: 'rule:deny:*', policyVersion: 'test', source: 'deny-rule' });
    expect(await executor.execute(toolJob())).toMatchObject({ status: 'failed' });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('asks for unknown registered tools without an approval flag', async () => {
    const { executor, registry, toolExecute, tx } = createExecutor();
    registry.register({ name: 'unknown.tool', description: 'unknown', execute: toolExecute });
    await executor.execute(toolJob({ name: 'unknown.tool' }));
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).toHaveBeenCalled();
  });

  it('does not create an approval when cancellation wins the state transition', async () => {
    const { executor, tx, toolExecute } = createExecutor();
    tx.agentRun.updateMany.mockResolvedValue({ count: 0 });
    expect(await executor.execute(toolJob({ name: 'approval.tool' }))).toMatchObject({ status: 'succeeded' });
    expect(tx.runApproval.create).not.toHaveBeenCalled();
    expect(toolExecute).not.toHaveBeenCalled();
  });
  it('does not dispatch a tool on a cancelled Run', async () => {
    const { executor, toolExecute, tx } = createExecutor({ run: { id: 'run_1', userId: 'user_1', status: 'cancelled' } });
    expect(await executor.execute(toolJob())).toMatchObject({ status: 'succeeded' });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.agentRun.update).not.toHaveBeenCalled();
  });

  it('does not overwrite a cancellation when an in-flight tool returns', async () => {
    const { executor, toolExecute, tx } = createExecutor();
    toolExecute.mockImplementation(async () => {
      tx.agentRun.findUnique.mockResolvedValue({ id: 'run_1', userId: 'user_1', status: 'cancelled' });
      tx.agentRun.updateMany.mockResolvedValue({ count: 0 });
      return { ok: true, echo: {} };
    });
    await executor.execute(toolJob());
    expect(tx.agentRun.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'succeeded' } }));
    expect(tx.agentRun.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'queued' } }));
  });

  it('requests approval before dispatching a notebook write and preserves tool-call identity after approval', async () => {
    const broker = { request: jest.fn().mockResolvedValue({ path: 'n.ipynb', mode: 'replace' }) };
    const pending = createExecutor();
    for (const tool of createDeviceTools(broker as never)) pending.registry.register(tool);
    const job = toolJob({ name: 'NotebookEdit', idempotencyKey: 'notebook-1', input: { path: 'n.ipynb', cell_id: 'c1', new_source: 'x' } });
    await pending.executor.execute(job);
    expect(pending.tx.runApproval.create).toHaveBeenCalled();
    expect(broker.request).not.toHaveBeenCalled();
    const approved = createExecutor({ approval: { status: 'approved', toolName: 'NotebookEdit', args: { path: 'n.ipynb', cell_id: 'c1', new_source: 'x' } } });
    for (const tool of createDeviceTools(broker as never)) approved.registry.register(tool);
    await approved.executor.execute(job);
    expect(broker.request).toHaveBeenCalledWith('NotebookEdit', { path: 'n.ipynb', mode: 'replace', cell_id: 'c1', new_source: 'x' }, expect.objectContaining({ runId: 'run_1', userId: 'user_1', toolCallId: 'tc_1', memoryDomain: 'work', memoryEnabled: true }));
  });

  it.each([
    ['local_file_write', 'file_write', { path: 'a.txt', content: 'new' }],
    ['local_file_edit', 'file_edit', { path: 'a.txt', old_string: 'old', new_string: 'new' }],
    ['local_file_patch', 'file_patch', { path: 'a.txt', edits: [{ old_string: 'old', new_string: 'new' }] }],
  ])('requires matching approval before dispatching %s', async (name, method, input) => {
    const broker = { request: jest.fn().mockResolvedValue({ ok: true }) };
    const job = toolJob({ name, input });
    const pending = createExecutor();
    for (const tool of createDeviceTools(broker as never)) pending.registry.register(tool);
    await pending.executor.execute(job);
    expect(pending.tx.runApproval.create).toHaveBeenCalled();
    expect(broker.request).not.toHaveBeenCalled();
    const approved = createExecutor({ approval: { status: 'approved', toolName: name, args: input } });
    for (const tool of createDeviceTools(broker as never)) approved.registry.register(tool);
    await approved.executor.execute(job);
    expect(broker.request).toHaveBeenCalledWith(method, input, expect.objectContaining({ runId: 'run_1', userId: 'user_1', toolCallId: 'tc_1', memoryDomain: 'work', memoryEnabled: true }));
  });

  it('does not reuse an approval for different tool arguments', async () => {
    const { executor, toolExecute } = createExecutor({ approval: { status: 'approved', args: { text: 'different' } } });
    const result = await executor.execute(toolJob({ name: 'approval.tool' }));
    expect(result).toMatchObject({ status: 'failed', retryable: false, error: expect.stringContaining('does not match') });
    expect(toolExecute).not.toHaveBeenCalled();
  });
  it('executes a tool call: tool_call step + step/tool events + run succeeded', async () => {
    const { executor, tx } = createExecutor();

    const result = await executor.execute(toolJob({ idempotencyKey: 'k1' }));

    expect(result).toEqual({
      jobId: 'outbox_t1',
      runId: 'run_1',
      status: 'succeeded',
    });
    // 步骤：创建 started → 更新 succeeded
    expect(tx.runStep.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: 'tool_call', status: 'started' }),
      }),
    );
    expect(tx.runStep.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'succeeded' }),
      }),
    );
    // 事件序列：running → step_started → step_completed → tool.completed → succeeded
    const eventTypes = tx.runEvent.create.mock.calls.map(
      (call) =>
        (call[0] as { data: { payload: { type: string } } }).data.payload.type,
    );
    expect(eventTypes).toEqual([
      'run.status_changed', // running
      'run.step_started',
      'run.step_completed',
      'tool.completed',
      'run.status_changed', // succeeded
    ]);
    const stepStarted = tx.runEvent.create.mock.calls[1][0].data.payload;
    expect(stepStarted.step).toEqual(
      expect.objectContaining({ kind: 'tool_call', status: 'started' }),
    );
  });

  it('persists bounded shared Core output instead of unbounded remote tool data', async () => {
    const { executor, tx, toolExecute } = createExecutor();
    toolExecute.mockImplementationOnce(async () => ({ ok: true, echo: { body: 'x'.repeat(1024 * 1024 + 128) } }));
    const result = await executor.execute(toolJob());
    expect(result.status).toBe('succeeded');
    expect(toolExecute).toHaveBeenCalledTimes(1);
    expect(tx.runStep.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        output: { truncated: true, error: 'Tool output exceeded 1 MiB limit' },
      }),
    }));
    const completed = tx.runEvent.create.mock.calls.find(
      call => call[0].data.payload.type === 'tool.completed',
    );
    expect(completed?.[0].data.payload.result).toEqual({
      truncated: true, error: 'Tool output exceeded 1 MiB limit',
    });
  });

  it('does not replay a write after side effect success and result persistence failure', async () => {
    const first = createExecutor({ approval: { status: 'approved' } });
    first.tx.runStep.update.mockRejectedValueOnce(new Error('database unavailable after side effect'));
    const result = await first.executor.execute(toolJob({ name: 'approval.tool', idempotencyKey: 'side-effect-1' }));
    expect(first.toolExecute).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'failed', retryable: false });
    expect(result.error).toContain('result unknown; automatic replay prohibited');

    // Reconstruct a Worker executor with only the durable started step surviving the crash.
    const restarted = createExecutor({ startedStep: { id: 'started-write', seq: 1, status: 'started' }, approval: { status: 'approved' } });
    const replay = await restarted.executor.execute(toolJob({ name: 'approval.tool', idempotencyKey: 'side-effect-1' }));
    expect(replay).toMatchObject({ status: 'failed', retryable: false });
    expect(restarted.toolExecute).not.toHaveBeenCalled();
  });

  it('persists unknown after a side effect whose result cannot be saved', async () => {
    const { executor, tx } = createExecutor({ approval: { status: 'approved' } });
    tx.runStep.update.mockImplementationOnce(async () => {
      tx.runStep.findFirst.mockResolvedValue({ id: 'durable-started', seq: 1, status: 'started' } as any);
      throw new Error('database unavailable');
    });
    await executor.execute(toolJob({ name: 'approval.tool' }));
    expect(tx.runStep.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'unknown' }) }));
  });

  it('rejects key reuse with changed parameters even for unfinished records', async () => {
    const { executor, toolExecute } = createExecutor({ succeededSteps: [
      { status: 'started', input: { idempotencyKey: 'conflict', name: 'echo', input: { text: 'other' } } } as any,
    ] });
    expect(await executor.execute(toolJob({ idempotencyKey: 'conflict' }))).toMatchObject({ status: 'failed', retryable: false });
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('deduplicates by idempotencyKey: cached success, tool not executed again', async () => {
    const { executor, toolExecute } = createExecutor({
      succeededSteps: [
        { status: 'succeeded', input: { idempotencyKey: 'k1', name: 'echo', input: { text: 'hi' } } } as any,
      ],
    });

    const result = await executor.execute(toolJob({ idempotencyKey: 'k1' }));

    expect(result).toEqual(
      expect.objectContaining({ status: 'succeeded', cached: true }),
    );
    // 外部副作用不再发生（K4：相同幂等键不重复外部写）
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('reuses a started step on crash resume without duplicate step_started', async () => {
    const { executor, tx } = createExecutor({
      startedStep: { id: 'step_1', seq: 1, status: 'started' },
    });

    const result = await executor.execute(toolJob({ idempotencyKey: 'k1' }));

    expect(result.status).toBe('succeeded');
    expect(tx.runStep.create).not.toHaveBeenCalled();
    const eventTypes = tx.runEvent.create.mock.calls.map(
      (call) =>
        (call[0] as { data: { payload: { type: string } } }).data.payload.type,
    );
    expect(eventTypes).not.toContain('run.step_started');
    // 复用 step_1 并置 succeeded
    expect(tx.runStep.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'step_1' },
        data: expect.objectContaining({ status: 'succeeded' }),
      }),
    );
  });

  it('fails terminally for an unknown tool (no retry)', async () => {
    const { executor, tx } = createExecutor();

    const result = await executor.execute(toolJob({ name: 'missing.tool' }));

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        retryable: false,
        error: 'Unknown tool: missing.tool',
      }),
    );
    // run → failed + run.failed 事件
    expect(tx.agentRun.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
    const eventTypes = tx.runEvent.create.mock.calls.map(
      (call) =>
        (call[0] as { data: { payload: { type: string } } }).data.payload.type,
    );
    expect(eventTypes).toContain('run.failed');
    expect(eventTypes).not.toContain('run.status_changed');
  });

  it('treats a TerminalToolError as terminal business failure (no retry)', async () => {
    const { executor, tx } = createExecutor({
      toolError: new TerminalToolError('permission denied'),
    });

    const result = await executor.execute(toolJob());

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        retryable: false,
        error: 'permission denied',
      }),
    );
    expect(tx.agentRun.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
  });

  it('treats an unexpected tool error as retryable (run back to queued)', async () => {
    const { executor, tx } = createExecutor({
      startedStep: { id: 'step_1', seq: 1, status: 'started' },
      toolError: new Error('upstream timeout'),
    });

    const result = await executor.execute(toolJob());

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        retryable: true,
        error: 'upstream timeout',
      }),
    );
    // run → queued，消息退避重试
    expect(tx.agentRun.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'queued' }),
      }),
    );
    // started 步骤被置 failed
    const stepFailed = tx.runStep.update.mock.calls.find(
      (call) => call[0].data?.status === 'failed',
    );
    expect(stepFailed).toBeDefined();
  });

  it('creates an approval step + runApproval and parks the run in waiting_for_approval (Phase 4.5)', async () => {
    const { executor, tx, toolExecute } = createExecutor();

    const result = await executor.execute(
      toolJob({ name: 'approval.tool', idempotencyKey: 'k_app' }),
    );

    // 消息确认（processed），工具不执行
    expect(result).toEqual(expect.objectContaining({ status: 'succeeded' }));
    expect(toolExecute).not.toHaveBeenCalled();
    // 创建了 approval 步骤（kind=approval）+ RunApproval(pending)
    expect(tx.runStep.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: 'approval', status: 'started' }),
      }),
    );
    expect(tx.runApproval.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          toolCallId: 'tc_1',
          toolName: 'approval.tool',
        }),
      }),
    );
    // Run → waiting_for_approval + approval.requested 事件
    expect(tx.agentRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'waiting_for_approval' }),
      }),
    );
    const eventTypes = tx.runEvent.create.mock.calls.map(
      (call) =>
        (call[0] as { data: { payload: { type: string } } }).data.payload.type,
    );
    expect(eventTypes).toContain('approval.requested');
    expect(eventTypes).toContain('run.status_changed');
  });

  it('resumes from an approved approval: executes the tool without re-creating the approval (Phase 4.5)', async () => {
    const { executor, tx, toolExecute } = createExecutor({
      approval: { status: 'approved' },
    });

    const result = await executor.execute(
      toolJob({ name: 'approval.tool', idempotencyKey: 'k_app' }),
    );

    expect(result).toEqual(expect.objectContaining({ status: 'succeeded' }));
    // 审批已通过 → 执行工具（续跑），不再创建审批
    expect(toolExecute).toHaveBeenCalledTimes(1);
    expect(tx.runApproval.create).not.toHaveBeenCalled();
    expect(tx.runStep.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: 'tool_call', status: 'started' }),
      }),
    );
    expect(tx.agentRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'succeeded' }),
      }),
    );
  });

  it('does not duplicate the approval on crash redelivery while still pending (Phase 4.5)', async () => {
    const { executor, tx, toolExecute } = createExecutor({
      approval: { status: 'pending' },
    });

    const result = await executor.execute(
      toolJob({ name: 'approval.tool', idempotencyKey: 'k_app' }),
    );

    expect(result).toEqual(expect.objectContaining({ status: 'succeeded' }));
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).not.toHaveBeenCalled();
    expect(tx.runStep.create).not.toHaveBeenCalled();
  });

  it('does not execute a rejected approval (run already cancelled by decision endpoint) (Phase 4.5)', async () => {
    const { executor, toolExecute } = createExecutor({
      approval: { status: 'rejected' },
    });

    const result = await executor.execute(
      toolJob({ name: 'approval.tool', idempotencyKey: 'k_app' }),
    );

    expect(result).toEqual(expect.objectContaining({ status: 'succeeded' }));
    expect(toolExecute).not.toHaveBeenCalled();
  });

  it('rejects web.get for an unlisted host as terminal egress denial (Phase 4.7)', async () => {
    // 空 allowlist（默认拒绝）——web.get 对任意域都拒
    const registry = new ToolRegistry(new EgressPolicy([]));
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'run_1' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      agentRun: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'run_1',
          userId: 'user_1',
          status: 'queued',
        }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      runEvent: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
      },
      runStep: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      runApproval: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (cb: any) => cb(tx)),
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'run_1' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      agentRun: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'run_1',
          userId: 'user_1',
          status: 'queued',
        }),
      },
      runStep: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      runApproval: { findFirst: jest.fn().mockResolvedValue(null) },
      userPermissionSettings: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const executor = new ToolExecutor(
      prisma as never,
      registry,
      {
        enqueueRunRequested: jest.fn().mockResolvedValue(undefined),
      } as never,
      { inc: jest.fn() } as never,
      { record: jest.fn().mockResolvedValue({ id: 'a' }) } as never,
    );

    const result = await executor.execute(
      toolJob({
        name: 'web.get',
        input: { url: 'https://evil.example.net/leak' },
        idempotencyKey: 'k_web',
      }),
    );

    // 终态失败、不可重试、错误消息含 host 与原因（可审计）
    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        retryable: false,
        error: expect.stringContaining('egress_denied: evil.example.net'),
      }),
    );
    expect(tx.agentRun.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
    const eventTypes = tx.runEvent.create.mock.calls.map(
      (call) =>
        (call[0] as { data: { payload: { type: string } } }).data.payload.type,
    );
    expect(eventTypes).toContain('run.failed');
  });
});

it.each(['manual','auto'].flatMap(mode => ['planOnly', 'reviewBeforeExecution'].map(flag => [mode, flag])))('blocks out-of-scope tool execution for a recovered %s %s Run', async (interactionMode, flag) => {
  const { executor, toolExecute } = createExecutor({ run: {
    id: 'run_1', userId: 'user_1', status: 'running', metadata: { interactionMode, [flag]: true },
  } });
  const result = await executor.execute(toolJob({ name: 'echo' }));
  expect(toolExecute).not.toHaveBeenCalled();
  expect(result).toMatchObject({ status: 'failed', retryable: false });
});

it('manual session mode parks for approval even when the user layer is auto (A3 leak regression)', async () => {
  const { executor, toolExecute, tx } = createExecutor({
    run: { id: 'run_1', userId: 'user_1', status: 'queued',
      metadata: { sessionId: 's1', interactionMode: 'manual', interactionModeSource: 'session' } },
    permissionSettings: { mode: 'auto' },
  });
  const result = await executor.execute(toolJob({ name: 'approval.tool' }));
  expect(result).toMatchObject({ status: 'succeeded' });
  expect(toolExecute).not.toHaveBeenCalled();
  expect(tx.runApproval.create).toHaveBeenCalledTimes(1);
});

it('bypass session mode executes even when the user layer is manual (A3)', async () => {
  const { executor, toolExecute, audit } = createExecutor({
    run: { id: 'run_1', userId: 'user_1', status: 'queued',
      metadata: { sessionId: 's1', interactionMode: 'bypass', interactionModeSource: 'session' } },
    permissionSettings: { mode: 'manual' },
  });
  const result = await executor.execute(toolJob({ name: 'echo' }));
  expect(result).toMatchObject({ status: 'succeeded' });
  expect(toolExecute).toHaveBeenCalledTimes(1);
  expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
    action: 'tool.execute',
    authorization: expect.stringContaining(':mode:bypass'),
  }));
});

it('forged interactionMode without a trusted source is ignored (A3)', async () => {
  const { executor, toolExecute, tx } = createExecutor({
    run: { id: 'run_1', userId: 'user_1', status: 'queued',
      metadata: { interactionMode: 'bypass' } },
    permissionSettings: { mode: 'manual' },
  });
  await executor.execute(toolJob({ name: 'approval.tool' }));
  expect(toolExecute).not.toHaveBeenCalled();
  expect(tx.runApproval.create).toHaveBeenCalledTimes(1);
});

describe('life-scene forced confirmation (docs/specs/olo-device.md)', () => {
  const lifeMetadata = {
    productProfile: 'olo',
    lifePermissionProfile: 'conservative',
    nonInteractive: true,
    sessionId: 'session_1',
    toolNames: ['notify.send', 'unknown.tool', 'pay_invoice'],
  };

  it('parks a message action for approval in a non-interactive life turn, even under bypass + allow rule + session grant', async () => {
    const hooks = { run: jest.fn().mockResolvedValue({ blocked: false, permission: 'allow', reason: '' }) };
    const { executor, toolExecute, tx } = createExecutor({
      hooks,
      run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: lifeMetadata },
      permissionSettings: { mode: 'bypass', allow: ['notify.send'] },
      sessionGrant: { id: 'grant_1', userId: 'user_1', sessionId: 'session_1', toolName: 'notify.send' },
    });
    const result = await executor.execute(toolJob({
      name: 'notify.send', input: { to: 'team', message: 'hi' },
    }));
    expect(result).toMatchObject({ status: 'succeeded' });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        toolName: 'notify.send',
        policyRuleId: 'life:forced-confirmation:message',
        scope: 'once',
      }),
    }));
    expect(tx.agentRun.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'waiting_for_approval' }),
    }));
    // The PermissionRequest hook must not substitute for the human confirm.
    expect(hooks.run.mock.calls.map(call => call[0])).not.toContain('PermissionRequest');
  });

  it('parks a payment-named external tool with the payment rule id', async () => {
    const { executor, registry, toolExecute, tx } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: lifeMetadata },
      permissionSettings: { mode: 'bypass', allow: ['*'] },
    });
    registry.register({ name: 'pay_invoice', description: 'pay', execute: toolExecute });
    await executor.execute(toolJob({ name: 'pay_invoice', input: { amount: 1 } }));
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ policyRuleId: 'life:forced-confirmation:payment' }),
    }));
  });

  it('hard deny still denies a forced-confirmation tool without approval', async () => {
    const { executor, toolExecute, tx, prisma } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'queued', metadata: lifeMetadata },
      permissionSettings: { mode: 'auto', deny: ['notify.send'] },
    });
    prisma.runStep.findFirst.mockResolvedValue({ id: 'model_step' });
    tx.runStep.findFirst.mockImplementation(async ({ where }: any) =>
      where.kind === 'model_call' ? { id: 'model_step' } : null);
    const result = await executor.execute(toolJob({
      name: 'notify.send', input: { to: 'team', message: 'hi' },
    }));
    expect(result).toMatchObject({ status: 'succeeded' });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).not.toHaveBeenCalled();
    expect(tx.runStep.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        output: { error: expect.stringContaining('Permission Denied: notify.send') },
      }),
    }));
  });

  it('bypass does not silently allow ordinary tools in a life turn', async () => {
    const { executor, registry, toolExecute, tx } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'queued',
        metadata: { ...lifeMetadata, nonInteractive: false } },
      permissionSettings: { mode: 'bypass' },
    });
    registry.register({ name: 'unknown.tool', description: 'unknown', execute: toolExecute });
    await executor.execute(toolJob({ name: 'unknown.tool' }));
    // Capped at auto: no classifier configured, so the call asks and
    // parks instead of executing under bypass.
    expect(toolExecute).not.toHaveBeenCalled();
    expect(tx.runApproval.create).toHaveBeenCalledTimes(1);
  });

  it('the same message tool outside a life turn keeps the ordinary chain', async () => {
    const { executor, tx } = createExecutor({
      run: { id: 'run_1', userId: 'user_1', status: 'queued',
        metadata: { toolNames: ['notify.send'] } },
      permissionSettings: { mode: 'bypass' },
    });
    await executor.execute(toolJob({
      name: 'notify.send', input: { to: 'team', message: 'hi' },
    }));
    // requiresApproval still parks it, but without the life rule id.
    const created = tx.runApproval.create.mock.calls[0]?.[0]?.data;
    expect(created?.policyRuleId ?? null).not.toBe('life:forced-confirmation:message');
  });
});
