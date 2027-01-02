import {
  BadRequestException,
  Controller,
  UnauthorizedException,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { SessionService } from './session.service';
import { WorkspaceBindingService } from './workspace-binding.service';
import { CliSyncService } from './cli-sync.service';

@Controller('api/sessions')
export class SessionController {
  constructor(
    private readonly sessionService: SessionService,
    private readonly workspaceBindingService: WorkspaceBindingService,
    private readonly cliSyncService: CliSyncService,
  ) {}

  /**
   * GET /api/sessions
   * 返回当前用户的所有活跃会话（摘要，不含消息体）
   * 前端侧边栏列表使用
   */
  @Get()
  async getSessions(
    @Req() req: any,
    @Query('spaceId') spaceId?: string,
    @Query('includeCli') includeCli?: string,
    @Query('includeArchived') includeArchived?: string,
  ) {
    const userId = req.user?.dbId;
    const sessions = await this.sessionService.getSessions(userId, spaceId, {
      includeUnsyncedCli: includeCli === '1',
      includeArchived: includeArchived === '1',
    });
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
    if (
      (body.permissionMode !== undefined &&
        body.permissionMode !== 'manual' &&
        body.permissionMode !== 'auto' &&
        body.permissionMode !== 'bypass') ||
      (body.executionEnvironment !== undefined &&
        body.executionEnvironment !== 'local' &&
        body.executionEnvironment !== 'cloud') ||
      (body.memoryEnabled !== undefined &&
        typeof body.memoryEnabled !== 'boolean') ||
      (body.repositoryId !== undefined &&
        (typeof body.repositoryId !== 'string' ||
          !body.repositoryId.trim() ||
          body.repositoryId.length > 200)) ||
      (body.projectId !== undefined &&
        (typeof body.projectId !== 'string' ||
          !body.projectId.trim() ||
          body.projectId.length > 200))
    ) {
      throw new BadRequestException(
        'Invalid permissionMode, executionEnvironment, memoryEnabled or repositoryId',
      );
    }
    const session = await this.sessionService.createSession(
      userId,
      body.channel || 'web',
      body.title || 'New Chat',
      undefined,
      body.spaceId,
      body.workspaceId,
      body.bindingBranch ?? body.branch,
      {
        permissionMode: body.permissionMode,
        executionEnvironment: body.executionEnvironment,
        memoryEnabled: body.memoryEnabled,
        // Optional cloud-draft repository: bound atomically with the
        // session insert; absent means send unbound, as before.
        repositoryId: body.repositoryId,
        projectId: body.projectId,
      },
    );
    return { success: true, data: session };
  }

  /**
   * PUT /api/sessions/cli-sync
   * CLI 会话同步上报（2.7）：仅当用户对该本地会话显式开启同步时 CLI
   * 才调用；白名单快照（消息文本 + 工具名/成败），凭据形状文本在
   * 入库前脱敏。开启后会话进入统一列表（只读）。
   */
  @Put('cli-sync')
  async syncCliSession(@Body() body: unknown, @Req() req: any) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const data = await this.cliSyncService.syncSession(
      userId,
      CliSyncService.parseSnapshot(body),
    );
    return { success: true, data };
  }

  /**
   * DELETE /api/sessions/cli-sync/:cliSessionId
   * 关闭同步（幂等）：移除统一列表可见性并删除已同步消息副本；
   * 本地记录不受影响，再次开启全量重传。
   */
  @Delete('cli-sync/:cliSessionId')
  @HttpCode(HttpStatus.OK)
  async disableCliSync(
    @Param('cliSessionId') cliSessionId: string,
    @Req() req: any,
  ) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const data = await this.cliSyncService.disableSync(
      userId,
      CliSyncService.parseCliSessionId(cliSessionId),
    );
    return { success: true, data };
  }

  /**
   * GET /api/sessions/search?q=&spaceId=all
   * 标题+正文搜索（docs/specs/session-reliability.md）：主会话、含已归档（status 标识），
   * 结果带命中片段；侧聊永不进入。
   */
  @Get('search')
  async searchSessions(
    @Req() req: any,
    @Query('q') q?: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    if (!q?.trim() || q.trim().length > 200) {
      throw new BadRequestException('Invalid search query');
    }
    const data = await this.sessionService.searchSessions(
      userId,
      q,
      spaceId ?? 'all',
    );
    return { success: true, data };
  }

  /**
   * GET /api/sessions/:id/export
   * 单会话 Markdown 导出（docs/specs/session-reliability.md），与本机会话同一形态。
   */
  @Get(':id/export')
  async exportSession(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const data = await this.sessionService.exportSession(id, userId);
    return { success: true, data };
  }

  @Post(':id/fork')
  async forkSession(@Param('id') id: string, @Req() req: any, @Body('messageId') messageId?: unknown) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    if (messageId !== undefined && (typeof messageId !== 'string' || !messageId.trim() || messageId.length > 200)) {
      throw new BadRequestException('Invalid fork message ID.');
    }
    const data = await this.sessionService.forkSession(id, userId, messageId);
    return { success: true, data };
  }

  /**
   * PUT /api/sessions/:id/workspace-binding
   * 绑定或换仓（整体替换，幂等）：
   * {environment:'cloud', repositoryId, branch?} |
   * {environment:'local', workspaceId, branch?}
   */
  @Put(':id/workspace-binding')
  async bindWorkspace(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: any,
  ) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const data = await this.workspaceBindingService.bind(userId, id, body);
    return { success: true, data };
  }

  /**
   * DELETE /api/sessions/:id/workspace-binding
   * 解绑（幂等，未绑定也 200）；scene 按 escalation 审计派生。
   */
  @Delete(':id/workspace-binding')
  @HttpCode(HttpStatus.OK)
  async unbindWorkspace(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const data = await this.workspaceBindingService.unbind(userId, id);
    return { success: true, data };
  }

  /**
   * GET /api/sessions/:id/side-chats
   * 本主会话的侧边聊天列表（摘要，不含消息体）；刷新/重开恢复入口。
   */
  @Get(':id/side-chats')
  async listSideChats(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const data = await this.sessionService.listSideChats(id, userId);
    return { success: true, data };
  }

  /**
   * POST /api/sessions/:id/side-chats
   * 首条提问发送时建落盘侧聊会话，归属挂本主会话；空草稿不建行。
   */
  @Post(':id/side-chats')
  @HttpCode(HttpStatus.CREATED)
  async createSideChat(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    if (body?.title !== undefined
        && (typeof body.title !== 'string' || !body.title.trim()
          || body.title.length > 200)) {
      throw new BadRequestException('Invalid side chat title');
    }
    const data = await this.sessionService.createSideChat(id, userId, {
      title: body?.title,
    });
    return { success: true, data };
  }

  @Get(':id/project-choices')
  async getProjectChoices(@Param('id') id: string, @Req() req: any) {
    const data = await this.sessionService.getProjectChoices(id, req.user?.dbId);
    return { success: true, data };
  }

  /**
   * GET /api/sessions/:id/messages
   * 查询会话的完整消息列表（Server-First 刷新恢复的核心接口）
   */
  @Get(':id/messages')
  async getMessages(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    const messages = await this.sessionService.getMessages(id, userId);
    return { success: true, data: messages };
  }

  /**
   * GET /api/sessions/:id
   * 查询会话元数据（不含消息体）
   */
  @Get(':id')
  async getSessionById(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    const session = await this.sessionService.getSessionById(id, userId);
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
    // 权限档白名单（#2）：只收 manual/auto/bypass，会话内切换 PATCH 回写本列。
    if (body.permissionMode !== undefined &&
        body.permissionMode !== 'manual' && body.permissionMode !== 'auto' &&
        body.permissionMode !== 'bypass') {
      throw new BadRequestException(
        `Invalid permission mode: ${body.permissionMode}`,
      );
    }
    if (body.memoryEnabled !== undefined && body.memoryEnabled !== null &&
        typeof body.memoryEnabled !== 'boolean') {
      throw new BadRequestException('Invalid memoryEnabled');
    }
    const session = await this.sessionService.updateSession(id, userId, {
      title: body.title,
      status: body.status,
      pinned: body.pinned,
      projectId: body.projectId,
      permissionMode: body.permissionMode,
      memoryEnabled: body.memoryEnabled,
    });
    return { success: true, data: session };
  }

  /**
   * DELETE /api/sessions/:id/messages
   * 清空会话消息但保留会话与归属（侧聊 /clear）。
   */
  @Delete(':id/messages')
  @HttpCode(HttpStatus.OK)
  async clearMessages(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    await this.sessionService.clearMessages(id, userId);
    return { success: true };
  }

  @Delete('all')
  @HttpCode(HttpStatus.OK)
  async deleteAllSessions(@Req() req: any) {
    const userId = req.user?.dbId;
    await this.sessionService.deleteAllSessions(userId);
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
    await this.sessionService.deleteSession(id, userId);
    return { success: true };
  }
}
