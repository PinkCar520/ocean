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
  approveMemory,
  forgetMemory,
  listMemories,
  memoryGloballyEnabled,
  memorySettings,
  resetMemories,
  saveMemory,
  setMemorySettings,
  updateMemory,
} from './memory-store';

export interface CreateMemoryDto {
  content: string;
  tags?: string[];
  type?: 'note' | 'reminder' | 'preference' | 'diary';
  visibility?: 'life' | 'work';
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

  /** 新建记忆（本人手动录入即明确授权；暂停时裁决拒绝，与工具写回同口径）。 */
  async createMemory(userId: string, dto: CreateMemoryDto) {
    await this.guard(userId);
    try {
      const { memory } = await saveMemory(this.prisma, userId, {
        ...dto,
        source: 'chat',
        domain: 'chat',
        explicitUserRequest: true,
      });
      return memory;
    } catch (error) {
      this.rethrow(error);
    }
  }

  /**
   * 暂停口径（docs/specs/memory.md）：管理面列表/删除/重置始终可用
   * （本人查看与清理存量），新建/编辑/批准在暂停时拒绝——暂停
   * 即不读不写（模型与设备面），本人要写入先恢复开关。
   */
  private async requireMemoryEnabled(userId: string) {
    if (!(await memoryGloballyEnabled(this.prisma, userId))) {
      throw new BadRequestException(
        'Memory is paused in settings; turn it back on before adding, editing or approving memories.',
      );
    }
  }

  /** 批准待确认候选（裁决 ask 的落点，批准后才参与召回/检索）。 */
  async approveMemory(userId: string, memoryId: string) {
    await this.guard(userId);
    await this.requireMemoryEnabled(userId);
    const approved = await approveMemory(this.prisma, userId, memoryId);
    if (!approved) throw new NotFoundException(`Memory ${memoryId} not found`);
    return approved;
  }

  /** 编辑记忆（管理 UI）。 */
  async updateMemory(userId: string, memoryId: string, dto: Partial<CreateMemoryDto>) {
    await this.guard(userId);
    await this.requireMemoryEnabled(userId);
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

  /** 记忆开关：全局关 = 不读不写、存量保留；敏感主题默认关。 */
  async memorySettings(userId: string) {
    return memorySettings(this.prisma, userId);
  }

  async setMemorySettings(
    userId: string,
    patch: { memoryEnabled?: boolean; memorySensitiveTopicsEnabled?: boolean },
  ) {
    return setMemorySettings(this.prisma, userId, patch);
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
