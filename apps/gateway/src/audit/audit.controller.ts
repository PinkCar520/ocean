import { BadRequestException, Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { AuditService } from './audit.service';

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
}
