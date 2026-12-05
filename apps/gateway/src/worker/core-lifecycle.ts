import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AgentExecutionEngine, AgentRuntime, replayRuntime, type RuntimeSnapshot, type SkillBinding } from '@ocean/core';
import { PrismaRuntimeEventStore } from '../run/runtime-event-store';

/**
 * Shared Agent Core lifecycle used by the queue-backed Gateway Runner.
 * Every call takes the Worker's existing fenced Prisma transaction so Core
 * events commit atomically with RunStep, outbox and terminal Run status.
 *
 * The local CLI uses the inline AgentExecutionEngine protocol. Gateway uses
 * durable Engine segments here and only adapts them to PostgreSQL transactions;
 * tool claims precede execution and Worker results settle the same event stream.
 */
@Injectable()
export class GatewayCoreLifecycle {
  private engine(tx: Prisma.TransactionClient): AgentExecutionEngine<never> {
    return AgentExecutionEngine.durable(new PrismaRuntimeEventStore(tx));
  }

  async startModel(
    tx: Prisma.TransactionClient,
    runId: string,
    sessionId?: string,
  ): Promise<RuntimeSnapshot> {
    return this.engine(tx).startDurableModel(runId, sessionId);
  }

  /** Queue intent is not an execution claim: approval and schema validation
   * still happen in ToolExecutor before any external side effect is possible.
   */
  async queueTool(
    tx: Prisma.TransactionClient,
    runId: string,
    call: { id: string; name: string; input: unknown },
  ): Promise<RuntimeSnapshot> {
    return this.queueTools(tx, runId, [call]);
  }

  /** Persist the complete model decision atomically, even though the
   * Gateway Outbox executes one claimed tool at a time.
   */
  async queueTools(
    tx: Prisma.TransactionClient,
    runId: string,
    calls: readonly { id: string; name: string; input: unknown }[],
  ): Promise<RuntimeSnapshot> {
    return this.engine(tx).queueDurableTools(runId, calls);
  }

  /** ToolExecutor calls this inside its existing ownership-fenced transaction
   * after validation, approval, replacement-input checks and hook evaluation.
   */
  async prepareToolExecution(
    tx: Prisma.TransactionClient,
    runId: string,
    call: { id: string; name: string; input: unknown },
  ): Promise<RuntimeSnapshot> {
    return this.engine(tx).prepareDurableTool(runId, call);
  }

  async settleQueuedTool(
    tx: Prisma.TransactionClient,
    runId: string,
    invocationId: string,
    outcome: 'succeeded' | 'failed' | 'unknown',
    result: unknown,
    completed: boolean,
  ): Promise<RuntimeSnapshot> {
    return this.engine(tx).settleDurableTool(runId, invocationId, outcome, result, completed);
  }

  /** Commit registry activation in the same ownership-fenced transaction as its receipt. */
  async activateRegistrySkill(tx: Prisma.TransactionClient, runId: string, skill: SkillBinding) {
    const runtime = new AgentRuntime(new PrismaRuntimeEventStore(tx), { execute: async () => { throw new Error('Activation cannot execute tools'); } });
    return runtime.activateSkill(runId, skill.id, 'registry', skill.allowedTools, skill.revision, skill.requiresApproval);
  }

  async finishModel(
    tx: Prisma.TransactionClient,
    runId: string,
    verified: boolean,
  ): Promise<RuntimeSnapshot> {
    return this.engine(tx).finishDurableModel(runId, verified);
  }

  async modelFailed(tx: Prisma.TransactionClient, runId: string, retryable: boolean): Promise<void> {
    return this.engine(tx).failDurableModel(runId, retryable);
  }

  /** A terminal ToolExecutor failure must retire the same durable claim as
   * its RunStep, without treating an unexecuted proposal as a tool receipt. */
  async toolFailed(
    tx: Prisma.TransactionClient, runId: string,
    call: { id: string; name: string }, outcome: 'failed' | 'unknown',
  ): Promise<void> {
    await markInterruptedPreparedTool(tx, runId, call, outcome);
    await this.modelFailed(tx, runId, false);
  }
}


/** Caller must hold the same Run lock used when retiring Host execution.
 * Only a matching durable claim can be settled; recovery defaults to unknown.
 * Legacy jobs may have a Host step but no corresponding Core stream yet. */
export async function markInterruptedPreparedTool(
  tx: Prisma.TransactionClient, runId: string, storedInput: Prisma.JsonValue,
  outcome: 'failed' | 'unknown' = 'unknown',
): Promise<void> {
  const outer = storedInput && typeof storedInput === 'object' && !Array.isArray(storedInput) ? storedInput : undefined;
  const nested = outer?.toolCall;
  const call = nested && typeof nested === 'object' && !Array.isArray(nested) ? nested : outer;
  if (typeof call?.id !== 'string' || typeof call.name !== 'string') return;
  const journal = new PrismaRuntimeEventStore(tx);
  const events = await journal.read(runId);
  if (!events.length) return;
  const runtime = replayRuntime(runId, events);
  if (runtime.state !== 'executing_tools' || runtime.pendingTools[call.id] !== 'prepared') return;
  const prepared = events.find(event => event.type === 'tool.prepared' && event.invocation.id === call.id);
  if (prepared?.type !== 'tool.prepared' || prepared.invocation.toolName !== call.name)
    throw new Error('Interrupted tool identity does not match the Core preparation');
  const at = new Date().toISOString();
  await journal.append(runId, runtime.revision, [
    { type: 'tool.settled', runId, at, invocationId: call.id, outcome },
    { type: 'run.transitioned', runId, at, from: runtime.state, to: 'failed' },
  ]);
}
