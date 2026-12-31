import { MCPModule } from '../mcp/mcp.module';
import { WorkerAgentTools } from './worker-agent-tools';
import { RunScheduleDispatcher } from './run-schedule-dispatcher';
import { MODEL_GATEWAY, type ModelGateway } from '../ai/model-gateway';
import { PermissionModule } from '../skill/permission.module';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { gatewayEnvFilePaths } from '../config/gateway-env-files';
import { validateGatewayProductConfig } from '../config/gateway-product-profile';

import { AiModule } from '../ai/ai.module';
import { ProviderConfigModule } from '../ai/provider-config.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RunModule } from '../run/run.module';
import { SpaceModule } from '../space/space.module';
import { AttachmentModule } from '../attachment/attachment.module';
import { MetricsModule } from '../obs/metrics.module';
import { AuditModule } from '../audit/audit.module';
import { ToolModule } from '../tool/tool.module';
import { OloModule } from '../olo/olo.module';
import { RunRunner } from './run-runner';
import { ToolExecutor } from './tool-executor';
import { WorkerService } from './worker.service';
import { ToolOutcomeReconciler, type ToolOutcomeQueryAdapter } from './tool-outcome-reconciler';
import { PrismaClient } from '@prisma/client';
import { GatewayHooks } from './gateway-hooks';
import { GatewayCoreLifecycle } from './core-lifecycle';

/**
 * WorkerModule —— 独立 Worker 进程的根模块。
 *
 * 只加载 Worker 运行所需的最小依赖（Prisma + Run/Outbox + Ai 模型网关 + 工具注册表），
 * 不引入 AppModule 的 HTTP 控制器与全局认证守卫。
 * ConfigModule 读取仓库根 .env（pnpm --filter 运行时 cwd 为 apps/gateway）。
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: gatewayEnvFilePaths(),
      validate: validateGatewayProductConfig,
    }),
    PrismaModule,
    RunModule,
    SpaceModule, // RunService 依赖 SpaceService（worker 独立模块树，需显式 import）
    AttachmentModule, // RunRunner 按 owner+space 加载附件记录
    MetricsModule, // RunService 依赖 MetricsService
    AuditModule, // ToolExecutor 审计
    AiModule,
    ProviderConfigModule, // 跟随设置页供应商配置
    ToolModule,
    OloModule, // Device action dispatch for life-scene turns (docs/specs/olo-device.md)
    MCPModule,
    PermissionModule,
  ],
  providers: [
    WorkerAgentTools,
    RunScheduleDispatcher,
    WorkerService,
    GatewayCoreLifecycle,
    RunRunner,
    ToolExecutor,
    {
      provide: ToolOutcomeReconciler,
      useFactory: (prisma: PrismaClient) => new ToolOutcomeReconciler(prisma, new Map<string, ToolOutcomeQueryAdapter>()),
      inject: ['PRISMA_CLIENT'],
    },
    { provide: GatewayHooks, useFactory: (model: ModelGateway) => GatewayHooks.load(undefined, model), inject: [MODEL_GATEWAY] },
  ],
})
export class WorkerModule {}
