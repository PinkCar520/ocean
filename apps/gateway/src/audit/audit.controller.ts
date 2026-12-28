import { BadRequestException, Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { AuditService, type LocalRunEventInput } from './audit.service';

/**
 * AuditController —— Phase 7 7b：审计查询入口。
 * GET /api/audit?spaceId=&limit=  —— 当前用户在指定/全部可访问 Space 的操作日志。
 */
@Controller('api/audit')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  async list(@Query() query: any, @Req() req: any) {
    const userId = req.user?.dbId ?? req.user?.id;
    if (!userId) return { success: false, error: 'Unauthorized' };
    const limit = query.limit ? Number(query.limit) : undefined;
    return {
      success: true,
      data: await this.auditService.list(userId, {
        spaceId: query.spaceId,
        limit,
        action: typeof query.action === 'string' ? query.action : undefined,
      }),
    };
  }

  /**
   * POST /api/audit/escalation —— user correction of model escalation
   * (pullback to chat, or prompt to run as a task). Shadow observation
   * data; metadata only, no message text accepted.
   */
  @Post('escalation')
  async recordEscalation(@Body() body: any, @Req() req: any) {
    const userId = req.user?.dbId ?? req.user?.id;
    if (!userId) return { success: false, error: 'Unauthorized' };
    const kinds = ['pullback', 'prompt'];
    const scenes = ['chat', 'work'];
    if (!kinds.includes(body?.kind) || !scenes.includes(body?.from) || !scenes.includes(body?.to)
      || typeof body?.spaceId !== 'string' || !body.spaceId) {
      throw new BadRequestException('Invalid escalation correction');
    }
    const saved = await this.auditService.recordEscalation(userId, body.spaceId, {
      kind: body.kind, from: body.from, to: body.to, trigger: 'user',
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
      runId: typeof body.runId === 'string' ? body.runId : null,
    });
    return { success: true, data: saved };
  }

  /**
   * POST /api/audit/local-run —— Desktop local execution audit return.
   * Strict field whitelist: only metadata enums/flags are accepted,
   * message text, tool input and file paths are dropped by construction.
   */
  @Post('local-run')
  async recordLocalRun(@Body() body: any, @Req() req: any) {
    const userId = req.user?.dbId ?? req.user?.id;
    if (!userId) return { success: false, error: 'Unauthorized' };
    const kinds = ['run-started', 'tool', 'classifier', 'approval', 'run-completed', 'run-error'];
    const outcomes = ['allow', 'block', 'fallback-ask', 'shadow-allow', 'shadow-block', 'shadow-fallback'];
    if (typeof body?.spaceId !== 'string' || !body.spaceId
      || typeof body?.runId !== 'string' || !body.runId || body.runId.length > 128
      || !Array.isArray(body?.events) || body.events.length === 0 || body.events.length > 100) {
      throw new BadRequestException('Invalid local run audit batch');
    }
    const str = (v: unknown, max = 200) =>
      typeof v === 'string' && v.length <= max ? v : undefined;
    const num = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
    const events: LocalRunEventInput[] = [];
    for (const raw of body.events) {
      if (!raw || typeof raw !== 'object' || !kinds.includes(raw.kind)) {
        throw new BadRequestException('Invalid local run audit event');
      }
      if (raw.kind === 'classifier' && !outcomes.includes(raw.outcome)) {
        throw new BadRequestException('Invalid classifier outcome');
      }
      events.push({
        kind: raw.kind,
        toolName: str(raw.toolName, 128) ?? null,
        ok: raw.ok === true,
        approved: raw.approved === true,
        ruleScope: ['session', 'persistent'].includes(raw.ruleScope) ? raw.ruleScope : undefined,
        feedbackPresent: raw.feedbackPresent === true,
        outcome: str(raw.outcome, 32),
        reason: str(raw.reason, 500),
        model: str(raw.model, 128),
        priceTier: ['peak', 'offPeak'].includes(raw.priceTier) ? raw.priceTier : undefined,
        permissionMode: ['manual', 'auto', 'bypass'].includes(raw.permissionMode) ? raw.permissionMode : undefined,
        sandboxAvailable: typeof raw.sandboxAvailable === 'boolean' ? raw.sandboxAvailable : undefined,
        worktree: typeof raw.worktree === 'boolean' ? raw.worktree : undefined,
        delegateTask: typeof raw.delegateTask === 'boolean' ? raw.delegateTask : undefined,
        delegationError: str(raw.delegationError, 500),
        latencyMs: num(raw.latencyMs),
        stage: raw.stage === 1 || raw.stage === 2 ? raw.stage : undefined,
        paused: raw.paused === true,
        consecutiveBlocks: num(raw.consecutiveBlocks),
        totalBlocks: num(raw.totalBlocks),
        consecutiveNoVerdict: num(raw.consecutiveNoVerdict),
        toolCount: num(raw.toolCount),
      });
    }
    const saved = await this.auditService.recordLocalRun(userId, body.spaceId, {
      sessionId: str(body.sessionId, 128) ?? null,
      runId: body.runId,
      events,
    });
    return { success: true, data: saved };
  }
}
