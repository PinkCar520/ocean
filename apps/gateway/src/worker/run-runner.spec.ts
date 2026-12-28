import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countTextTokens, createHostedPlan, applyHostedPlanFileTool } from '@ocean/core';
import { PermissionService } from '../skill/permission.service';
import { z } from 'zod';
import { RetryableError, RunRunner } from './run-runner';
import type { LeasedRunJob } from '@ocean/contracts';
import {
  MODEL_GATEWAY,
  ModelRequestRejectedError,
  type ModelGateway,
  type ModelToolCall,
} from '../ai/model-gateway';

const job: LeasedRunJob = {
  id: 'outbox_1',
  topic: 'run.requested',
  payload: { version: 1, runId: 'run_1', userId: 'user_1' },
  attempts: 1,
  lockedAt: '2026-09-15T02:00:00.000Z',
};

function createTxMock(
  run: { id: string; userId: string; status: string; input?: string; spaceId?: string } | null,
  startedStep: { id: string; seq: number; status: string } | null = null,
) {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([{ id: "run_1" }]),
    agentRun: {
      findUnique: jest.fn().mockResolvedValue(run),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    runEvent: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    runStep: {
      findFirst: jest.fn().mockImplementation(({ where }: { where?: { kind?: string } } = {}) =>
        Promise.resolve(where?.kind === 'tool_call' ? null : startedStep)),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    message: { findFirst: jest.fn().mockResolvedValue({ id: 'parent_1' }), findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
    session: { update: jest.fn(), findFirst: jest.fn().mockResolvedValue({ id: 'session_1' }) },
    outboxEvent: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  return tx;
}

function createRunner(
  run: { id: string; userId: string; status: string; input?: string; spaceId?: string; metadata?: Record<string, unknown> } | null,
  opts: {
    startedStep?: { id: string; seq: number; status: string } | null;
    generateResult?: { text: string; reasoning?: string; toolCalls: ModelToolCall[] };
    generateError?: Error;
    historySteps?: Array<{
      kind: string;
      status: string;
      input?: unknown;
      output?: unknown;
    }>;
    hooks?: { run: jest.Mock };
    /** A5: stored life memories + global switch for injection tests. */
    memory?: { enabled: boolean; contents: string[] };
    /** Issue 2: attachment records visible to the owner-filtered load. */
    attachments?: Array<Record<string, unknown>>;
  } = {},
) {
  const {
    startedStep = null,
    generateResult,
    generateError,
    historySteps = [],
  } = opts;
  const tx = createTxMock(run, startedStep);
  const prisma = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) =>
      cb(tx),
    ),
    agentRun: { findFirst: jest.fn() },
    userPermissionSettings: { findUnique: jest.fn().mockResolvedValue(null) },
    userPreference: {
      findUnique: jest.fn().mockResolvedValue(
        opts.memory ? { memoryEnabled: opts.memory.enabled, memorySensitiveTopicsEnabled: false } : null),
    },
    lifeMemory: {
      findMany: jest.fn().mockResolvedValue(
        (opts.memory?.contents ?? []).map((content, index) => ({
          id: `m${index}`, content, type: 'note',
        }))),
    },
    runStep: { findMany: jest.fn().mockResolvedValue(historySteps), findFirst: jest.fn().mockResolvedValue(null) },
    membership: { findUnique: jest.fn().mockResolvedValue({ id: 'm1', status: 'active' }) },
    session: { findFirst: jest.fn().mockResolvedValue({ workspaceId: null }) },
    attachment: {
      findMany: jest.fn(async ({ where }: any) => (opts.attachments ?? []).filter((record: any) =>
        where.id.in.includes(record.id)
        && record.ownerUserId === where.ownerUserId
        && record.spaceId === where.spaceId)),
    },
  };
  const gateway: ModelGateway & { generate: jest.Mock } = {
    generate: jest.fn(
      async (req?: { onDelta?: (t: string) => void | Promise<void> }) => {
        if (generateError) throw generateError;
        const result = generateResult ?? {
          text: 'hello world from the model',
          toolCalls: [],
        };
        if (req?.onDelta) await req.onDelta(result.text);
        return result;
      },
    ),
  };
  const outbox = {
    enqueueToolRequested: jest.fn().mockResolvedValue(undefined),
    enqueueRunRequested: jest.fn().mockResolvedValue(undefined),
  };
  const registry = {
    list: jest.fn().mockReturnValue(opts.memory ? [{
      name: 'memory',
      description: 'memory tool',
      inputSchema: z.object({ action: z.string() }),
      execute: jest.fn(),
    }] : []),
  };
  const metrics = { inc: jest.fn() };
  const runner = new RunRunner(
    prisma as never,
    gateway,
    outbox as never,
    registry as never,
    metrics as never,
    (opts.hooks ?? { run: jest.fn().mockResolvedValue({ blocked: false, reason: '' }) }) as never,
  );
  return { runner, prisma, tx, gateway, outbox, metrics, registry };
}

async function planPolicyVersion(): Promise<string> {
  const service = new PermissionService(undefined, undefined, {
    userPermissionSettings: { findUnique: async () => null },
  } as never);
  await service.ensureUserPolicy('user_1');
  return service.getPlanPolicyVersion('user_1');
}

function eventTypes(tx: { runEvent: { create: jest.Mock } }): string[] {
  return tx.runEvent.create.mock.calls.map(
    (call) =>
      (call[0] as { data: { payload: { type: string } } }).data.payload.type,
  );
}

