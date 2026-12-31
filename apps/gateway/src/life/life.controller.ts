import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Body,
  Param,
  Req,
  BadRequestException,
} from '@nestjs/common';
import { LifeService } from './life.service';

/** LifeController —— Life 投影 API（个人记忆管理 / 全局开关 / 隐私概览）。 */
@Controller('api/life')
export class LifeController {
  constructor(private readonly lifeService: LifeService) {}

  private userId(req: any): string {
    return req.user?.dbId ?? req.user?.id;
  }

  @Get('memories')
  async listMemories(@Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return { success: true, data: await this.lifeService.listMemories(userId) };
  }

  @Post('memories')
  async createMemory(@Body() body: any, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.lifeService.createMemory(userId, {
        content: body.content,
        tags: body.tags,
        type: body.type,
        visibility:
          body.visibility === 'life' || body.visibility === 'work'
            ? body.visibility
            : undefined,
      }),
    };
  }

  @Patch('memories/:id')
  async updateMemory(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.lifeService.updateMemory(userId, id, {
        content: body.content,
        tags: body.tags,
        type: body.type,
        visibility:
          body.visibility === 'life' || body.visibility === 'work'
            ? body.visibility
            : undefined,
      }),
    };
  }

  @Delete('memories/:id')
  async deleteMemory(@Param('id') id: string, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.lifeService.deleteMemory(userId, id),
    };
  }

  /** 批准待确认候选：批准后才参与召回与检索。 */
  @Post('memories/:id/approve')
  async approveMemory(@Param('id') id: string, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.lifeService.approveMemory(userId, id),
    };
  }

  /** 重置记忆：删除全部（开关状态不变）。 */
  @Delete('memories')
  async resetMemories(@Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return { success: true, data: await this.lifeService.resetMemories(userId) };
  }

  @Get('memory-settings')
  async memorySettings(@Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return { success: true, data: await this.lifeService.memorySettings(userId) };
  }

  @Put('memory-settings')
  async setMemorySettings(@Body() body: any, @Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    const patch: {
      memoryEnabled?: boolean;
      memorySensitiveTopicsEnabled?: boolean;
    } = {};
    for (const key of ['memoryEnabled', 'memorySensitiveTopicsEnabled'] as const) {
      if (body?.[key] !== undefined) {
        if (typeof body[key] !== 'boolean') {
          throw new BadRequestException(`${key} must be a boolean`);
        }
        patch[key] = body[key];
      }
    }
    if (Object.keys(patch).length === 0) {
      throw new BadRequestException(
        'memoryEnabled or memorySensitiveTopicsEnabled must be a boolean',
      );
    }
    return {
      success: true,
      data: await this.lifeService.setMemorySettings(userId, patch),
    };
  }

  @Get('privacy')
  async privacyOverview(@Req() req: any) {
    const userId = this.userId(req);
    if (!userId) return { success: false, error: 'Unauthorized' };
    return {
      success: true,
      data: await this.lifeService.privacyOverview(userId),
    };
  }
}
