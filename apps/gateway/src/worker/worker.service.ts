import { markInterruptedPreparedTool } from './core-lifecycle';
import { lockStaleRunForRecovery } from './run-ownership';
import { SubagentRunsService } from '../run/subagent-runs.service';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { hostname } from 'os';
import { runEventSchema, runRequestedMessageSchema, type RunEvent } from '@ocean/contracts';

import { OutboxService, validTraceparent } from '../run/outbox.service';
import { RunRunner, type RunExecutionResult } from './run-runner';
import { ToolExecutor } from './tool-executor';
import { ToolOutcomeReconciler } from './tool-outcome-reconciler';

/**
 * WorkerService —— Gateway Worker 取件循环（Phase 4 骨架版）。
 *
 * 对应 docs/architecture/v2/worker-design-reference.md 5.1 / 5.5：
 * - 独立常驻进程，通过 Outbox 租约（FOR UPDATE SKIP LOCKED）竞争取件；
 * - 启动时恢复僵尸 Run：running 且长时间无更新的 Run 重置为 queued，
 *   并确保其 outbox 消息存在（重启不丢 Run 的兜底）；
 * - 循环用递归 setTimeout 而非 setInterval，避免上一轮未完成时重入；
 * - 优雅退出：停止取件，未完成任务由租约过期自然回收。
 */
