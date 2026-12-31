import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { OloContextService } from './olo-context.service';
import type { AuthenticatedOloDevice } from './olo-device.service';

/**
 * Observation ingest is device-credential only; the notification
 * center is signed-in-user only. Neither credential substitutes for
 * the other.
 */
@Controller('api/olo')
export class OloContextController {
  constructor(private readonly context: OloContextService) {}

  @Post('observations')
  async ingest(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: any,
  ) {
    const device = this.device(request);
    return {
      success: true,
      data: await this.context.ingest(device, body, idempotencyKey),
    };
  }

  /** Unified-memory read-only cache snapshot; device credential
   * only, life-domain active rows only (docs/specs/memory.md). */
  @Get('memories')
  async memorySnapshot(@Req() request: any) {
    const device = this.device(request);
    return {
      success: true,
      data: await this.context.memorySnapshot(device),
    };
  }

  @Get('notifications')
  async listNotifications(
    @Query('status') status: string | undefined,
    @Query('limit') limit: string | undefined,
    @Req() request: any,
  ) {
    const userId = this.userId(request);
    return {
      success: true,
      data: await this.context.listNotifications(userId, {
        status,
        limit: limit === undefined ? undefined : Number(limit),
      }),
    };
  }

  @Post('notifications/:id/status')
  async updateNotificationStatus(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: any,
  ) {
    const userId = this.userId(request);
    return {
      success: true,
      data: await this.context.updateNotificationStatus(userId, id, body),
    };
  }

  private device(request: any): AuthenticatedOloDevice {
    const device = request.user?.oloDevice as AuthenticatedOloDevice | undefined;
    if (request.user?.authType !== 'olo-device' || !device) {
      throw new ForbiddenException(
        'Only a registered device credential may submit observations.',
      );
    }
    return device;
  }

  private userId(request: any): string {
    if (request.user?.authType === 'olo-device') {
      throw new ForbiddenException('Device credentials cannot read notifications.');
    }
    const userId = request.user?.dbId ?? request.user?.id;
    if (!userId) throw new UnauthorizedException();
    return userId;
  }
}
