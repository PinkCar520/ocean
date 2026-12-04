import {
  BadRequestException,
  Controller,
  UnauthorizedException,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { OrganizationRoute } from '../auth/sso.guard';
import { SessionService } from './session.service';

@Controller('api/sessions')
@OrganizationRoute()
export class SessionController {
  constructor(private readonly sessionService: SessionService) {}

  /**
   * GET /api/sessions
   * 返回当前用户的所有活跃会话（摘要，不含消息体）
   * 前端侧边栏列表使用
   */
  @Get()
  async getSessions(@Req() req: any, @Query('spaceId') spaceId?: string) {
    const userId = req.user?.dbId;
    const sessions = await this.sessionService.getSessions(userId, spaceId, req.user?.organizationId);
    return { success: true, data: sessions };
  }

  /**
   * POST /api/sessions
   * 创建新会话，返回 sessionId（前端发第一条消息前调用）
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createSession(@Body() body: any, @Req() req: any) {
    const userId = req.user?.dbId;
    const session = await this.sessionService.createSession(
      userId,
      body.channel || 'web',
      body.title || 'New Chat',
      undefined,
      body.spaceId,
      body.workspacePath,
      body.workspaceSnapshot,
      req.user?.organizationId,
    );
    return { success: true, data: session };
  }

  @Post(':id/fork')
  async forkSession(@Param('id') id: string, @Req() req: any, @Body('messageId') messageId?: unknown) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    if (messageId !== undefined && (typeof messageId !== 'string' || !messageId.trim() || messageId.length > 200)) {
      throw new BadRequestException('Invalid fork message ID.');
    }
    const data = await this.sessionService.forkSession(id, userId, messageId, req.user?.organizationId);
    return { success: true, data };
  }

  @Get(':id/project-choices')
  async getProjectChoices(@Param('id') id: string, @Req() req: any) {
    const data = await this.sessionService.getProjectChoices(id, req.user?.dbId, req.user?.organizationId);
    return { success: true, data };
  }

  /**
   * GET /api/sessions/:id/messages
   * 查询会话的完整消息列表（Server-First 刷新恢复的核心接口）
   */
  @Get(':id/messages')
  async getMessages(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    const messages = await this.sessionService.getMessages(id, userId, req.user?.organizationId);
    return { success: true, data: messages };
  }

  /**
   * GET /api/sessions/:id
   * 查询会话元数据（不含消息体）
   */
  @Get(':id')
  async getSessionById(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    const session = await this.sessionService.getSessionById(id, userId, undefined, req.user?.organizationId);
    return { success: true, data: session };
  }

  /**
   * PATCH /api/sessions/:id
   * 更新会话元数据（重命名、归档）
   */
  @Patch(':id')
  async updateSession(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const userId = req.user?.dbId;
    if ((body.pinned !== undefined && typeof body.pinned !== 'boolean') ||
        (body.projectId !== undefined && body.projectId !== null && (typeof body.projectId !== 'string' || !body.projectId.trim()))) {
      throw new BadRequestException('Invalid session pin or project');
    }
    const session = await this.sessionService.updateSession(id, userId, {
      title: body.title,
      status: body.status,
      pinned: body.pinned,
      projectId: body.projectId,
    }, req.user?.organizationId);
    return { success: true, data: session };
  }

  @Delete('all')
  @HttpCode(HttpStatus.OK)
  async deleteAllSessions(@Req() req: any) {
    const userId = req.user?.dbId;
    await this.sessionService.deleteAllSessions(userId, req.user?.organizationId);
    return { success: true };
  }

  /**
   * DELETE /api/sessions/:id
   * 删除会话（级联删除所有消息）
   */
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deleteSession(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    await this.sessionService.deleteSession(id, userId, req.user?.organizationId);
    return { success: true };
  }
}
