import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  ForbiddenException,
} from '@nestjs/common';
import { WorkspaceService } from './workspace.service';
import { OrganizationRoute } from '../auth/sso.guard';

interface UpdateWorkspaceBody {
  expectedRevision: number;
  configuration: unknown;
}

@Controller('api/workspaces')
@OrganizationRoute()
export class WorkspaceController {
  constructor(private readonly workspaces: WorkspaceService) {}

  @Get()
  async list(@Req() req: any, @Query('organizationId', new ParseUUIDPipe({ optional: true })) organizationId?: string) {
    const userId = req.user?.dbId ?? req.user?.id;
    if (!userId) return { success: false, error: 'Unauthorized' };
    return { success: true, data: await this.workspaces.list(userId, this.scope(req, organizationId)) };
  }

  @Post()
  async create(@Body() body: unknown, @Req() req: any, @Query('organizationId', new ParseUUIDPipe({ optional: true })) organizationId?: string) {
    const userId = req.user?.dbId ?? req.user?.id;
    if (!userId) return { success: false, error: 'Unauthorized' };
    return { success: true, data: await this.workspaces.create(userId, body, this.scope(req, organizationId)) };
  }

  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateWorkspaceBody,
    @Req() req: any,
    @Query('organizationId', new ParseUUIDPipe({ optional: true })) organizationId?: string,
  ) {
    const userId = req.user?.dbId ?? req.user?.id;
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.workspaces.update(
        userId,
        id,
        body.expectedRevision,
        body.configuration,
        this.scope(req, organizationId),
      ),
    };
  }

  @Delete(':id')
  async archive(@Param('id') id: string, @Req() req: any, @Query('organizationId', new ParseUUIDPipe({ optional: true })) organizationId?: string) {
    const userId = req.user?.dbId ?? req.user?.id;
    if (!userId) return { success: false, error: 'Unauthorized' };
    return { success: true, data: await this.workspaces.archive(userId, id, this.scope(req, organizationId)) };
  }

  private scope(req: { user?: { organizationId?: string } }, organizationId?: string) {
    if (organizationId && organizationId !== req.user?.organizationId) {
      throw new ForbiddenException('Workspace organization differs from the authenticated organization.');
    }
    return req.user?.organizationId ?? null;
  }
}
