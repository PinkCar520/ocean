import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Attachment, PrismaClient } from '@prisma/client';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_USER_ATTACHMENT_BYTES,
  attachmentContentUrl,
  isAttachmentId,
} from './attachment-policy';

export interface NormalizedAttachmentRef {
  id: string;
  name: string;
  contentType: string;
  url: string;
}

export function toAttachmentRef(record: Pick<Attachment, 'id' | 'originalName' | 'contentType'>): NormalizedAttachmentRef {
  return {
    id: record.id,
    name: record.originalName,
    contentType: record.contentType,
    url: attachmentContentUrl(record.id),
  };
}

/**
 * The attachment record is the single authorization layer: upload
 * binds owner + space (+ origin session/workspace), and every later
 * use — message reference, preview/download, model inline — checks
 * owner + space membership against the record, and message/model
 * use additionally checks workspace: a workspace-bound attachment
 * only resolves in that workspace, while an unbound one (life /
 * unbound-session upload, workspaceId null) resolves anywhere in
 * the space and is stamped with the workspace on first bound claim.
 * A miss and another
 * user's attachment are indistinguishable (404), and there is no
 * share record for attachments today, so conversation sharing does
 * not grant attachment access (share snapshots carry text only).
 */
@Injectable()
export class AttachmentService {
  constructor(@Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient) {}

  /**
   * Register an uploaded file under its owner, enforcing the per-user
   * total quota. The advisory lock serializes concurrent uploads by
   * the same user so the quota cannot be raced past.
   */
  async registerUpload(input: {
    id: string;
    ownerUserId: string;
    spaceId: string;
    sessionId?: string | null;
    workspaceId?: string | null;
    originalName: string;
    contentType: string;
    declaredContentType: string;
    sizeBytes: number;
    storageKey: string;
  }): Promise<Attachment> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`attachment-quota:${input.ownerUserId}`}))`;
      const aggregate = await tx.attachment.aggregate({
        where: { ownerUserId: input.ownerUserId },
        _sum: { sizeBytes: true },
      });
      const used = aggregate._sum.sizeBytes ?? 0;
      if (used + input.sizeBytes > MAX_USER_ATTACHMENT_BYTES) {
        throw new HttpException(
          `Attachment storage quota exceeded (${MAX_USER_ATTACHMENT_BYTES} bytes per user)`,
          HttpStatus.PAYLOAD_TOO_LARGE,
        );
      }
      return tx.attachment.create({ data: input });
    });
  }

  /**
   * Validate client-supplied refs for one outgoing message and return
   * server-normalized refs (name/type from the record, never from the
   * client). Every ref must belong to the caller in the message's
   * space; anything else is a 404. Origin session/workspace are
   * stamped on first claim.
   */
  async claimForMessage(input: {
    ownerUserId: string;
    spaceId: string;
    sessionId?: string | null;
    workspaceId?: string | null;
    refs: readonly unknown[];
  }): Promise<NormalizedAttachmentRef[]> {
    if (input.refs.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new BadRequestException(
        `At most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments per message`,
      );
    }
    const ids = input.refs.map((ref) =>
      ref && typeof ref === 'object' ? (ref as { id?: unknown }).id : undefined);
    if (ids.some((id) => !isAttachmentId(id))) {
      throw new NotFoundException('Attachment not found');
    }
    await this.requireMembership(input.spaceId, input.ownerUserId);
    const found = await this.prisma.attachment.findMany({
      where: {
        id: { in: ids as string[] },
        ownerUserId: input.ownerUserId,
        spaceId: input.spaceId,
      },
    });
    const records = found.filter((record) =>
      workspaceMatches(record.workspaceId, input.workspaceId));
    const byId = new Map(records.map((record) => [record.id, record]));
    const ordered = (ids as string[]).map((id) => byId.get(id));
    if (ordered.some((record) => !record)) {
      throw new NotFoundException('Attachment not found');
    }
    const total = ordered.reduce((sum, record) => sum + record!.sizeBytes, 0);
    if (total > MAX_MESSAGE_ATTACHMENT_BYTES) {
      throw new HttpException(
        `Attachments exceed the ${MAX_MESSAGE_ATTACHMENT_BYTES}-byte per-message limit`,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }
    if (input.sessionId) {
      await this.prisma.attachment.updateMany({
        where: {
          id: { in: ids as string[] },
          ownerUserId: input.ownerUserId,
          sessionId: null,
        },
        data: { sessionId: input.sessionId },
      });
    }
    // First bound claim stamps the workspace, binding the attachment
    // to it from then on (upload from a bound session stamps earlier).
    if (input.workspaceId) {
      await this.prisma.attachment.updateMany({
        where: {
          id: { in: ids as string[] },
          ownerUserId: input.ownerUserId,
          workspaceId: null,
        },
        data: { workspaceId: input.workspaceId },
      });
    }
    return ordered.map((record) => toAttachmentRef(record!));
  }

  /**
   * Owner + space-membership check for preview/download. Losing space
   * membership loses attachment access even for the owner.
   */
  async getOwnedForDownload(id: string, ownerUserId: string): Promise<Attachment> {
    if (!isAttachmentId(id)) throw new NotFoundException('Attachment not found');
    const record = await this.prisma.attachment.findFirst({
      where: { id, ownerUserId },
    });
    if (!record) throw new NotFoundException('Attachment not found');
    await this.requireMembership(record.spaceId, ownerUserId);
    return record;
  }

  /**
   * Worker-side load for model inlining: only records owned by the
   * Run's user in the Run's space resolve; anything else (foreign,
   * legacy, deleted) is simply absent and degrades to a note.
   */
  async loadOwnedRecords(
    ids: readonly string[],
    ownerUserId: string,
    spaceId: string,
    workspaceId?: string | null,
  ): Promise<Map<string, Attachment>> {
    const unique = [...new Set(ids.filter(isAttachmentId))];
    if (!unique.length || !ownerUserId || !this.prisma.attachment?.findMany) return new Map();
    // Membership revoked after claim: bytes stop reaching the model,
    // same as download. Fail closed if membership cannot be checked.
    try {
      await this.requireMembership(spaceId, ownerUserId);
    } catch {
      return new Map();
    }
    const records = await this.prisma.attachment.findMany({
      where: { id: { in: unique }, ownerUserId, spaceId },
    });
    return new Map(records
      .filter((record) => workspaceMatches(record.workspaceId, workspaceId))
      .map((record) => [record.id, record]));
  }

  private async requireMembership(spaceId: string, userId: string): Promise<void> {
    const membership = await this.prisma.membership.findUnique({
      where: { spaceId_userId: { spaceId, userId } },
      select: { id: true, status: true },
    });
    if (!membership || membership.status !== 'active') {
      throw new NotFoundException('Attachment not found');
    }
  }
}

/**
 * Workspace binding check: unbound attachments (workspaceId null —
 * life or unbound-session uploads) resolve in any context of the
 * space; bound ones only in their own workspace.
 */
function workspaceMatches(
  recordWorkspaceId: string | null,
  contextWorkspaceId?: string | null,
): boolean {
  return (recordWorkspaceId ?? null) === null
    || recordWorkspaceId === (contextWorkspaceId ?? null);
}
