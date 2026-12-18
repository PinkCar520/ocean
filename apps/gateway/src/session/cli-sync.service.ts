import {
  BadRequestException,
  Injectable,
  Inject,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  cliSessionIdSchema,
  cliSyncSnapshotSchema,
  scrubCliSyncSnapshot,
  type CliSyncSnapshot,
} from '@ocean/contracts';
import { SpaceService } from '../space/space.service';

export const CLI_SYNC_ACTION = 'cli.session_sync';

/**
 * CliSyncService —— CLI 会话同步（2.7，参照 Anthropic Remote Control 的
 * 显式开启口径）：
 *
 * - 本地 CLI 会话默认不上报、对外不可见，Gateway 里没有它的行。
 * - 用户对单个会话显式开启同步后，CLI 上报白名单快照（消息文本 +
 *   工具名/成败），会话以 channel='cli' 进入统一列表（只读查看，
 *   不在 Web/Desktop 续聊执行）。
 * - 关闭同步：cliSyncEnabled=false、已同步消息副本删除、标题重置，
 *   行保留为不可见墓碑；列表/详情/消息查询一律过滤（SessionService）。
 *   本地记录是源，再次开启全量重传。
 * - space/actor 隔离沿用现有模式：行归属 userId，space 须调用者可访问；
 *   已同步会话的 space 固定，改 space 须先关同步再重新开启。
 * - 审计只记元数据（开关/条数），不记消息文本。
 */
@Injectable()
export class CliSyncService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly spaceService: SpaceService,
  ) {}

  /** Validate + scrub an untrusted request body into a snapshot. */
  static parseSnapshot(body: unknown): CliSyncSnapshot {
    const parsed = cliSyncSnapshotSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid CLI sync snapshot');
    }
    // Defense in depth: the CLI scrubs before upload, scrub again here so
    // a credential shape never reaches storage.
    return scrubCliSyncSnapshot(parsed.data);
  }

  static parseCliSessionId(value: unknown): string {
    const parsed = cliSessionIdSchema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException('Invalid CLI session id');
    }
    return parsed.data;
  }

  async syncSession(userId: string, snapshot: CliSyncSnapshot) {
    const existing = await this.prisma.session.findFirst({
      where: { userId, cliSessionId: snapshot.cliSessionId },
      select: { id: true, spaceId: true },
    });
    const spaceId =
      existing?.spaceId ??
      snapshot.spaceId ??
      SpaceService.DEFAULT_WORK_SPACE_ID;
    if (existing && snapshot.spaceId && snapshot.spaceId !== existing.spaceId) {
      throw new BadRequestException(
        'Synced CLI session space is fixed; disable sync before moving it',
      );
    }
    await this.spaceService.requireAccessibleSpace(userId, spaceId);

    const now = new Date();
    const sessionId = await this.prisma.$transaction(async (tx) => {
      const session = existing
        ? await tx.session.update({
            where: { id: existing.id },
            data: {
              title: snapshot.title,
              channel: 'cli',
              status: 'active',
              cliSyncEnabled: true,
              cliSyncedAt: now,
              updatedAt: now,
            },
            select: { id: true },
          })
        : await tx.session.create({
            data: {
              userId,
              spaceId,
              title: snapshot.title,
              channel: 'cli',
              status: 'active',
              cliSessionId: snapshot.cliSessionId,
              cliSyncEnabled: true,
              cliSyncedAt: now,
            },
            select: { id: true },
          });

      // Snapshot replace: the local transcript is the source of truth, so
      // each sync rewrites the synced copy wholesale (idempotent retry).
      await tx.message.deleteMany({ where: { sessionId: session.id } });
      if (snapshot.messages.length) {
        let parentId: string | null = null;
        const rows = snapshot.messages.map((message, index) => {
          const id = `${session.id}-cli-${index}`;
          const row = {
            id,
            sessionId: session.id,
            parentId,
            role: message.role,
            content: message.content,
            parts: [
              ...(message.content
                ? [{ type: 'text', text: message.content }]
                : []),
              ...(message.toolActivity ?? []).map((activity) => ({
                type: 'tool-invocation',
                toolInvocation: {
                  toolName: activity.toolName,
                  state: activity.ok ? 'result' : 'error',
                },
              })),
            ] as Prisma.InputJsonValue,
            createdAt: new Date(now.getTime() + index),
          };
          parentId = id;
          return row;
        });
        await tx.message.createMany({ data: rows });
      }

      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: CLI_SYNC_ACTION,
          spaceId,
          sessionId: session.id,
          inputJson: {
            enabled: true,
            cliSessionId: snapshot.cliSessionId,
            messageCount: snapshot.messages.length,
          },
          authorization: 'cli-sync-opt-in',
        },
      });
      return session.id;
    });

    return {
      sessionId,
      cliSessionId: snapshot.cliSessionId,
      syncEnabled: true,
      messageCount: snapshot.messages.length,
      syncedAt: now,
    };
  }

  /**
   * Disable sync: remove list visibility and delete the synced message
   * copy. Idempotent — disabling a session that was never synced is a
   * no-op success so the CLI can always converge to "off".
   */
  async disableSync(userId: string, cliSessionId: string) {
    const existing = await this.prisma.session.findFirst({
      where: { userId, cliSessionId },
      select: { id: true, spaceId: true },
    });
    if (!existing) {
      return { cliSessionId, syncEnabled: false, existed: false };
    }
    await this.spaceService.requireAccessibleSpace(userId, existing.spaceId);
    await this.prisma.$transaction(async (tx) => {
      await tx.message.deleteMany({ where: { sessionId: existing.id } });
      await tx.session.update({
        where: { id: existing.id },
        data: {
          title: 'CLI session',
          cliSyncEnabled: false,
          cliSyncedAt: null,
          updatedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: CLI_SYNC_ACTION,
          spaceId: existing.spaceId,
          sessionId: existing.id,
          inputJson: { enabled: false, cliSessionId },
          authorization: 'cli-sync-opt-in',
        },
      });
    });
    return {
      sessionId: existing.id,
      cliSessionId,
      syncEnabled: false,
      existed: true,
    };
  }
}
