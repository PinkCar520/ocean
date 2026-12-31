import { Global, Module } from '@nestjs/common';
import { OloContextController } from './olo-context.controller';
import { OloContextService } from './olo-context.service';
import { OloDeviceController } from './olo-device.controller';
import { OloDeviceService } from './olo-device.service';
import { OloDeviceActionController } from './olo-device-action.controller';
import { OloDeviceActionService } from './olo-device-action.service';

/** Global so the auth guard and the Run controller share one device
 * registration service with the management endpoints. */
@Global()
@Module({
  controllers: [OloDeviceController, OloContextController, OloDeviceActionController],
  providers: [OloDeviceService, OloContextService, OloDeviceActionService],
  exports: [OloDeviceService, OloContextService, OloDeviceActionService],
})
export class OloModule {}