describe('RunRunner', () => {
  const originalSimMs = process.env.WORKER_SIM_MS;

  beforeEach(() => {
    process.env.WORKER_SIM_MS = '0';
  });

  afterEach(() => {
    process.env.WORKER_SIM_MS = originalSimMs;
    jest.restoreAllMocks();
  });

  it.each(['echo', null, { echo: true }, ['echo', 1]])('rejects persisted malformed tool scope without invoking the model (%p)', async (toolNames) => {
    const { runner, gateway } = createRunner({ id: 'run_1', userId: 'user_1', status: 'queued', input: 'fixture', metadata: { toolNames } });
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'failed', retryable: false, error: expect.stringContaining('Invalid Run tool scope') });
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('projects only tools within both the persisted Run scope and the current Gateway ceiling', async () => {
    const previous = process.env.OCEAN_GATEWAY_TOOL_NAMES;
    process.env.OCEAN_GATEWAY_TOOL_NAMES = '["echo","web.get"]';
    try {
      const { runner, gateway, registry } = createRunner({ id: 'run_1', userId: 'user_1', status: 'queued', input: 'fixture',
        metadata: { toolNames: ['echo', 'notify.send'] } });
      registry.list.mockReturnValue(['echo', 'notify.send', 'web.get'].map(name => ({
        name, description: name, inputSchema: z.object({}),
      })));
      await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
      const request = gateway.generate.mock.calls[0][0];
      expect(request.tools.map((tool: { name: string }) => tool.name)).toEqual(['echo']);
    } finally {
      if (previous === undefined) delete process.env.OCEAN_GATEWAY_TOOL_NAMES;
      else process.env.OCEAN_GATEWAY_TOOL_NAMES = previous;
    }
  });

  it('settles a terminal model delivery under the current Run transaction', async () => {
    const { runner, gateway, tx } = createRunner({ id: 'run_1', userId: 'user_1', status: 'cancelled' });
    tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'run_1' }]);
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('does not acknowledge a claim miss if the Run is still runnable', async () => {
    const { runner, gateway, tx } = createRunner({ id: 'run_1', userId: 'user_1', status: 'running' });
    tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'failed', retryable: true });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('does not dispatch another batch sibling while a prior tool step is unfinished', async () => {
    const { runner, tx, outbox } = createRunner({ id: 'run_1', userId: 'user_1', status: 'running' });
    tx.runStep.findFirst.mockImplementation(async ({ where }: any) => {
      if (where?.kind === 'model_call') return {
        seq: 1, output: { toolCalls: [
          { id: 'first', name: 'NotebookEdit', input: {} },
          { id: 'second', name: 'NotebookEdit', input: {} },
        ] },
      };
      if (where?.kind === 'tool_call' && where?.status === 'started') return null;
      if (where?.kind === 'tool_call') return { id: 'unfinished-step' };
      return null;
    });
    tx.runStep.findMany.mockResolvedValue([{ input: { id: 'first' } }]);
    expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
    expect(tx.agentRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'run_1' }, data: { status: 'queued' },
    }));
  });

  it('only compacts complete older model/tool pairs and retains the current user and newest receipt', async () => {
    const previousBudget = process.env.WORKER_CHAT_CONTEXT_TOKENS;
    process.env.WORKER_CHAT_CONTEXT_TOKENS = '8192';
    const oversizedText = 'Large result for the compaction diagnostic. '.repeat(420);
    const historySteps = Array.from({ length: 3 }, (_, index) => {
      const id = `fixture-${index}`;
      const toolCall = { id, name: 'echo', input: {} };
      return [
        { kind: 'model_call', status: 'succeeded', output: { toolCalls: [toolCall] } },
        { kind: 'tool_call', status: 'succeeded', input: toolCall, output: { text: oversizedText } },
      ];
    }).flat();
    const run = { id: 'run_1', userId: 'user_1', status: 'running',
      input: 'Analyze the completed fixture results.' };

    try {
      const { runner, gateway, tx } = createRunner(run, { historySteps });
      expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
      expect(gateway.generate).toHaveBeenCalledTimes(2);
      const { messages } = gateway.generate.mock.calls[1][0];
      expect(messages[0]).toEqual({ role: 'user', text: run.input });
      const pairs = messages.filter((m: { role: string }) => m.role === 'tool');
      expect(pairs).toContainEqual(expect.objectContaining({ toolCallId: 'fixture-2', result: { text: oversizedText } }));
      expect(pairs.length).toBeLessThan(3);
      expect(countTextTokens(JSON.stringify(messages))).toBeLessThan(8192);
      expect(tx.runStep.updateMany).toHaveBeenCalledTimes(1);

      const brokenSteps = historySteps.map(step => step.kind === 'tool_call' && step.input?.id === 'fixture-0'
        ? { ...step, input: { ...step.input, id: 'wrong-id' } } : step);
      const broken = createRunner(run, { historySteps: brokenSteps });
      expect(await broken.runner.execute(job)).toMatchObject({ status: 'failed', retryable: false });
      expect(broken.gateway.generate).not.toHaveBeenCalled();
    } finally {
      if (previousBudget === undefined) delete process.env.WORKER_CHAT_CONTEXT_TOKENS;
      else process.env.WORKER_CHAT_CONTEXT_TOKENS = previousBudget;
    }
  });

  it('waits for a pending outbox tool without invoking the model or duplicating dispatch', async () => {
    const { runner, tx, outbox, gateway } = createRunner({ id: 'run_1', userId: 'user_1', status: 'running' });
    tx.runStep.findFirst.mockImplementation(async ({ where }: any) => {
      if (where?.kind === 'model_call') return { seq: 1, output: { toolCalls: [
        { id: 'first', name: 'NotebookEdit', input: {} },
        { id: 'second', name: 'NotebookEdit', input: {} },
      ] } };
      return null;
    });
    tx.outboxEvent.findMany.mockResolvedValue([{ payload: { toolCall: { id: 'first' } } }]);
    expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('ignores stale pending deliveries from earlier model batches', async () => {
    const { runner, tx, outbox } = createRunner({ id: 'run_1', userId: 'user_1', status: 'running' });
    tx.runStep.findFirst.mockImplementation(async ({ where }: any) => {
      if (where?.kind === 'model_call') return { seq: 3, output: { toolCalls: [
        { id: 'current-first', name: 'NotebookEdit', input: {} },
        { id: 'current-second', name: 'NotebookEdit', input: {} },
      ] } };
      return null;
    });
    tx.outboxEvent.findMany.mockResolvedValue([{ payload: { toolCall: { id: 'old-batch' } } }]);
    expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
    expect(outbox.enqueueToolRequested).toHaveBeenCalled();
  });

  it('refuses to replay a missing earlier tool when a later sibling is already claimed', async () => {
    const { runner, tx, outbox, gateway } = createRunner({ id: 'run_1', userId: 'user_1', status: 'running' });
    tx.runStep.findFirst.mockImplementation(async ({ where }: any) => {
      if (where?.kind === 'model_call') return {
        seq: 1, output: { toolCalls: [
          { id: 'first', name: 'NotebookEdit', input: {} },
          { id: 'second', name: 'NotebookEdit', input: {} },
        ] },
      };
      return null;
    });
    tx.runStep.findMany.mockResolvedValue([{ input: { id: 'second' } }]);
    expect(await runner.execute(job)).toMatchObject({ status: 'failed', retryable: false,
      error: expect.stringContaining('Non-contiguous durable tool claims') });
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'duplicate', inputs: [{ id: 'first' }, { id: 'first' }], error: 'Duplicate durable tool journal claim' },
    { name: 'missing identity', inputs: [{ legacy: true }], error: 'Unidentifiable durable tool journal claim' },
  ])('fails closed for $name persisted tool claims', async ({ inputs, error }) => {
    const { runner, tx, outbox, gateway } = createRunner({ id: 'run_1', userId: 'user_1', status: 'running' });
    tx.runStep.findFirst.mockImplementation(async ({ where }: any) => {
      if (where?.kind === 'model_call') return {
        seq: 1, output: { toolCalls: [
          { id: 'first', name: 'NotebookEdit', input: {} },
          { id: 'second', name: 'NotebookEdit', input: {} },
        ] },
      };
      return null;
    });
    tx.runStep.findMany.mockResolvedValue(inputs.map(input => ({ input })));
    expect(await runner.execute(job)).toMatchObject({ status: 'failed', retryable: false,
      error: expect.stringContaining(error) });
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('refuses to execute a Run bound to a missing or foreign Session', async () => {
    const { runner, tx, gateway } = createRunner({
      id: 'run_1', userId: 'user_1', status: 'queued', input: 'hello',
      metadata: { sessionId: 'foreign-session', chatUserMessageId: 'parent_1' },
    } as never);
    tx.session.findFirst.mockResolvedValue(null);
    expect(await runner.execute(job)).toMatchObject({ status: 'failed', retryable: false,
      error: expect.stringContaining('not owned') });
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('refuses a chat parent outside its durable Session', async () => {
    const { runner, tx, gateway } = createRunner({
      id: 'run_1', userId: 'user_1', status: 'queued', input: 'hello',
      metadata: { sessionId: 'session_1', chatUserMessageId: 'wrong-parent' },
    } as never);
    tx.message.findFirst.mockResolvedValue(null);
    expect(await runner.execute(job)).toMatchObject({ status: 'failed', retryable: false,
      error: expect.stringContaining('parent message') });
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('rejects duplicate tool IDs using the shared Core decision contract', async () => {
    const calls = [
      { id: 'duplicate', name: 'NotebookEdit', input: {} },
      { id: 'duplicate', name: 'NotebookEdit', input: {} },
    ];
    const { runner, outbox } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'queued', input: 'work' },
      { generateResult: { text: '', toolCalls: calls } },
    );
    expect(await runner.execute(job)).toMatchObject({ status: 'failed', retryable: false,
      error: expect.stringContaining('duplicate tool invocation') });
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  });

  it.each(['NaN', 'Infinity', '0', '-1', '1.5'])('fails closed for invalid turn limit %s', async (limit) => {
    const previous = process.env.WORKER_MAX_TURNS;
    process.env.WORKER_MAX_TURNS = limit;
    try {
      const { runner, gateway } = createRunner({ id: 'run_1', userId: 'user_1', status: 'queued', input: 'hello' });
      expect(await runner.execute(job)).toMatchObject({ status: 'failed', retryable: false });
      expect(gateway.generate).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.WORKER_MAX_TURNS;
      else process.env.WORKER_MAX_TURNS = previous;
    }
  });

  it('uses the chat model and reasoning effort stored on the Run', async () => {
    const run = {
      id: 'run_1',
      userId: 'user_1',
      status: 'queued',
      input: 'hello',
      metadata: { modelId: 'deepseek-flash', reasoningEffort: 'max' },
    };
    const { runner, gateway } = createRunner(run);

    expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
    expect(gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining(run.metadata),
    );
  });

  it('fails the Run before the model call when UserPromptSubmit is blocked', async () => {
    const hooks = { run: jest.fn().mockResolvedValue({ blocked: true, reason: 'prompt denied' }) };
    const { runner, gateway, tx } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'queued', input: 'hello', spaceId: 'work' },
      { hooks },
    );
    expect(await runner.execute(job)).toMatchObject({
      status: 'failed', retryable: false, error: expect.stringContaining('prompt denied'),
    });
    expect(gateway.generate).not.toHaveBeenCalled();
    expect(tx.agentRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'failed' } }));
    expect(eventTypes(tx)).toContain('run.failed');
    expect(hooks.run).toHaveBeenCalledWith('UserPromptSubmit', expect.objectContaining({
      prompt: 'hello', run_id: 'run_1', user_id: 'user_1', space_id: 'work',
    }), { spaceId: 'work', signal: expect.any(AbortSignal) });
  });

  it('does not restart a cancelled Run or call the model', async () => {
    const { runner, gateway, tx } = createRunner({ id: 'run_1', userId: 'user_1', status: 'cancelled', input: 'stop' });
    expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
    expect(gateway.generate).not.toHaveBeenCalled();
    expect(tx.agentRun.updateMany).not.toHaveBeenCalled();
  });

  it('drops late model deltas and tool calls after cancellation wins the status update', async () => {
    const { runner, gateway, tx, outbox } = createRunner({ id: 'run_1', userId: 'user_1', status: 'queued', input: 'work' });
    gateway.generate.mockImplementation(async ({ onDelta }: any) => {
      tx.agentRun.updateMany.mockResolvedValue({ count: 0 });
      await onDelta('x'.repeat(100));
      return { text: 'late', toolCalls: [{ id: 'call', name: 'NotebookEdit', input: {} }] };
    });
    expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
    expect(eventTypes(tx)).not.toContain('run.output_delta');
    expect(tx.agentRun.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'queued' } }));
    expect(tx.agentRun.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'succeeded' } }));
  });

  it('does not requeue a cancelled Run after a late model error', async () => {
    const { runner, gateway, tx } = createRunner({ id: 'run_1', userId: 'user_1', status: 'queued', input: 'work' });
    gateway.generate.mockImplementation(async () => {
      tx.agentRun.updateMany.mockResolvedValue({ count: 0 });
      throw new Error('late error');
    });
    expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
    expect(tx.agentRun.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'queued' } }));
  });

  it('persists Stop hook feedback and requeues the Run instead of marking it succeeded', async () => {
    const hooks = { run: jest.fn(async (event) => ({ blocked: event === 'Stop', reason: 'verify the result' })) };
    const { runner, tx, outbox } = createRunner({ id: 'run_1', userId: 'user_1', status: 'queued', input: 'hello', spaceId: 'work' }, { hooks });
    expect(await runner.execute(job)).toMatchObject({ status: 'succeeded' });
    expect(hooks.run).toHaveBeenCalledWith('Stop', expect.objectContaining({ run_id: 'run_1' }), { spaceId: 'work', signal: expect.any(AbortSignal) });
    expect(tx.runStep.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ output: expect.objectContaining({ hookFeedback: 'verify the result' }) }) }));
    expect(outbox.enqueueRunRequested).toHaveBeenCalled();
    expect(tx.agentRun.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'succeeded' } }));
  });

  it('executes a queued run: model_call step + output_delta + succeeded events', async () => {
    const { runner, tx, gateway } = createRunner({
      id: 'run_1',
      userId: 'user_1',
      status: 'queued',
      input: '你好',
    });

    const result = await runner.execute(job);

    expect(result).toEqual({
      jobId: 'outbox_1',
      runId: 'run_1',
      status: 'succeeded',
    });
    expect(gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [{ role: 'user', text: '你好' }],
        tools: [],
      }),
    );
    // Issue 5: no memory tool in this run's surface and nothing
    // saved, so no memory block is injected at all.
    expect(gateway.generate.mock.calls[0][0].system).toBeUndefined();

    // runStep：创建 started + 更新 succeeded
    expect(tx.runStep.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'model_call',
          status: 'started',
        }),
      }),
    );
    expect(tx.runStep.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'succeeded' }),
      }),
    );

    // 事件序列：running → step_started → output_delta → step_completed → succeeded
    expect(eventTypes(tx)).toEqual([
      'run.status_changed', // running
      'run.step_started',
      'run.output_delta',
      'run.step_completed',
      'run.status_changed', // succeeded
    ]);

    // step 事件里带 model_call 步骤信息
    const stepStarted = tx.runEvent.create.mock.calls[1][0].data.payload;
    expect(stepStarted.step).toEqual(
      expect.objectContaining({
        kind: 'model_call',
        status: 'started',
        runId: 'run_1',
      }),
    );
    const stepCompleted = tx.runEvent.create.mock.calls[3][0].data.payload;
    expect(stepCompleted.step).toEqual(
      expect.objectContaining({ kind: 'model_call', status: 'succeeded' }),
    );
    expect(stepCompleted.step.output).toEqual({
      text: 'hello world from the model',
      toolCalls: [],
    });
  });

  it('flushes output_delta multiple times for long streams', async () => {
    // 模拟真实模型：onDelta 被多次回调（ai-sdk 是 token 级 delta）
    const longText = 'x'.repeat(200);
    const { runner, tx, gateway } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'queued', input: 'i' },
      { generateResult: { text: longText, toolCalls: [] } },
    );
    // 让 onDelta 分块回调
    gateway.generate.mockImplementation(
      async (req: { onDelta?: (t: string) => void | Promise<void> }) => {
        for (let i = 0; i < longText.length; i += 16) {
          if (req.onDelta) await req.onDelta(longText.slice(i, i + 16));
        }
        return { text: longText, toolCalls: [] };
      },
    );

    await runner.execute(job);

    const deltas = tx.runEvent.create.mock.calls.filter(
      (call) =>
        (call[0] as { data: { payload: { type: string } } }).data.payload
          .type === 'run.output_delta',
    );
    // 200 chars：64+64+64+8 → 4 条 delta
    expect(deltas).toHaveLength(4);
    const deltaText = deltas.map((c) => c[0].data.payload.delta).join('');
    expect(deltaText).toBe('x'.repeat(200));
  });

  it('re-enters a run left in running state and reuses the started step (crash resume)', async () => {
    const { runner, tx } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'running', input: '继续' },
      { startedStep: { id: 'step_1', seq: 1, status: 'started' } },
    );

    const result = await runner.execute(job);

    expect(result.status).toBe('succeeded');
    // 不重复写 running 事件、不重复创建步骤/step_started
    const statusEvents = tx.runEvent.create.mock.calls
      .map((call) => call[0].data.payload)
      .filter((p) => p.type === 'run.status_changed');
    expect(statusEvents.map((p) => p.status)).toEqual(['succeeded']);
    expect(tx.runStep.create).not.toHaveBeenCalled();
    expect(eventTypes(tx)).not.toContain('run.step_started');
    // 复用 step_1 并置 succeeded
    expect(tx.runStep.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'step_1' },
        data: expect.objectContaining({ status: 'succeeded' }),
      }),
    );
  });

  it('persists the completed chat reply even without a connected stream', async () => {
    const run = { id: 'run_1', userId: 'user_1', status: 'queued', input: 'help',
      metadata: { sessionId: 'session', chatUserMessageId: 'message' } };
    const { runner, tx } = createRunner(run);
    tx.message.findFirst.mockResolvedValue({ id: 'message' });
    tx.runStep.findMany.mockImplementation(async ({ where }) =>
      where.kind === 'tool_call' ? [] : [{ output: { text: 'Final reply' } }]);
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    expect(tx.message.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'message', sessionId: 'session', role: 'user', session: { userId: 'user_1' } },
    }));
    expect(tx.message.create).toHaveBeenCalledWith({ data: {
      sessionId: 'session', parentId: 'message', role: 'assistant', content: 'Final reply',
      parts: [{ type: 'text', text: 'Final reply', completedRunId: 'run_1' }],
    } });
  });

  it.each(['pending delivery', 'unsettled step'])('does not call the provider with a %s for a single-tool turn', async outstanding => {
    const { runner, gateway, tx } = createRunner({ id: 'run_1', userId: 'user_1', status: 'queued' });
    if (outstanding === 'pending delivery') {
      tx.outboxEvent.findMany.mockResolvedValue([{ id: 'delivery-1', payload: { toolCall: { id: 'tool-1' } } }]);
    } else {
      tx.runStep.findMany.mockResolvedValue([{ input: { id: 'tool-1' }, status: 'queued' }]);
    }
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    expect(gateway.generate).not.toHaveBeenCalled();
    expect(tx.runStep.create).not.toHaveBeenCalled();
  });

  it('continues when a committed tool outcome is awaiting delivery acknowledgement', async () => {
    const { runner, gateway, tx } = createRunner({ id: 'run_1', userId: 'user_1', status: 'queued' });
    tx.outboxEvent.findMany.mockResolvedValue([{ id: 'delivery-1', payload: { toolCall: { id: 'tool-1' } } }]);
    tx.runStep.findMany.mockResolvedValue([{ input: { id: 'tool-1' }, status: 'succeeded' }]);
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    expect(gateway.generate).toHaveBeenCalledTimes(1);
  });

  it('reports only the readiness difference category for an opted-in session', async () => {
    const run = { id: 'run_1', userId: 'user_1', status: 'queued', metadata: { sessionId: 'session_1' } };
    const previous = process.env.OCEAN_MODEL_GATE_SHADOW_SESSIONS;
    try {
      for (const optedIn of [false, true]) {
        process.env.OCEAN_MODEL_GATE_SHADOW_SESSIONS = optedIn ? 'session_1' : 'other-session';
        const { runner, gateway, tx, metrics } = createRunner(run);
        tx.outboxEvent.findMany.mockResolvedValue([{ id: 'delivery-1', payload: { toolCall: { id: 'tool-1' } } }]);
        await runner.execute(job);
        expect(gateway.generate).not.toHaveBeenCalled();
        expect(metrics.inc.mock.calls.filter(([name]) => name === 'run.model_gate_shadow'))
          .toEqual(optedIn ? [['run.model_gate_shadow', { result: 'pending_delivery' }]] : []);
      }
    } finally {
      if (previous === undefined) delete process.env.OCEAN_MODEL_GATE_SHADOW_SESSIONS;
      else process.env.OCEAN_MODEL_GATE_SHADOW_SESSIONS = previous;
    }
  });

  it('pauses a chat Run for a durable question without enqueueing an executable tool', async () => {
    const question = { header: 'Intent', question: 'Which target?', multiSelect: false,
      options: [{ label: 'UI', description: 'Change UI' }, { label: 'Server', description: 'Change server' }] };
    const call = { id: 'question-1', name: 'AskUserQuestion', input: { questions: [question] } };
    const run = { id: 'run_1', userId: 'user_1', status: 'queued', input: 'help',
      metadata: { sessionId: 'session', chatUserMessageId: 'message' } };
    const { runner, tx, gateway, outbox } = createRunner(run, {
      generateResult: { text: '', toolCalls: [call] },
    });
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    expect(gateway.generate).toHaveBeenCalledWith(expect.objectContaining({
      tools: expect.arrayContaining([expect.objectContaining({ name: 'AskUserQuestion' })]),
    }));
    expect(tx.runStep.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ kind: 'tool_call', status: 'started',
        checkpoint: expect.objectContaining({ inquiry: true, questionPolicyVersion: expect.any(String) }), input: expect.objectContaining(call) }),
    }));
    expect(tx.agentRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'waiting_for_input' } }));
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  });

  it('submits a tool.requested and pauses the run when the model requests a tool', async () => {
    const { runner, tx, outbox } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'queued', input: '查一下' },
      {
        generateResult: {
          text: '我来查：',
          reasoning: 'provider continuation',
          toolCalls: [
            { id: 'tc_1', name: 'echo', input: { text: '查一下' } },
            { id: 'tc_2', name: 'echo', input: { text: '再查一次' } },
          ],
        },
      },
    );

    const result = await runner.execute(job);

    expect(result.status).toBe('succeeded');
    // 工具提交：outbox enqueue + tool.requested 事件 + Run queued
    expect(outbox.enqueueToolRequested).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        runId: 'run_1',
        userId: 'user_1',
        toolCall: expect.objectContaining({
          id: 'tc_1',
          name: 'echo',
          input: { text: '查一下' },
          idempotencyKey: 'tc_1',
        }),
      }),
      expect.anything(),
    );
    expect(outbox.enqueueToolRequested).toHaveBeenCalledTimes(1);
    const statusEvents = tx.runEvent.create.mock.calls
      .map((call) => call[0].data.payload)
      .filter((p) => p.type === 'run.status_changed');
    expect(statusEvents.map((p) => p.status)).toEqual(['running', 'queued']);
    expect(eventTypes(tx)).toContain('tool.requested');
    // 不置 succeeded
    expect(tx.agentRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'queued' }),
      }),
    );
    // model_call 步骤已 succeeded 且带 toolCalls（供回喂重建）
    const stepUpdate = tx.runStep.update.mock.calls.find(
      (call) => call[0].data?.status === 'succeeded',
    );
    expect(stepUpdate?.[0].data.output).toEqual({
      text: '我来查：',
      reasoning: 'provider continuation',
      toolCalls: [
        { id: 'tc_1', name: 'echo', input: { text: '查一下' } },
        { id: 'tc_2', name: 'echo', input: { text: '再查一次' } },
      ],
    });
    const emitted = tx.runEvent.create.mock.calls
      .map(call => call[0].data.payload)
      .find(event => event.type === 'run.step_completed');
    expect(emitted?.step.output).not.toHaveProperty('reasoning');
  });

  it('does not re-submit a tool already pending in the outbox (idempotent redelivery)', async () => {
    const { runner, tx, outbox } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'running', input: '查一下' },
      {
        startedStep: { id: 'step_1', seq: 1, status: 'started' },
        generateResult: {
          text: '我来查：',
          toolCalls: [{ id: 'tc_1', name: 'echo', input: { text: 'x' } }],
        },
      },
    );
    // outbox 已有同 toolCallId 的 pending 消息（崩溃续跑场景）
    tx.outboxEvent.findMany.mockResolvedValue([
      {
        payload: {
          version: 1,
          runId: 'run_1',
          userId: 'user_1',
          toolCall: { id: 'tc_1', name: 'echo', input: { text: 'x' } },
        },
      },
    ]);

    const result = await runner.execute(job);

    expect(result.status).toBe('succeeded');
    expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
    expect(eventTypes(tx)).not.toContain('tool.requested');
    // Run 保持 running（幂等命中时不再改状态）
    expect(tx.agentRun.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'queued' }),
      }),
    );
  });

  it('summarizes overflowing turns once and reuses the durable boundary', async () => {
    const { runner, tx, gateway, prisma } = createRunner(null, {
      generateResult: { text: 'Earlier decisions', toolCalls: [] },
    });
    jest.spyOn(runner as any, 'fencedTransaction').mockImplementation(async (persist: any) => persist(tx));
    const oldTurn = [{ role: 'user', text: 'old '.repeat(20_000) }, { role: 'assistant', text: 'old answer' }];
    const recentTurn = [{ role: 'user', text: 'recent question' }, { role: 'assistant', text: 'recent answer' }];
    const rows = [...oldTurn, ...recentTurn];
    const first = await runner['compactChatHistory']('run', { sessionId: 'session' }, rows, 'deepseek-flash', 'current');
    expect(first).toMatchObject({ rows: recentTurn, summary: 'Earlier decisions' });
    const saved = tx.agentRun.update.mock.calls.at(-1)?.[0].data.metadata;
    expect(saved.chatCompaction).toMatchObject({ boundary: 2, summary: 'Earlier decisions', fingerprint: expect.any(String) });
    expect(await runner['compactChatHistory']('run', saved, rows, 'deepseek-flash', 'current')).toEqual(first);
    expect(gateway.generate).toHaveBeenCalledTimes(1);
    prisma.agentRun.findFirst.mockResolvedValue({ metadata: { ...saved, chatUserMessageId: 'question' } });
    const followup = [...rows, { role: 'user', id: 'question', text: 'third question' },
      { role: 'assistant', parentId: 'question', runId: 'run', text: 'third answer' }];
    const next = await runner['compactChatHistory']('next', { sessionId: 'session' },
      followup, 'deepseek-flash', 'current', 'owner');
    expect(next.summary).toBe('Earlier decisions');
    expect(next.rows).toEqual(followup.slice(2));
    expect(gateway.generate).toHaveBeenCalledTimes(1);
    const fork = [{ ...oldTurn[0], text: 'different history' }, ...followup.slice(1)];
    const forked = await runner['compactChatHistory']('fork', { sessionId: 'session' },
      fork, 'deepseek-flash', 'current', 'owner');
    expect(forked.summary).toBeUndefined();

  });

  it('fails closed rather than silently dropping history when no summary fits the budget', async () => {
    const { runner, tx } = createRunner(null);
    jest.spyOn(runner as any, 'fencedTransaction').mockImplementation(async (persist: any) => persist(tx));
    const history = [
      { role: 'user', text: 'critical constraint must not be omitted' },
      { role: 'assistant', text: 'acknowledged' },
    ];
    await expect(runner['compactChatHistory']('run', {}, history,
      'deepseek-flash', 'oversized prompt '.repeat(16_000))).rejects.toThrow(/context|budget/i);
    expect(tx.agentRun.update).not.toHaveBeenCalled();
  });

  it('rejects a cached history summary when the Session prefix fingerprint no longer matches', async () => {
    const { runner, gateway } = createRunner(null, {
      generateResult: { text: 'new summary', toolCalls: [] },
    });
    const history = [{ role: 'user', text: 'new original message' },
      { role: 'assistant', text: 'response' }];
    const stale = { boundary: 1, summary: 'stale summary', fingerprint: '0'.repeat(64) };
    const output = await runner['compactChatHistory']('run', { chatCompaction: stale }, history,
      'deepseek-flash', 'current');
    expect(output.summary).not.toBe('stale summary');
    expect(output.rows).toEqual(history);
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('restores a prior Session Run with paired tool history and reasoning', async () => {
    const { runner, prisma } = createRunner(null);
    const call = { id: 'read', name: 'echo', input: {} };
    const prior = { metadata: { modelId: 'deepseek-flash', chatUserMessageId: 'question' }, steps: [
      { kind: 'model_call', output: { reasoning: 'provider continuation', toolCalls: [call] } },
      { kind: 'tool_call', input: call, output: { content: 'file contents' } },
      { kind: 'model_call', output: { text: 'answer', toolCalls: [] } },
    ] };
    prisma.agentRun.findFirst.mockResolvedValue(prior);
    const rows = [{ id: 'question', role: 'user', text: 'read' },
      { parentId: 'question', role: 'assistant', text: 'answer', runId: 'previous' }];

    expect(await runner['restoreChatHistory'](rows, 'session', 'owner', 'deepseek-flash')).toEqual([
      { role: 'user', text: 'read' },
      { role: 'assistant', reasoning: 'provider continuation', toolCalls: [call] },
      { role: 'tool', toolCallId: 'read', toolName: 'echo', result: { content: 'file contents' } },
      { role: 'assistant', text: 'answer', toolCalls: [] },
    ]);
    expect(prisma.agentRun.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'owner', metadata: { path: ['sessionId'], equals: 'session' } }),
    }));
    prior.steps.splice(1, 1);
    expect(await runner['restoreChatHistory'](rows, 'session', 'owner', 'deepseek-flash')).toEqual([
      { role: 'user', text: 'read' }, { role: 'assistant', text: 'answer' },
    ]);
  });

  it('restores only complete ordered multi-tool history that fits the budget', async () => {
    const { runner, prisma } = createRunner(null);
    const a = { id: 'a', name: 'echo', input: { text: 'one' } };
    const b = { id: 'b', name: 'echo', input: { text: 'two' } };
    const results = [
      { kind: 'tool_call', input: { toolCall: a }, output: { text: 'one' } },
      { kind: 'tool_call', input: b, output: { text: 'two' } },
    ];
    const final = { kind: 'model_call', output: { text: 'answer', toolCalls: [] } };
    const prior = (calls: unknown[] = [a, b], steps: unknown[] = results, modelId = 'deepseek-flash') => ({
      metadata: { modelId, chatUserMessageId: 'question' },
      steps: [{ kind: 'model_call', output: { text: '', toolCalls: calls } }, ...steps, final],
    });
    const rows = [{ id: 'question', role: 'user', text: 'read both' },
      { parentId: 'question', role: 'assistant', text: 'answer', runId: 'previous' }];
    const read = (budget?: number) => runner['restoreChatHistory'](rows, 'session', 'owner', 'deepseek-flash', budget);
    const fallback = [{ role: 'user', text: 'read both' }, { role: 'assistant', text: 'answer' }];
    prisma.agentRun.findFirst.mockResolvedValue(prior());
    expect(await read()).toMatchObject([
      fallback[0], { role: 'assistant', toolCalls: [a, b] },
      { role: 'tool', toolCallId: 'a' }, { role: 'tool', toolCallId: 'b' }, fallback[1],
    ]);
    expect(await read(8)).toEqual(fallback);
    for (const malformed of [
      prior([a, a]), prior([a, b], [results[0]]), prior([a, b], results.slice().reverse()),
      prior([a, b], [...results, results[0]]), prior([a, b], [results[0], { ...results[1], input: { ...b, name: 'other' } }]),
      prior([a, b], results, 'different-model'),
    ]) {
      prisma.agentRun.findFirst.mockResolvedValue(malformed);
      expect(await read()).toEqual(fallback);
    }
  });

  it('rebuilds conversation context from succeeded steps when continuing the loop', async () => {
    const { runner, gateway } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'queued', input: '继续' },
      {
        generateResult: { text: '最终答案', toolCalls: [] },
        historySteps: [
          {
            kind: 'model_call',
            status: 'succeeded',
            input: { prompt: '查一下' },
            output: {
              text: '我来查：',
              reasoning: 'provider continuation',
              toolCalls: [
                { id: 'tc_1', name: 'echo', input: { text: '查一下' } },
              ],
            },
          },
          {
            kind: 'tool_call',
            status: 'succeeded',
            input: {
              toolCall: { id: 'tc_1', name: 'echo', input: { text: '查一下' } },
            },
            output: { text: '查一下' },
          },
        ],
      },
    );

    await runner.execute(job);

    expect(gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          { role: 'user', text: '继续' },
          {
            role: 'assistant',
            text: '我来查：',
            reasoning: 'provider continuation',
            toolCalls: [
              { id: 'tc_1', name: 'echo', input: { text: '查一下' } },
            ],
          },
          { role: 'tool', toolCallId: 'tc_1', toolName: 'echo', result: { text: '查一下' } },
        ],
      }),
    );
  });

  it('fails at the requested turn limit before calling the model again', async () => {
    const run = { id: 'run_1', userId: 'user_1', status: 'queued', input: 'hi', metadata: { maxTurns: 1 } };
    const { runner, gateway } = createRunner(
      run,
      { historySteps: [{ kind: 'model_call', status: 'succeeded', input: { prompt: 'hi' }, output: { text: 'first', toolCalls: [] } }] },
    );
    await expect(runner.execute(job)).resolves.toMatchObject({
      status: 'failed', retryable: false, error: expect.stringContaining('used 1 model turns (limit 1)'),
    });
    expect(gateway.generate).not.toHaveBeenCalled();
  });

  it('fails the run when the model turn limit is exceeded', async () => {
    const { runner, tx } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'queued', input: 'hi' },
      {
        generateResult: { text: 'x', toolCalls: [] },
        historySteps: Array.from({ length: 20 }, (_, i) => ({
          kind: 'model_call' as const,
          status: 'succeeded' as const,
          input: { prompt: `turn ${i}` },
          output: { text: 'x', toolCalls: [] },
        })),
      },
    );

    const result = await runner.execute(job);

    expect(result.status).toBe('failed');
    expect(result.retryable).toBe(false);
    expect(result.error).toContain('max_turns_exceeded');
    expect(tx.agentRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
  });

  it('fails terminally without touching the database when the run does not exist', async () => {
    const { runner, tx } = createRunner(null);

    const result = await runner.execute(job);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        retryable: false,
        error: 'Run run_1 not found',
      }),
    );
    expect(tx.agentRun.update).not.toHaveBeenCalled();
    expect(tx.runEvent.create).not.toHaveBeenCalled();
  });

  it('fails terminally when the run belongs to another user', async () => {
    const { runner, tx } = createRunner({
      id: 'run_1',
      userId: 'user_other',
      status: 'queued',
    });

    const result = await runner.execute(job);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        retryable: false,
        error: expect.stringContaining('does not belong to user'),
      }),
    );
    expect(tx.agentRun.update).not.toHaveBeenCalled();
    expect(tx.runEvent.create).not.toHaveBeenCalled();
  });

  it('ends a Run on an explicitly rejected model request without scheduling retry', async () => {
    const { runner, tx, outbox } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'queued', input: 'hi' },
      {
        startedStep: { id: 'step_1', seq: 1, status: 'started' },
        generateError: new ModelRequestRejectedError(new Error('provider response details')),
      },
    );

    expect(await runner.execute(job)).toMatchObject({
      status: 'failed', retryable: false, error: 'Model provider rejected the request (HTTP 400).',
    });
    expect(tx.agentRun.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: { status: 'failed' } }));
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
    expect(eventTypes(tx)).toContain('run.failed');
  });

  it('returns the run to queued and marks the step failed on retryable model failure', async () => {
    const { runner, tx } = createRunner(
      { id: 'run_1', userId: 'user_1', status: 'queued', input: 'hi' },
      {
        startedStep: { id: 'step_1', seq: 1, status: 'started' },
        generateError: new RetryableError('upstream timeout'),
      },
    );

    const result = await runner.execute(job);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        retryable: true,
        error: 'model call failed: upstream timeout',
      }),
    );
    expect(tx.agentRun.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'queued' }),
      }),
    );
    // started 步骤被置 failed，供续跑/恢复定位
    const stepUpdate = tx.runStep.update.mock.calls.find(
      (call) => call[0].data?.status === 'failed',
    );
    expect(stepUpdate).toBeDefined();
  });
});

