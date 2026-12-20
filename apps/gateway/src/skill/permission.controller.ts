import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { isPermissionSettings } from '@ocean/core';
import { PermissionService } from './permission.service';
import { PermissionSettings, PermissionMode } from './permission.types';

const PERMISSION_MODES: PermissionMode[] = ['manual', 'auto'];
const AUTO_POLICY_KEYS = ['acceptEdits', 'dontAsk', 'bypass'];

@Controller('api/permissions')
export class PermissionController {
  constructor(private readonly permissionService: PermissionService) {}

  /**
   * GET /api/permissions/settings
   * Get current loaded permission settings.
   */
  @Get('settings')
  getSettings(@Query('workspacePath') workspacePath?: string) {
    const settings = this.permissionService.loadSettings(workspacePath);
    const rules = this.permissionService.getRules(workspacePath);

    return {
      mode: settings.mode,
      autoPolicies: settings.autoPolicies,
      planning: settings.planning,
      maxMcpOutputTokens: settings.maxMcpOutputTokens,
      rules: rules.map((r) => ({
        action: r.action,
        pattern: r.pattern,
        skill: r.skill,
        comment: r.comment,
      })),
    };
  }

  /**
   * GET /api/permissions/evaluate
   * Evaluate a specific tool against current rules.
   * Query params: toolName (required), workspacePath (optional)
   */
  @Get('evaluate')
  evaluateTool(
    @Query('toolName') toolName: string,
    @Query('workspacePath') workspacePath?: string,
  ) {
    if (!toolName) {
      return { error: 'toolName query parameter is required' };
    }

    const decision = this.permissionService.evaluateToolDecision(
      toolName,
      workspacePath,
      null,
    );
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
   * POST /api/permissions/settings
   * Save settings.json: with workspacePath to that workspace's .ocean
   * directory; without it to the user layer ~/.ocean/settings.json
   * (#2 — the settings-page mode is the new-session default; the
   * Gateway cwd is never a settings location).
   */
  @Post('settings')
  saveSettings(
    @Body() patch: PermissionSettings,
    @Query('workspacePath') workspacePath?: string,
  ) {
    const userHome = this.permissionService.userHome();
    if (!workspacePath && !userHome) {
      throw new BadRequestException('User settings home is unavailable.');
    }
    const targetDir = workspacePath
      ? path.join(workspacePath, '.ocean')
      : path.join(userHome, '.ocean');

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    if (patch.mode && !PERMISSION_MODES.includes(patch.mode)) {
      throw new BadRequestException(`Invalid permission mode: ${patch.mode}`);
    }
    if (patch.autoPolicies !== undefined) {
      const autoPolicies: unknown = patch.autoPolicies;
      if (!autoPolicies || typeof autoPolicies !== 'object' || Array.isArray(autoPolicies) ||
          Object.entries(autoPolicies).some(([key, value]) =>
            !AUTO_POLICY_KEYS.includes(key) || typeof value !== 'boolean')) {
        throw new BadRequestException('Invalid autoPolicies: expected boolean acceptEdits/dontAsk/bypass flags.');
      }
    }
    if (patch.planning !== undefined && typeof patch.planning !== 'boolean') {
      throw new BadRequestException('Invalid planning: expected a boolean.');
    }

    // A workspace edit must never persist settings inherited from another source.
    const filePath = path.join(targetDir, 'settings.json');
    let current: unknown = {};
    try {
      current = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new BadRequestException('Workspace settings could not be read.');
      }
    }
    if (!isPermissionSettings(current) || !isPermissionSettings(patch)) {
      throw new BadRequestException('Invalid permission settings.');
    }
    const settings = { ...current, ...patch };
    fs.writeFileSync(filePath, JSON.stringify(settings, null, 2), 'utf-8');
    this.permissionService.invalidateCache();

    return { success: true, path: filePath, settings, effectiveMode: this.permissionService.getMode(workspacePath) };
  }

  /**
   * GET /api/permissions/mode
   * Get current permission mode.
   */
  @Get('mode')
  getMode(@Query('workspacePath') workspacePath?: string) {
    return { mode: this.permissionService.getMode(workspacePath), autoPolicies: this.permissionService.getAutoPolicies(workspacePath) };
  }
}
