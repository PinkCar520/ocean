import { Controller, Get, Post, Body, Param, Query, Req } from '@nestjs/common';
import { CodeService } from './code.service';

/**
 * CodeController —— Phase 6 6c：Code 投影 API（仓库 / Diff / Review）。
 * 仓库/终端端点要求 Code Space（id='code'）Membership；diff 审阅按
 * 仓库所在 space 的成员资格校验（与 cloud 绑定口径一致，见 service）。
 */
@Controller('api/code')
export class CodeController {
  constructor(private readonly codeService: CodeService) {}

  private userId(req: any): string {
    return req.user?.dbId ?? req.user?.id;
  }

  @Get('overview')
  async overview(@Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return { success: true, data: await this.codeService.overview(userId) };
  }

  @Get('repositories')
  async listRepositories(@Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.codeService.listRepositories(userId),
    };
  }

  @Post('repositories')
  async createRepository(@Body() body: any, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    const repo = await this.codeService.createRepository(userId, {
      name: body.name,
      url: body.url,
      path: body.path,
      defaultBranch: body.defaultBranch,
      description: body.description,
      provider: body.provider,
    });
    return { success: true, data: repo };
  }

  @Get('repositories/:id/diffs')
  async listDiffs(@Param('id') id: string, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.codeService.listDiffs(userId, id),
    };
  }

  @Get('terminals')
  async listTerminals(@Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.codeService.listTerminals(userId),
    };
  }

  @Post('terminals')
  async createTerminal(@Body() body: any, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.codeService.createTerminal(userId, {
        title: body.title,
        cwd: body.cwd,
        repositoryId: body.repositoryId,
      }),
    };
  }

  @Get('terminals/:id')
  async getTerminal(@Param('id') id: string, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.codeService.getTerminal(userId, id),
    };
  }

  @Post('terminals/:id/commands')
  async recordCommand(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.codeService.recordCommand(userId, id, {
        input: body.input,
        output: body.output,
        exitCode: body.exitCode,
        durationMs: body.durationMs,
      }),
    };
  }

  /** 会话绑定云端仓库文件树（只读，A7）；path 为仓库相对目录，空=根。 */
  @Get('sessions/:sessionId/files')
  async listBoundFiles(
    @Param('sessionId') sessionId: string,
    @Query('path') path: string | undefined,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    const data = await this.codeService.listBoundFiles(
      userId, sessionId, typeof path === 'string' ? path : '',
    );
    if ('error' in data) return { success: false, error: data.error };
    return { success: true, data };
  }

  /** 会话绑定云端仓库文件预览（只读，A7）。 */
  @Get('sessions/:sessionId/file')
  async readBoundFile(
    @Param('sessionId') sessionId: string,
    @Query('path') path: string | undefined,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    if (typeof path !== 'string' || !path) {
      return { success: false, error: { code: 'INVALID_PATH', message: 'path is required' } };
    }
    const data = await this.codeService.readBoundFile(userId, sessionId, path);
    if ('error' in data) return { success: false, error: data.error };
    return { success: true, data };
  }

  /** 草稿选仓文件树（只读）：会话未创建时按仓库 id 读，branch 为草稿所选分支。 */
  @Get('repositories/:id/files')
  async listDraftRepositoryFiles(
    @Param('id') id: string,
    @Query('path') path: string | undefined,
    @Query('branch') branch: string | undefined,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    const data = await this.codeService.listDraftRepositoryFiles(
      userId, id,
      typeof branch === 'string' && branch ? branch : undefined,
      typeof path === 'string' ? path : '',
    );
    if ('error' in data) return { success: false, error: data.error };
    return { success: true, data };
  }

  /** 草稿选仓文件预览（只读）。 */
  @Get('repositories/:id/file')
  async readDraftRepositoryFile(
    @Param('id') id: string,
    @Query('path') path: string | undefined,
    @Query('branch') branch: string | undefined,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    if (typeof path !== 'string' || !path) {
      return { success: false, error: { code: 'INVALID_PATH', message: 'path is required' } };
    }
    const data = await this.codeService.readDraftRepositoryFile(
      userId, id,
      typeof branch === 'string' && branch ? branch : undefined,
      path,
    );
    if ('error' in data) return { success: false, error: data.error };
    return { success: true, data };
  }

  private fileSearchRequest(query: Record<string, unknown>) {
    const q = typeof query.q === 'string' ? query.q : '';
    if (q.length > 256) return null;
    return {
      query: q,
      respectIgnore: query.respectIgnore !== '0',
      showDotFiles: query.showDotFiles !== '0',
    };
  }

  /** 会话绑定云端仓库 Files 搜索（只读）：全量遍历只返命中。 */
  @Get('sessions/:sessionId/files/search')
  async searchBoundFiles(
    @Param('sessionId') sessionId: string,
    @Query() query: Record<string, unknown>,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    const request = this.fileSearchRequest(query);
    if (!request) {
      return { success: false, error: { code: 'INVALID_QUERY', message: 'q is too long' } };
    }
    const controller = new AbortController();
    req.on?.('close', () => controller.abort());
    const data = await this.codeService.searchBoundFiles(
      userId, sessionId, request, controller.signal,
    );
    if ('error' in data) return { success: false, error: data.error };
    return { success: true, data };
  }

  /** 草稿选仓 Files 搜索（只读）：同上，branch 为草稿所选分支。 */
  @Get('repositories/:id/files/search')
  async searchDraftRepositoryFiles(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    const request = this.fileSearchRequest(query);
    if (!request) {
      return { success: false, error: { code: 'INVALID_QUERY', message: 'q is too long' } };
    }
    const branch = typeof query.branch === 'string' && query.branch
      ? query.branch : undefined;
    const controller = new AbortController();
    req.on?.('close', () => controller.abort());
    const data = await this.codeService.searchDraftRepositoryFiles(
      userId, id, branch, request, controller.signal,
    );
    if ('error' in data) return { success: false, error: data.error };
    return { success: true, data };
  }

  /** Changes 页签云端面：working-tree 明示共享 checkout 不可用，
   *  branch 为绑定分支对 base branch 对比。 */
  @Get('sessions/:sessionId/changes')
  async listBoundChanges(
    @Param('sessionId') sessionId: string,
    @Query('scope') scope: string | undefined,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    if (scope !== 'working-tree' && scope !== 'branch') {
      return { success: false, error: { code: 'INVALID_SCOPE', message: 'scope must be working-tree or branch' } };
    }
    const data = await this.codeService.listBoundChanges(
      userId, sessionId, scope,
    );
    if ('error' in data) return { success: false, error: data.error };
    return { success: true, data };
  }

  @Get('repositories/:id/changes')
  async listDraftRepositoryChanges(
    @Param('id') id: string,
    @Query('scope') scope: string | undefined,
    @Query('branch') branch: string | undefined,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    if (scope !== 'working-tree' && scope !== 'branch') {
      return { success: false, error: { code: 'INVALID_SCOPE', message: 'scope must be working-tree or branch' } };
    }
    const data = await this.codeService.listDraftRepositoryChanges(
      userId, id,
      typeof branch === 'string' && branch ? branch : undefined,
      scope,
    );
    if ('error' in data) return { success: false, error: data.error };
    return { success: true, data };
  }

  /** 云端撤销单文件：共享只读 checkout，明示不可用。 */
  @Post('sessions/:sessionId/changes/revert')
  async revertBoundChange(
    @Param('sessionId') sessionId: string,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    const data = await this.codeService.revertBoundChange(userId, sessionId);
    return { success: false, error: data.error };
  }

  @Post('diffs/:id/reviews')
  async decideReview(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    const statuses = ['pending', 'approved', 'changes_requested', 'rejected'];
    if (!statuses.includes(body?.status)) {
      return { success: false, error: 'INVALID_REVIEW_STATUS' };
    }
    const review = await this.codeService.decideReview(userId, id, {
      status: body.status,
      comment: typeof body.comment === 'string' ? body.comment : undefined,
    });
    return { success: true, data: review };
  }
}
