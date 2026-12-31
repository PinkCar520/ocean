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
 * Connectors are global configuration
 * (docs/specs/settings-configuration.md §2): every route
 * requires sign-in, administrators write and trigger health/sync,
 * other signed-in users get a redacted read-only list. Nothing
 * here is public: the list carries endpoints and launch commands,
 * and health/sync spawn processes and call out to endpoints.
 */
@Controller('api/mcp-servers')
export class MCPServerController {
  constructor(
    private readonly mcpServerService: MCPServerService,
    @Optional() @Inject('PRISMA_CLIENT')
    private readonly prisma: PrismaClient | null,
  ) {}

  @Get()
  async getServers(@Req() request: any) {
    const canWrite = await isAdministrator(request.user, this.prisma);
    const servers = await this.mcpServerService.getServers(
      undefined,
      { redact: !canWrite },
    );
    return { success: true, canWrite, data: servers };
  }

  @Get(':id')
  async getServer(@Req() request: any, @Param('id') id: string) {
    const canWrite = await isAdministrator(request.user, this.prisma);
    const server = await this.mcpServerService.getServerById(id, {
      redact: !canWrite,
    });
    return { success: true, canWrite, data: server };
  }

  @Get(':id/health')
  async checkHealth(@Req() request: any, @Param('id') id: string) {
    await requireAdministrator(request.user, this.prisma);
    const result = await this.mcpServerService.checkHealth(
      id,
      request.user?.dbId,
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
    await requireAdministrator(request.user, this.prisma);
    const server = await this.mcpServerService.createServer(body);
    return { success: true, data: server };
  }

  @Put(':id')
  async updateServer(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: UpdateMCPServerDto,
  ) {
    await requireAdministrator(request.user, this.prisma);
    const server = await this.mcpServerService.updateServer(id, body);
    return { success: true, data: server };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deleteServer(@Req() request: any, @Param('id') id: string) {
    await requireAdministrator(request.user, this.prisma);
    await this.mcpServerService.deleteServer(id);
    return { success: true };
  }
}
