import {
  Injectable,
  Inject,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { SpaceService } from '../space/space.service';
import {
  MemoryRejectedError,
  forgetMemory,
  listMemories,
  memoryGloballyEnabled,
  resetMemories,
  saveMemory,
  setMemoryGloballyEnabled,
  updateMemory,
} from './memory-store';

export interface CreateMemoryDto {
  content: string;
  tags?: string[];
  type?: 'note' | 'reminder' | 'preference' | 'diary';
}

/**
 * LifeService —— Life 投影（个人记忆 / 隐私）。
 * 数据归属用户专属 Life Space（life-<userId>），仅本人可读写；
 * 记忆读写统一走 memory-store（管理 API / memory 工具 / 注入同一层）。
 */
@Injectable()
export class LifeService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly spaceService: SpaceService,
  ) {}

  private spaceIdFor(userId: string): string {
    return SpaceService.lifeSpaceIdFor(userId);
  }

  private async guard(userId: string) {
    const spaceId = this.spaceIdFor(userId);
    // 幂等创建本人 Life Space + owner membership
    await this.spaceService.ensureLifeSpace(userId);
    await this.spaceService.requireAccessibleSpace(userId, spaceId);
    return spaceId;
  }

  private rethrow(error: unknown): never {
    if (error instanceof MemoryRejectedError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }

  /** 记忆列表（按时间倒序）。 */
  async listMemories(userId: string) {
    await this.guard(userId);
    return listMemories(this.prisma, userId);
  }

  /** 新建个人记忆（敏感类拒绝，与工具写回同口径）。 */
  async createMemory(userId: string, dto: CreateMemoryDto) {
    await this.guard(userId);
    try {
      const { memory } = await saveMemory(this.prisma, userId, dto);
      return memory;
    } catch (error) {
      this.rethrow(error);
    }
  }

  /** 编辑记忆（管理 UI）。 */
  async updateMemory(userId: string, memoryId: string, dto: Partial<CreateMemoryDto>) {
    await this.guard(userId);
    try {
      const updated = await updateMemory(this.prisma, userId, memoryId, dto);
      if (!updated) throw new NotFoundException(`Memory ${memoryId} not found`);
      return updated;
    } catch (error) {
      this.rethrow(error);
    }
  }

  /** 删除记忆（仅本人 Life Space 内）。 */
  async deleteMemory(userId: string, memoryId: string) {
    await this.guard(userId);
    const { deleted } = await forgetMemory(this.prisma, userId, { id: memoryId });
    if (!deleted) throw new NotFoundException(`Memory ${memoryId} not found`);
    return { deleted: true };
  }

  /** 重置：删除全部记忆（全局开关状态不变）。 */
  async resetMemories(userId: string) {
    await this.guard(userId);
    return resetMemories(this.prisma, userId);
  }

  /** 全局开关：关 = 不读不写、存量保留。 */
  async memorySettings(userId: string) {
    return { memoryEnabled: await memoryGloballyEnabled(this.prisma, userId) };
  }

  async setMemorySettings(userId: string, memoryEnabled: boolean) {
    return {
      memoryEnabled: await setMemoryGloballyEnabled(
        this.prisma,
        userId,
        memoryEnabled,
      ),
    };
  }

  /** 隐私概览：本人 Life Space 的授权（ContextGrant）与策略（PolicySet）。 */
  async privacyOverview(userId: string) {
    const spaceId = await this.guard(userId);
    const [grants, policies] = await Promise.all([
      this.prisma.contextGrant.findMany({
        where: { fromSpaceId: spaceId, revokedAt: null },
        select: {
          id: true,
          toSpaceId: true,
          toSpace: { select: { id: true, name: true, slug: true } },
          scope: true,
          purpose: true,
          createdAt: true,
          expiresAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.policySet.findMany({
        where: { spaceId },
        select: { key: true, rules: true },
        orderBy: { key: 'asc' },
      }),
    ]);
    return { grants, policies };
  }
}
