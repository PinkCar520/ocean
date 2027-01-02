import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import {
  MCPServerService,
  CreateMCPServerDto,
  UpdateMCPServerDto,
} from './mcp-server.service';
import {
  isAdministrator,
  requireAdministrator,
} from '../auth/admin';

/**
 * Custom servers are per-user self-service: every signed-in user
 * creates and manages their own, isolated from other users.
 * Deployment-global rows (ownerId null, from config sync) stay
 * administrator-managed and read-only for everyone else; config
 * sync and bulk health checks remain administrator-only because
 * they act on deployment configuration, not a user's own entries.
 * Nothing here is public.
 */
@Controller('api/mcp-servers')
export class MCPServerController {
  constructor(
    private readonly mcpServerService: MCPServerService,
    @Optional() @Inject('PRISMA_CLIENT')
    private readonly prisma: PrismaClient | null,
  ) {}

  private async actor(request: any) {
    const userId = request.user?.dbId;
    if (typeof userId !== 'string' || !userId) {
      throw new UnauthorizedException();
    }
    return {
      userId,
      isAdmin: await isAdministrator(request.user, this.prisma),
    };
  }

  @Get()
  async getServers(@Req() request: any) {
    const actor = await this.actor(request);
    const servers = await this.mcpServerService.getServers(
      undefined,
      { actor },
    );
    return { success: true, canWrite: true, canSync: actor.isAdmin, data: servers };
  }

  @Get(':id')
  async getServer(@Req() request: any, @Param('id') id: string) {
    const actor = await this.actor(request);
    const server = await this.mcpServerService.getServerById(id, { actor });
    return { success: true, canWrite: true, canSync: actor.isAdmin, data: server };
  }

  @Get(':id/health')
  async checkHealth(@Req() request: any, @Param('id') id: string) {
    const actor = await this.actor(request);
    const result = await this.mcpServerService.checkHealth(
      id,
      actor.userId,
      actor,
    );
    return { success: true, data: result };
  }

  @Post('health/all')
  async checkAllHealth(@Req() request: any) {
    await requireAdministrator(request.user, this.prisma);
    const statuses = await this.mcpServerService.checkAllServers(
      request.user?.dbId,
    );
    return { success: true, data: statuses };
  }

  @Post('sync')
  async syncFromConfig(@Req() request: any) {
    await requireAdministrator(request.user, this.prisma);
    const result = await this.mcpServerService.syncFromConfig();
    return { success: true, data: result };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createServer(@Req() request: any, @Body() body: CreateMCPServerDto) {
    const actor = await this.actor(request);
    const server = await this.mcpServerService.createServer(body, actor.userId);
    return { success: true, data: server };
  }

  @Put(':id')
  async updateServer(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: UpdateMCPServerDto,
  ) {
    const actor = await this.actor(request);
    const server = await this.mcpServerService.updateServer(id, body, actor);
    return { success: true, data: server };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deleteServer(@Req() request: any, @Param('id') id: string) {
    const actor = await this.actor(request);
    await this.mcpServerService.deleteServer(id, actor);
    return { success: true };
  }
}
