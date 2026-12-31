import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Inject,
  NotFoundException,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { SpaceService } from '../space/space.service';

/**
 * 知识项目 CRUD（Phase 5：强制 Space 范围）。
 * 客户端当前无 Space 概念，默认解析到 Work Space；
 * 查询与写入均限定 spaceId，避免跨 Space 读到其他数据。
 */
@Controller('api/knowledge-projects')
export class KnowledgeProjectController {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly spaceService: SpaceService,
  ) {}

  @Get()
  async findAll() {
    const spaceId = SpaceService.DEFAULT_WORK_SPACE_ID;
    const projects = await this.prisma.knowledgeProject.findMany({
      where: { spaceId },
      include: {
        _count: {
          select: { documents: true },
        },
      },
      // Pinned projects first (settings-configuration spec §3).
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
    });
    return { success: true, data: projects };
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    const project = await this.prisma.knowledgeProject.findFirst({
      where: { id, spaceId: SpaceService.DEFAULT_WORK_SPACE_ID },
      include: {
        _count: {
          select: { documents: true },
        },
      },
    });
    if (!project) throw new NotFoundException('Project not found');
    return { success: true, data: project };
  }

  @Post()
  async create(
    @Body()
    data: {
      name: string;
      category: string;
      description?: string;
      iconUrl?: string;
      color?: string;
    },
  ) {
    const name = typeof data?.name === 'string' ? data.name.trim() : '';
    if (!name || name.length > 200) {
      throw new BadRequestException('Project name must not be empty.');
    }
    // Whitelist: organisation fields (pinned/archived/worktree) are
    // set through PATCH only, never mass-assigned at creation.
    const project = await this.prisma.knowledgeProject.create({
      data: {
        name,
        category:
          typeof data.category === 'string' && data.category
            ? data.category
            : 'general',
        description:
          typeof data.description === 'string' ? data.description : null,
        iconUrl: typeof data.iconUrl === 'string' ? data.iconUrl : null,
        color: typeof data.color === 'string' ? data.color : null,
        spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
      },
    });
    return { success: true, data: project };
  }

  /**
   * Project organisation (settings-configuration spec §3): rename,
   * pin/unpin, archive/restore, and recording a permanent worktree
   * created on the desktop. Only named fields change; unknown
   * fields are ignored rather than stored.
   */
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body()
    data: {
      name?: string;
      pinned?: boolean;
      archived?: boolean;
      worktreePath?: string | null;
      worktreeBranch?: string | null;
    },
  ) {
    const existing = await this.prisma.knowledgeProject.findFirst({
      where: { id, spaceId: SpaceService.DEFAULT_WORK_SPACE_ID },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Project not found');

    const patch: Record<string, unknown> = {};
    if (data.name !== undefined) {
      const name = data.name.trim();
      if (!name || name.length > 200) {
        throw new BadRequestException('Project name must not be empty.');
      }
      patch.name = name;
    }
    if (data.pinned !== undefined) {
      if (typeof data.pinned !== 'boolean') {
        throw new BadRequestException('pinned must be a boolean.');
      }
      patch.pinned = data.pinned;
    }
    if (data.archived !== undefined) {
      if (typeof data.archived !== 'boolean') {
        throw new BadRequestException('archived must be a boolean.');
      }
      patch.archivedAt = data.archived ? new Date() : null;
    }
    for (const field of ['worktreePath', 'worktreeBranch'] as const) {
      if (data[field] !== undefined) {
        const value = data[field];
        if (
          value !== null &&
          (typeof value !== 'string' || !value || value.length > 4096)
        ) {
          throw new BadRequestException(`${field} is invalid.`);
        }
        patch[field] = value;
      }
    }
    if (
      (patch.worktreePath === null) !== (patch.worktreeBranch === null) &&
      patch.worktreePath !== undefined &&
      patch.worktreeBranch !== undefined
    ) {
      throw new BadRequestException(
        'worktreePath and worktreeBranch must be set or cleared together.',
      );
    }
    if (Object.keys(patch).length === 0) {
      throw new BadRequestException('No project fields to update.');
    }
    const project = await this.prisma.knowledgeProject.update({
      where: { id },
      data: patch,
      include: { _count: { select: { documents: true } } },
    });
    return { success: true, data: project };
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    const result = await this.prisma.knowledgeProject.deleteMany({
      where: { id, spaceId: SpaceService.DEFAULT_WORK_SPACE_ID },
    });
    if (result.count === 0) throw new NotFoundException('Project not found');
    return { success: true };
  }
}