it('initializes explicit review through the same private plan document before the model turn', async () => {
  const policyVersion = await planPolicyVersion();
  const plan = createHostedPlan('run_1', 's', policyVersion);
  const run = {
    id: 'run_1', userId: 'user_1', status: 'queued', input: 'review first',
    metadata: { sessionId: 's', chatUserMessageId: 'm', interactionMode: 'auto', reviewBeforeExecution: true, approvedPlanDigest: 'old' },
  };
  const call = { id: 'draft', name: 'Write', input: { path: plan.path, content: 'Inspect and test.' } };
  const { runner, tx, gateway, outbox } = createRunner(run, { generateResult: { text: '', toolCalls: [call] } });
  // Simulate the committed metadata being visible to the later file operation.
  tx.agentRun.update.mockImplementation(async ({ data }: any) => {
    if (data.metadata) { delete (run.metadata as { approvedPlanDigest?: string }).approvedPlanDigest; Object.assign(run.metadata, data.metadata); }
    return {};
  });
  await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
  expect(gateway.generate.mock.calls[0][0].tools).toContainEqual(expect.objectContaining({ name: 'ExitPlanMode' }));
  expect(gateway.generate.mock.calls[0][0].tools).not.toContainEqual(expect.objectContaining({ name: 'EnterPlanMode' }));
  expect(tx.agentRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
    metadata: expect.objectContaining({ hostedPlan: expect.objectContaining({ revision: 0, path: plan.path }) }),
  }) }));
  const initial = tx.agentRun.update.mock.calls.map(([arg]: any[]) => arg.data.metadata).find((m: any) => m?.hostedPlan?.revision === 0);
  expect(initial).not.toHaveProperty('approvedPlanDigest');
  expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
});

