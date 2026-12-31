import { Global, Module } from '@nestjs/common';
import { OloContextController } from './olo-context.controller';
import { OloContextService } from './olo-context.service';
import { OloDeviceController } from './olo-device.controller';
import { OloDeviceService } from './olo-device.service';

/** Global so the auth guard and the Run controller share one device
 * registration service with the management endpoints. */
@Global()
@Module({
  controllers: [OloDeviceController, OloContextController],
  providers: [OloDeviceService, OloContextService],
  exports: [OloDeviceService, OloContextService],
})
export class OloModule {}
