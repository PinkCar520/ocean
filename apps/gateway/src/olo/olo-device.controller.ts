import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { OloDeviceService } from './olo-device.service';

/**
 * Device registration management for the signed-in user. A device
 * credential itself never manages registrations; it only submits turns.
 */
@Controller('api/olo/devices')
export class OloDeviceController {
  constructor(private readonly devices: OloDeviceService) {}

  @Get()
  async list(@Req() request: any) {
    return { success: true, data: await this.devices.list(this.userId(request)) };
  }

  @Post('register')
  async register(@Body() body: unknown, @Req() request: any) {
    return { success: true, data: await this.devices.register(this.userId(request), body) };
  }

  @Post(':id/rotate')
  async rotate(@Param('id') id: string, @Req() request: any) {
    return { success: true, data: await this.devices.rotate(this.userId(request), id) };
  }

  @Post(':id/revoke')
  async revoke(@Param('id') id: string, @Body() body: unknown, @Req() request: any) {
    return { success: true, data: await this.devices.revoke(this.userId(request), id, body) };
  }

  @Delete(':id')
  async deregister(@Param('id') id: string, @Req() request: any) {
    return { success: true, data: await this.devices.deregister(this.userId(request), id) };
  }

  private userId(request: any): string {
    if (request.user?.authType === 'olo-device') {
      throw new ForbiddenException('Device credentials cannot manage registrations.');
    }
    const userId = request.user?.dbId ?? request.user?.id;
    if (!userId) throw new UnauthorizedException();
    return userId;
  }
}
