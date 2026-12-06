import 'reflect-metadata';
import { startWorkerTracing, stopWorkerTracing } from '../tracing/otel-runtime';
import { createServer } from 'node:http';
import { NestFactory } from '@nestjs/core';

import { WorkerModule } from './worker.module';
import { WorkerService } from './worker.service';

/**
 * Gateway Worker 独立进程入口。
 *
 * 启动：pnpm --filter gateway worker:dev（开发） / worker:start（生产）
 * 与 HTTP 服务（src/main.ts）分离部署，通过 Outbox 租约消费 run.requested。
 * 优雅退出：SIGTERM/SIGINT 停止取件并关闭 Prisma 连接池；
 * 未完成 job 的租约过期后由其他 Worker 或下次启动恢复。
 */
async function bootstrap(): Promise<void> {
  const tracing = startWorkerTracing();
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: process.env.WORKER_LOG_LEVEL
      ? [process.env.WORKER_LOG_LEVEL as 'log' | 'debug' | 'warn' | 'error']
      : ['log', 'warn', 'error'],
  });

  const worker = app.get(WorkerService);
  const readinessPort = process.env.WORKER_READY_PORT;
  const readinessServer = readinessPort
    ? createServer((request, response) => {
        const status = request.url === '/ready' ? (worker.isReady() ? 200 : 503) : 404;
        response.writeHead(status).end();
      }).listen(Number(readinessPort), '127.0.0.1')
    : undefined;

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    readinessServer?.close();
    try { await app.close(); }
    finally { await stopWorkerTracing(tracing); }
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

void bootstrap();