it('does not synthesize an approval when an active plan returns final prose', async () => {
  const { runner, tx, outbox } = createRunner({
    id: 'run_1', userId: 'user_1', status: 'queued', input: 'review first',
    metadata: { sessionId: 's', chatUserMessageId: 'm', interactionMode: 'auto', reviewBeforeExecution: true },
  }, { generateResult: { text: 'Unreviewed proposal', toolCalls: [] } });
  await expect(runner.execute(job)).resolves.toMatchObject({ status: 'failed' });
  expect(tx.runStep.create).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
    checkpoint: { inquiry: true },
  }) }));
  expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
});

it.each(['manual','auto'])('requests consent to enter private planning in %s without a separate planner pass', async interactionMode => {
  const call = { id:'p', name:'EnterPlanMode', input:{} };
  const { runner, tx, gateway, outbox } = createRunner({
    id:'run_1', userId:'user_1', status:'queued', input:'继续处理',
    metadata:{interactionMode, chatUserMessageId:'m', sessionId:'s', approvedPlanDigest:'old'},
  }, { generateResult:{text:'',toolCalls:[call]} });
  await expect(runner.execute(job)).resolves.toMatchObject({status:'succeeded'});
  expect(gateway.generate).toHaveBeenCalledTimes(1);
  expect(gateway.generate.mock.calls[0][0].tools).toContainEqual(expect.objectContaining({name:'EnterPlanMode'}));
  expect(gateway.generate.mock.calls[0][0].tools).not.toContainEqual(expect.objectContaining({name:'propose_plan'}));
  expect(tx.agentRun.update).toHaveBeenCalledWith(expect.objectContaining({data:{status:'waiting_for_input'}}));
  expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
});

