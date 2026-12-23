import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  Optional,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { isPermissionSettings } from '@ocean/core';
import { PermissionService, isPermissionMode } from './permission.service';
import { AuditService } from '../audit/audit.service';

const AUTO_POLICY_KEYS = ['acceptEdits', 'dontAsk'];
// Only these user-layer keys may be written through the settings API;
// anything else in a patch is rejected instead of being merged blindly.
const PATCHABLE_KEYS = [
  'mode', 'autoPolicies', 'classifier', 'planning', 'version', 'rules',
  'allow', 'deny', 'ask', 'permissions', 'mcp', 'maxMcpOutputTokens', 'sandbox',
] as const;

interface PermissionRequest {
  user?: { dbId?: string };
}

/**
 * Cloud permission settings API (A4). Every endpoint acts on the caller's
 * own user layer (DB row) only — there is no workspacePath file access and
 * no shared global settings file. GET returns the raw user layer plus the
 * effective (user under managed) projection with rule provenance; POST
 * merges a patch into the caller's row under optimistic concurrency and
 * audits the change in the same transaction.
 */
@Controller('api/permissions')
export class PermissionController {
  constructor(
    private readonly permissionService: PermissionService,
    @Optional() @Inject('PRISMA_CLIENT') private readonly prisma?: PrismaClient,
    @Optional() private readonly audit?: AuditService,
  ) {}

  private userId(req: PermissionRequest, query: Record<string, unknown>): string {
    if (query && Object.hasOwn(query, 'workspacePath')) {
      throw new BadRequestException('workspacePath is not supported: cloud permission settings are per-user.');
    }
    const userId = req?.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    return userId;
  }

  /** GET /api/permissions/settings — own raw user layer + effective view. */
  @Get('settings')
  async getSettings(@Req() req: PermissionRequest, @Query() query: Record<string, unknown>) {
    const userId = this.userId(req, query);
    const snapshot = await this.permissionService.ensureUserPolicy(userId);
    const effective = this.permissionService.loadSettings(userId);
    return {
      user: snapshot.userSettings,
      effective: {
        mode: effective.mode,
        autoPolicies: effective.autoPolicies,
        classifier: effective.classifier ?? null,
        classifierManaged: snapshot.managedSettings.classifier !== undefined,
        planning: effective.planning,
        maxMcpOutputTokens: effective.maxMcpOutputTokens,
        allowManagedPermissionRulesOnly: snapshot.allowManagedPermissionRulesOnly,
        rules: snapshot.rules.map(rule => ({
          action: rule.action,
          pattern: rule.pattern,
          skill: rule.skill,
          comment: rule.comment,
          source: rule.source,
        })),
      },
      version: snapshot.rowVersion,
    };
  }

  /** GET /api/permissions/evaluate?toolName= — evaluate against own policy. */
  @Get('evaluate')
  async evaluateTool(
    @Req() req: PermissionRequest,
    @Query() query: Record<string, unknown>,
  ) {
    const userId = this.userId(req, query);
    const toolName = query.toolName;
    if (typeof toolName !== 'string' || !toolName) {
      throw new BadRequestException('toolName query parameter is required');
    }
    await this.permissionService.ensureUserPolicy(userId);
    const decision = this.permissionService.evaluateToolDecision(userId, toolName, null);
    return {
      toolName,
      action: decision.action,
      reason: decision.reason,
      ruleId: decision.ruleId,
      policyVersion: decision.policyVersion,
      source: decision.source,
      isAllowed: decision.action === 'allow',
      isDenied: decision.action === 'deny',
      requiresApproval: decision.action === 'ask',
    };
  }

