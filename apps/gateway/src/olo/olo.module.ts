import { Global, Module } from '@nestjs/common';
import { OloDeviceController } from './olo-device.controller';
import { OloDeviceService } from './olo-device.service';

/** Global so the auth guard and the Run controller share one device
 * registration service with the management endpoints. */
@Global()
@Module({
  controllers: [OloDeviceController],
  providers: [OloDeviceService],
  exports: [OloDeviceService],
})
export class OloModule {}
