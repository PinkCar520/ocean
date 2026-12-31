import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { OloDeviceActionService } from './olo-device-action.service';
import type { AuthenticatedOloDevice } from './olo-device.service';

/**
 * Device actions (docs/specs/olo-device.md): claiming dispatched actions and
 * reporting receipts are device-credential only; reading an action
 * and its Run association is signed-in-user only. A receipt is an
 * execution fact, never a permission decision.
 */
@Controller('api/olo')
export class OloDeviceActionController {
  constructor(private readonly actions: OloDeviceActionService) {}

  @Get('device-actions')
  async listForDevice(@Req() request: any) {
    const device = this.device(request);
    return { success: true, data: { items: await this.actions.listForDevice(device) } };
  }

  @Post('device-actions/local-receipts')
  async reportLocalReceipt(@Body() body: unknown, @Req() request: any) {
    const device = this.device(request);
    return { success: true, data: await this.actions.reportLocalReceipt(device, body) };
  }

  @Post('device-actions/:id/receipts')
  async reportReceipt(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: any,
  ) {
    const device = this.device(request);
    return { success: true, data: await this.actions.reportReceipt(device, id, body) };
  }

  @Get('device-actions/:id')
  async getForUser(@Param('id') id: string, @Req() request: any) {
    return { success: true, data: await this.actions.getForUser(this.userId(request), id) };
  }

  @Get('runs/:runId/device-actions')
  async listForRun(
    @Param('runId') runId: string,
    @Req() request: any,
  ) {
    return {
      success: true,
      data: { items: await this.actions.listForRun(this.userId(request), runId) },
    };
  }

  private device(request: any): AuthenticatedOloDevice {
    const device = request.user?.oloDevice as AuthenticatedOloDevice | undefined;
    if (request.user?.authType !== 'olo-device' || !device) {
      throw new ForbiddenException(
        'Only a registered device credential may claim actions or report receipts.',
      );
    }
    return device;
  }

  private userId(request: any): string {
    if (request.user?.authType === 'olo-device') {
      throw new ForbiddenException('Device credentials cannot read device actions.');
    }
    const userId = request.user?.dbId ?? request.user?.id;
    if (!userId) throw new UnauthorizedException();
    return userId;
  }
}