  /**
   * POST /api/permissions/settings — merge a user-layer patch into the
   * caller's own row. Body: { patch, expectedVersion }. Unknown fields in
   * the stored layer are preserved; a null patch value unsets a key.
   * Managed-only fields cannot be written from the user layer.
   */
  @Post('settings')
  async saveSettings(
    @Req() req: PermissionRequest,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    const userId = this.userId(req, query);
    if (!this.prisma || !this.audit) {
      throw new BadRequestException('Permission settings storage is unavailable.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid permission settings body.');
    }
    const { patch, expectedVersion, ...rest } = body as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || !patch || typeof patch !== 'object' || Array.isArray(patch)
      || !Number.isInteger(expectedVersion) || (expectedVersion as number) < 0) {
      throw new BadRequestException('Expected { patch, expectedVersion }.');
    }
    const patchRecord = patch as Record<string, unknown>;
    if (Object.keys(patchRecord).some(key => !(PATCHABLE_KEYS as readonly string[]).includes(key)
      && key !== 'allowManagedPermissionRulesOnly')) {
      throw new BadRequestException('Unknown permission settings field.');
    }
    if (Object.hasOwn(patchRecord, 'allowManagedPermissionRulesOnly')) {
      throw new BadRequestException('allowManagedPermissionRulesOnly is managed-only and cannot be set from user settings.');
    }
    if (patchRecord.mode !== undefined && patchRecord.mode !== null && !isPermissionMode(patchRecord.mode)) {
      throw new BadRequestException(`Invalid permission mode: ${patchRecord.mode}`);
    }
    if (patchRecord.autoPolicies !== undefined && patchRecord.autoPolicies !== null) {
      const autoPolicies: unknown = patchRecord.autoPolicies;
      if (!autoPolicies || typeof autoPolicies !== 'object' || Array.isArray(autoPolicies) ||
          Object.entries(autoPolicies).some(([key, value]) =>
            !AUTO_POLICY_KEYS.includes(key) || typeof value !== 'boolean')) {
        throw new BadRequestException('Invalid autoPolicies: expected boolean acceptEdits/dontAsk flags.');
      }
    }
    if (patchRecord.planning !== undefined && patchRecord.planning !== null
      && typeof patchRecord.planning !== 'boolean') {
      throw new BadRequestException('Invalid planning: expected a boolean.');
    }
    if (!isPermissionSettings(Object.fromEntries(
      Object.entries(patchRecord).filter(([, value]) => value !== null)))) {
      throw new BadRequestException('Invalid permission settings.');
    }

    const prisma = this.prisma;
    const audit = this.audit;
    const saved = await prisma.$transaction(async tx => {
      const row = await tx.userPermissionSettings.findUnique({ where: { userId } });
      const currentVersion = row?.version ?? 0;
      if (expectedVersion !== currentVersion) {
        throw new ConflictException('Permission settings changed; refresh and retry.');
      }
      const current = row && row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings)
        ? row.settings as Record<string, unknown>
        : {};
      const merged: Record<string, unknown> = { ...current };
      for (const key of PATCHABLE_KEYS) {
        if (!Object.hasOwn(patchRecord, key)) continue;
        const value = patchRecord[key];
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      if (!isPermissionSettings(merged)) {
        throw new BadRequestException('Invalid permission settings.');
      }
      const nextVersion = currentVersion + 1;
      if (row) {
        const updated = await tx.userPermissionSettings.updateMany({
          where: { userId, version: currentVersion },
          data: { settings: merged as Prisma.InputJsonObject, version: nextVersion },
        });
        if (updated.count !== 1) {
          throw new ConflictException('Permission settings changed; refresh and retry.');
        }
      } else {
        try {
          await tx.userPermissionSettings.create({
            data: { userId, settings: merged as Prisma.InputJsonObject, version: nextVersion },
          });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw new ConflictException('Permission settings changed; refresh and retry.');
          }
          throw error;
        }
      }
      // Audit in the same transaction: a settings change without its audit
      // record must roll back, never persist silently. Diff metadata only.
      await audit.record({
        actorUserId: userId,
        action: 'permission.settings_updated',
        spaceId: 'work',
        inputJson: {
          changedKeys: Object.keys(patchRecord).sort(),
          fromVersion: currentVersion,
          toVersion: nextVersion,
          ...(patchRecord.mode !== undefined && {
            mode: { from: current.mode ?? null, to: patchRecord.mode },
          }),
        },
      }, tx);
      return { settings: merged, version: nextVersion };
    });

    this.permissionService.invalidateCache(userId);
    await this.permissionService.ensureUserPolicy(userId);
    return {
      success: true,
      user: saved.settings,
      version: saved.version,
      effectiveMode: this.permissionService.getMode(userId),
    };
  }

  /** GET /api/permissions/mode — caller's effective mode (new-session default). */
  @Get('mode')
  async getMode(@Req() req: PermissionRequest, @Query() query: Record<string, unknown>) {
    const userId = this.userId(req, query);
    await this.permissionService.ensureUserPolicy(userId);
    return {
      mode: this.permissionService.getMode(userId),
      autoPolicies: this.permissionService.getAutoPolicies(userId),
    };
  }
}
