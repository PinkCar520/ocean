import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';

/**
 * Phase 7 7b：审计日志——全局横切服务。
 * 提供 AuditService（tool.execute / grant.created / grant.revoked 记录 + 查询），
 * 供 SpaceService / ToolExecutor / RunService 等任意模块注入。
 */
@Global()
@Module({
  controllers: [AuditController],
  providers: [
    AuditService,
    // String token so consumers can inject without a runtime import
    // of the Prisma-backed service class.
    { provide: 'AUDIT_SERVICE', useExisting: AuditService },
  ],
  exports: [AuditService, 'AUDIT_SERVICE'],
})
export class AuditModule {}