it.each(['mixed','unattended','only'])('rejects %s plan proposals before dispatch', async scenario => {
  const calls = [{id:'p',name:'propose_plan',input:{text:'plan'}}];
  if (scenario === 'mixed') calls.push({id:'p2',name:'file_edit',input:{text:'write'}});
  const {runner,outbox} = createRunner({
    id:'run_1',userId:'user_1',status:'queued',input:'跨三端改造权限并验证恢复',
    metadata:{chatUserMessageId:'m',nonInteractive:scenario==='unattended',planOnly:scenario==='only'},
  },{generateResult:{text:'',toolCalls:calls}});
  await expect(runner.execute(job)).resolves.toMatchObject({status:'failed'});
  expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
});

it('writes a private plan document and resumes through the durable Run without a device delivery', async () => {
  const policyVersion = await planPolicyVersion();
  const plan = createHostedPlan('run_1', 's', policyVersion);
  const call = { id: 'write', name: 'Write', input: { path: plan.path, content: 'Inspect, change and test.' } };
  const { runner, tx, gateway, outbox } = createRunner({
    id:'run_1', userId:'user_1', status:'queued', input:'review first',
    metadata:{ interactionMode:'auto', chatUserMessageId:'m', sessionId:'s', reviewBeforeExecution:true, hostedPlan:plan },
  }, { generateResult:{text:'',toolCalls:[call]} });
  await expect(runner.execute(job)).resolves.toMatchObject({ status:'succeeded' });
  expect(gateway.generate.mock.calls[0][0].tools).toContainEqual(expect.objectContaining({name:'ExitPlanMode'}));
  expect(tx.runStep.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    status:'succeeded', kind:'tool_call', input:expect.objectContaining(call),
    output:expect.objectContaining({data:expect.objectContaining({revision:1})}),
  })}));
  expect(tx.agentRun.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    status:'queued', metadata:expect.objectContaining({hostedPlan:expect.objectContaining({content:call.input.content,revision:1})}),
  })}));
  expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  expect(outbox.enqueueRunRequested).toHaveBeenCalledTimes(1);
});