@Injectable()
export class WorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerService.name);
  private readonly workerId = `worker-${hostname()}-${process.pid}-${randomUUID()}`;
  private running = false;
  private ready = false;
  private timer: NodeJS.Timeout | null = null;
  private nextStaleRecoveryAt = 0;
  private polling = false;

  constructor(
    private readonly runner: RunRunner,
    private readonly toolExecutor: ToolExecutor,
    private readonly outbox: OutboxService,
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    @Optional() private readonly subagents?: SubagentRunsService,
    @Optional() private readonly reconciler?: ToolOutcomeReconciler,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.recoverStaleRuns();
    this.start();
  }

  onModuleDestroy(): void {
    this.stop();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.log(`Worker started: ${this.workerId}`);
    if (!this.polling) void this.poll();
  }

  isReady(): boolean {
    return this.running && this.ready;
  }

  stop(): void {
    this.running = false;
    this.ready = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.logger.log(`Worker stopped: ${this.workerId}`);
  }

  private async poll(): Promise<void> {
    if (!this.running || this.polling) return;
    this.polling = true;
    this.timer = null;

    const claimLimit = this.intEnv('WORKER_CLAIM_LIMIT', 5);
    const leaseMs = this.intEnv('WORKER_LEASE_MS', 30_000);

    try {
      // The startup scan may precede a dead owner's lease/age cutoff.
      // Revisit orphaned Runs even when no surviving Outbox delivery exists.
      if (Date.now() >= this.nextStaleRecoveryAt) await this.recoverStaleRuns();
      await this.subagents?.reconcilePending();
      await this.reconcileUnknownTools();
      if (!this.running) return;
      const jobs = await this.outbox.claimRunRequests(
        this.workerId,
        claimLimit,
        leaseMs,
      );
      this.ready = this.running;
      for (const job of jobs) {
        // Sequential dispatch: a waiting delivery may have lost its lease.
        // Never start another job after stop; unstarted claims expire normally.
        if (!this.running) break;
        if (job !== jobs[0] && !await this.outbox.renewLease(job.id, this.workerId, leaseMs, job.attempts)) continue;
        if (!this.running) break;
        await this.executeAndSettle(job, leaseMs);
      }
    } catch (error) {
      this.ready = false;
      this.logger.error(`Poll iteration failed: ${this.describe(error)}`);
    } finally {
      this.polling = false;
      if (this.running) {
        this.timer = setTimeout(
          () => void this.poll(),
          this.intEnv('WORKER_POLL_MS', 1_000),
        );
      }
    }
  }

  /** Query-only reconciliation: never re-dispatch the original external operation. */
  private async reconcileUnknownTools(): Promise<void> {
    if (!this.reconciler) return;
    const steps = await this.prisma.runStep.findMany({
      where: { kind: 'tool_call', status: 'unknown' },
      orderBy: { completedAt: 'asc' },
      take: this.intEnv('WORKER_RECONCILE_BATCH', 20),
      select: { id: true },
    });
    for (const step of steps) {
      try {
        await this.reconciler.reconcile(step.id);
      } catch (error) {
        this.logger.warn(`Outcome reconciliation failed for ${step.id}: ${this.describe(error)}`);
      }
    }
  }

  /** 执行单个 job 并按结果结算 outbox 消息：成功确认 / 可重试退避 / 业务失败确认（避免无限重试）。 */
  private async executeAndSettle(
    job: Awaited<ReturnType<OutboxService['claimRunRequests']>>[number],
    leaseMs: number,
  ): Promise<void> {
    const heartbeat = setInterval(
      () =>
        void this.outbox
          .renewLease(job.id, this.workerId, leaseMs, job.attempts)
          .catch(() => undefined),
      Math.max(100, Math.floor(leaseMs / 3)),
    );

    try {
      // 按主题路由：run.requested → RunRunner（模型调用）；tool.requested → ToolExecutor（幂等工具执行）
      const result =
        job.topic === 'run.requested'
          ? await this.runner.execute(job)
          : await this.toolExecutor.execute(job);
      await this.settle(job.id, result, job.attempts);
    } catch (error) {
      this.logger.error(
        `Runner crashed for job ${job.id}: ${this.describe(error)}`,
      );
      // Runner 内部异常未按契约返回：按可重试处理，放回队列由租约回收后重跑
      await this.outbox
        .markFailed(
          job.id,
          this.workerId,
          this.describe(error),
          this.retryDelayMs(),
          job.attempts,
        )
        .catch((err) =>
          this.logger.error(
            `Failed to mark job ${job.id} failed: ${this.describe(err)}`,
          ),
        );
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async settle(
    jobId: string,
    result: RunExecutionResult,
    attempt: number,
  ): Promise<void> {
    if (result.status === 'succeeded') {
      if (!await this.outbox.markProcessed(jobId, this.workerId, attempt)) return;
      this.logger.debug(`Job ${jobId} processed (run ${result.runId})`);
      return;
    }

    if (result.retryable) {
      if (!await this.outbox.markFailed(
        jobId,
        this.workerId,
        result.error ?? 'retryable failure',
        this.retryDelayMs(),
        attempt,
      )) return;
      this.logger.warn(
        `Job ${jobId} marked for retry (run ${result.runId}): ${result.error ?? ''}`,
      );
    } else {
      // 业务失败：Run 已置 failed，消息确认不再重试
      if (!await this.outbox.markProcessed(jobId, this.workerId, attempt)) return;
      this.logger.warn(
        `Job ${jobId} settled as terminal failure (run ${result.runId}): ${result.error ?? ''}`,
      );
    }
  }

  /**
   * 启动及周期恢复：僵尸 Run（running 且超过 WORKER_STALE_MS 无更新）重置为 queued，
   * 并确保存在对应的 run.requested outbox 消息（丢失则补投），等待重新取件。
   * 骨架版阈值基于 updatedAt；RunStep 阶段引入 agent_run 执行租约后由租约控制。
   */
  private async recoverStaleRuns(): Promise<void> {
    const staleMs = this.intEnv('WORKER_STALE_MS', 300_000);
    const cutoff = new Date(Date.now() - staleMs);
    const leaseMs = Number(process.env.WORKER_LEASE_MS ?? 30_000);
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000) throw new Error('Invalid WORKER_LEASE_MS');

    const staleRuns = await this.prisma.agentRun.findMany({
      where: { status: 'running', updatedAt: { lt: cutoff } },
      select: { id: true, userId: true },
    });
    // Reuse the same fenced recovery path; cap scan frequency independently
    // of the fast Outbox poll and keep the interval bounded by the stale age.
    this.nextStaleRecoveryAt = Date.now() + Math.max(1_000, Math.min(staleMs, 60_000));
    if (staleRuns.length === 0) return;

    this.logger.warn(
      `Recovering ${staleRuns.length} stale run(s) left in 'running' state`,
    );
    for (const run of staleRuns) {
      try {
        await this.recoverRun(run, cutoff, leaseMs);
      } catch (error) {
        this.logger.error(
          `Failed to recover run ${run.id}: ${this.describe(error)}`,
        );
      }
    }
  }

  private async recoverRun(run: { id: string; userId: string }, cutoff: Date, leaseMs: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (!await lockStaleRunForRecovery(tx, run, cutoff, leaseMs)) return;

      // A crashed worker may have committed an external side effect without
      // persisting its result. Re-running the model here would incorrectly
      // mark the run succeeded while its tool step remains started.
      const unresolvedTool = await tx.runStep.findFirst({
        where: { runId: run.id, kind: 'tool_call', status: 'started' },
        orderBy: { seq: 'desc' },
      });
      if (unresolvedTool) {
        const message = 'Tool result unknown after worker interruption; automatic replay prohibited.';
        await markInterruptedPreparedTool(tx, run.id, unresolvedTool.input);
        await tx.runStep.update({
          where: { id: unresolvedTool.id },
          data: { status: 'unknown', error: message, completedAt: new Date() },
        });
        await tx.agentRun.update({
          where: { id: run.id },
          data: { status: 'failed', executionToken: null, executionJobId: null, executionAttempt: null },
        });
        await this.appendRecoveryEvent(tx, run.id, {
          type: 'run.failed', code: 'tool_execution_failed', message,
        });
        return;
      }

      const pendingMessage = await tx.outboxEvent.findFirst({
        where: {
          topic: 'run.requested',
          aggregateId: run.id,
          status: 'pending',
        },
      });
      if (!pendingMessage) {
        const previous = await tx.outboxEvent.findFirst({
          where: { aggregateId: run.id, topic: { in: ['run.requested', 'tool.requested'] }, traceparent: { not: null } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { traceparent: true },
        });
        const traceparent = validTraceparent(previous?.traceparent) ? previous.traceparent : undefined;
        const payload = runRequestedMessageSchema.parse({
          version: 1,
          runId: run.id,
          userId: run.userId,
        });
        await tx.outboxEvent.create({
          data: {
            topic: 'run.requested',
            aggregateType: 'AgentRun',
            aggregateId: run.id,
            payload: payload,
            traceparent,
          },
        });
      }

      await tx.agentRun.update({
        where: { id: run.id },
        data: { status: 'queued', executionToken: null, executionJobId: null, executionAttempt: null },
      });

      await this.appendRecoveryEvent(tx, run.id, { type: 'run.status_changed', status: 'queued' });
    });
  }

  /** Called under the Run row lock. Persist the same validated identity on
   * both the storage row and the public event stream. */
  private async appendRecoveryEvent(
    tx: Prisma.TransactionClient,
    runId: string,
    detail: Pick<Extract<RunEvent, { type: 'run.failed' }>, 'type' | 'code' | 'message'> |
      Pick<Extract<RunEvent, { type: 'run.status_changed' }>, 'type' | 'status'>,
  ): Promise<void> {
    const last = await tx.runEvent.findFirst({
      where: { runId }, orderBy: { sequence: 'desc' },
    });
    const event = runEventSchema.parse({
      ...detail, id: randomUUID(), runId, sequence: last ? last.sequence + 1 : 0,
      occurredAt: new Date().toISOString(),
    });
    await tx.runEvent.create({ data: {
      id: event.id, runId: event.runId, sequence: event.sequence,
      type: event.type, occurredAt: new Date(event.occurredAt), payload: event as Prisma.InputJsonValue,
    } });
  }

  private retryDelayMs(): number {
    return this.intEnv('WORKER_RETRY_DELAY_MS', 5_000);
  }

  private intEnv(name: string, fallback: number): number {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  private describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
