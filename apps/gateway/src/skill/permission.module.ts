import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PermissionService } from './permission.service';
import { AUTO_CLASSIFIER, createGatewayClassifier } from './auto-classifier';

@Module({
  providers: [
    PermissionService,
    {
      provide: AUTO_CLASSIFIER,
      useFactory: (config?: ConfigService) => createGatewayClassifier(config),
      inject: [{ token: ConfigService, optional: true }],
    },
  ],
  exports: [PermissionService],
})
export class PermissionModule {}