it('submits the exact stored draft through ExitPlanMode without accepting model-provided plan content', async () => {
  const policyVersion = await planPolicyVersion();
  const empty = createHostedPlan('run_1', 's', policyVersion);
  const plan = applyHostedPlanFileTool(empty, 'Write', { path:empty.path, content:'Verified draft' }).plan;
  const run = {id:'run_1',userId:'user_1',status:'queued',input:'review first',
    metadata:{interactionMode:'auto',chatUserMessageId:'m',sessionId:'s',reviewBeforeExecution:true,hostedPlan:plan}};
  const {runner,tx,outbox} = createRunner(run,{generateResult:{text:'',toolCalls:[{id:'exit',name:'ExitPlanMode',input:{}}]}});
  await expect(runner.execute(job)).resolves.toMatchObject({status:'succeeded'});
  expect(tx.runStep.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    status:'started', input:expect.objectContaining({id:'exit',name:'ExitPlanMode',input:expect.objectContaining({
      planReview:expect.objectContaining({text:'Verified draft'}),
    })}),
  })}));
  expect(outbox.enqueueToolRequested).not.toHaveBeenCalled();
  const forged = createRunner(run,{generateResult:{text:'',toolCalls:[{id:'exit',name:'ExitPlanMode',input:{plan:'Forged'}}]}});
  await expect(forged.runner.execute(job)).resolves.toMatchObject({status:'failed'});
  expect(forged.outbox.enqueueToolRequested).not.toHaveBeenCalled();
});

it('resolves owned current and historical attachment refs into model messages (A1 + issue 2)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ocean-runner-uploads-'));
  const previous = process.env.OCEAN_UPLOADS_DIR;
  process.env.OCEAN_UPLOADS_DIR = dir;
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    writeFileSync(join(dir, 'key-1'), png);
    writeFileSync(join(dir, 'key-0'), '# earlier notes');
    const { runner, gateway } = createRunner({
      id: 'run_1', userId: 'user_1', status: 'queued', input: 'user: look at this', spaceId: 'work',
      metadata: {
        sessionId: 'session_1', chatUserMessageId: 'user-2',
        attachments: [{ id: '11111111-1111-4111-8111-111111111111', name: 'photo.png', contentType: 'image/png', url: '/api/attachments/11111111-1111-4111-8111-111111111111/content' }],
        chatHistory: [
          { id: 'user-1', role: 'user', text: 'earlier', attachments: [
            { id: '22222222-2222-4222-8222-222222222222', name: 'notes.md', contentType: 'text/markdown', url: '/api/attachments/22222222-2222-4222-8222-222222222222/content' },
          ] },
          { id: 'assistant-1', parentId: 'user-1', role: 'assistant', text: 'answer' },
        ],
      },
    }, { attachments: [
      { id: '11111111-1111-4111-8111-111111111111', ownerUserId: 'user_1', spaceId: 'work', originalName: 'photo.png', contentType: 'image/png', sizeBytes: png.length, storageKey: 'key-1' },
      { id: '22222222-2222-4222-8222-222222222222', ownerUserId: 'user_1', spaceId: 'work', originalName: 'notes.md', contentType: 'text/markdown', sizeBytes: 15, storageKey: 'key-0' },
    ] });
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    const messages = gateway.generate.mock.calls[0][0].messages;
    const userMessages = messages.filter((message: { role: string }) => message.role === 'user');
    // Historical turn replays its extracted text attachment.
    expect(userMessages).toContainEqual(expect.objectContaining({
      text: 'earlier',
      attachments: [{ kind: 'text', name: 'notes.md', mediaType: 'text/markdown', text: '# earlier notes' }],
    }));
    // Current turn carries the image as a base64 file attachment.
    expect(userMessages).toContainEqual(expect.objectContaining({
      text: 'user: look at this',
      attachments: [expect.objectContaining({ kind: 'file', name: 'photo.png', mediaType: 'image/png' })],
    }));
  } finally {
    if (previous === undefined) delete process.env.OCEAN_UPLOADS_DIR;
    else process.env.OCEAN_UPLOADS_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});


describe('life memory tail injection (A5)', () => {
  const baseRun = {
    id: 'run_1', userId: 'user_1', status: 'queued',
    input: 'user: 你好', spaceId: 'work',
  };

  it('recalls memories at the system tail and advertises the tool', async () => {
    const { runner, gateway } = createRunner(
      { ...baseRun, metadata: { memoryEnabled: true } },
      { memory: { enabled: true, contents: ['偏好中文回答'] } },
    );
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    const request = gateway.generate.mock.calls[0][0];
    // System tail, not a synthetic trailing user message.
    expect(request.system).toContain('[Ocean memory]');
    expect(request.system).toContain('偏好中文回答');
    expect(JSON.stringify(request.messages)).not.toContain('[Ocean memory]');
    expect(request.tools.map((tool: { name: string }) => tool.name)).toContain('memory');
  });

  it('session-off and incognito runs neither inject nor advertise the tool', async () => {
    for (const metadata of [{ memoryEnabled: false }, { memoryEnabled: false, incognito: true }]) {
      const { runner, gateway } = createRunner(
        { ...baseRun, metadata },
        { memory: { enabled: true, contents: ['偏好中文回答'] } },
      );
      await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
      const request = gateway.generate.mock.calls[0][0];
      expect(JSON.stringify(request)).not.toContain('[Ocean memory]');
      expect(request.tools.map((tool: { name: string }) => tool.name)).not.toContain('memory');
    }
  });

  it('toolNames: [] gets the read-only recalled block, never write guidance (issue 5)', async () => {
    const { runner, gateway } = createRunner(
      { ...baseRun, metadata: { memoryEnabled: true, toolNames: [] } },
      { memory: { enabled: true, contents: ['偏好中文回答'] } },
    );
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    const request = gateway.generate.mock.calls[0][0];
    expect(request.system).toContain('偏好中文回答');
    expect(request.system).not.toContain('memory tool');
    expect(request.tools).toEqual([]);
  });

  it('toolNames: [] with nothing saved injects no memory block (issue 5)', async () => {
    const { runner, gateway } = createRunner(
      { ...baseRun, metadata: { memoryEnabled: true, toolNames: [] } },
      { memory: { enabled: true, contents: [] } },
    );
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    const request = gateway.generate.mock.calls[0][0];
    expect(JSON.stringify(request)).not.toContain('[Ocean memory]');
  });

  it('global switch off wins over a stamped-on run', async () => {
    const { runner, gateway } = createRunner(
      { ...baseRun, metadata: { memoryEnabled: true } },
      { memory: { enabled: false, contents: ['偏好中文回答'] } },
    );
    await expect(runner.execute(job)).resolves.toMatchObject({ status: 'succeeded' });
    const request = gateway.generate.mock.calls[0][0];
    expect(JSON.stringify(request)).not.toContain('[Ocean memory]');
    expect(request.tools.map((tool: { name: string }) => tool.name)).not.toContain('memory');
  });
});
