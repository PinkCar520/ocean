import { claimRun, verifyRun } from '../src/worker/run-ownership';
import { countTextTokens, replayRuntime } from '@ocean/core';
import { SkillController as RegistrySkillController } from '../src/skill-registry/skill.controller';
import { SkillService } from '../src/skill-registry/skill.service';
import { SkillImportService } from '../src/skill-registry/skill-import.service';
import { UserController } from '../src/user/user.controller';
import { KnowledgeProjectController } from '../src/rag/knowledge-project.controller';
import { ChatController } from '../src/chat/chat.controller';
import { ChatService } from '../src/chat/chat.service';
import { RpcGateway } from '../src/chat/rpc.gateway';
import { SkillLoader } from '../src/skill/skill.loader';
import { SkillOrchestrator } from '../src/skill/skill.orchestrator';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { SessionController } from '../src/session/session.controller';
import { SessionService } from '../src/session/session.service';
import { RunScheduleService } from '../src/run/run-schedule.service';
import { RunScheduleController } from '../src/run/run-schedule.controller';
import { GatewayCheckpointService } from '../src/tool/checkpoint.service';
import { SubagentRunsService } from '../src/run/subagent-runs.service';
import { SubagentRunsController } from '../src/run/subagent-runs.controller';
import { ExternalApprovalController } from '../src/run/external-approval.controller';
import { ApprovalMaintenanceService } from '../src/run/approval-maintenance.service';
import { createServer, Server } from 'node:http';
import { MCPOAuthService } from '../src/mcp/mcp-oauth.service';
import { MCPOAuthController } from '../src/mcp/mcp-oauth.controller';
import { MCPCredentialsController } from '../src/mcp/mcp-credentials.controller';
import { MCPCredentialsService } from '../src/mcp/mcp-credentials.service';
import { mcpUserHome, readMCPUserEnv } from '../src/mcp/mcp-client.pool';
import { GatewayHooks } from '../src/worker/gateway-hooks';
import { PermissionService } from '../src/skill/permission.service';
import { mkdtempSync, existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID, randomBytes } from 'node:crypto';
import { SsoAuthGuard } from '../src/auth/sso.guard';
import { UserService } from '../src/auth/user.service';
import { ApiKeyService } from '../src/auth/api-key.service';
import { RunController } from '../src/run/run.controller';
import { RunService } from '../src/run/run.service';
import { PrismaRuntimeEventStore } from '../src/run/runtime-event-store';
import { OutboxService } from '../src/run/outbox.service';
import { SpaceService } from '../src/space/space.service';
import { ArtifactStore } from '../src/artifact/artifact.store';
import { MetricsService } from '../src/obs/metrics.service';
import { AuditService } from '../src/audit/audit.service';
import { ToolRegistry } from '../src/tool/tool.registry';
import { RunRunner } from '../src/worker/run-runner';
import { GatewayCoreLifecycle } from '../src/worker/core-lifecycle';
import { ToolExecutor } from '../src/worker/tool-executor';
import { WorkerService } from '../src/worker/worker.service';
import { ToolOutcomeReconciler, type ToolOutcomeQueryAdapter } from '../src/worker/tool-outcome-reconciler';
import { ConfigService } from '@nestjs/config';
import { ModelRegistry } from '../src/runtime/model.registry';
import { AiSdkModelGateway } from '../src/ai/ai-sdk-model-gateway';
import { startProviderContract } from './fixtures/provider-contract';
import { SimModelGateway } from '../src/ai/sim-model-gateway';

const integration = process.env.OCEAN_GATEWAY_E2E_PG_TEST === '1' ? describe : describe.skip;
integration('HTTP -> PostgreSQL Outbox -> production Worker', () => {
 let app: INestApplication;
 let oauth: MCPOAuthService;
 let oauthServer: Server;
 let oauthBase: string;
 let pool: Pool;
 let db: PrismaClient;
 let worker: WorkerService;
 let runRunner: RunRunner;
 let runService: RunService;
 let schedules: RunScheduleService;
 let metrics: MetricsService;
 let providerContract: Awaited<ReturnType<typeof startProviderContract>>;
 const providerModelId = 'ocean-provider-contract';
 let registry: ToolRegistry;
 const policyHome = mkdtempSync(resolve(tmpdir(), 'ocean-worker-policy-'));
 const userId = randomUUID();
 const spaceId = `e2e-${randomUUID()}`;
 const jwt = new JwtService({ secret: 'isolated-e2e-secret' });
 const auth = () => jwt.sign({ sub: userId, workId: userId }, { expiresIn: '5m' });
 const chatConfig = new ConfigService({ CHAT_USE_RUN: 'true' });
 const legacyChat: Pick<SkillOrchestrator, 'streamResponse'> = {
  async streamResponse() { throw new Error('Unexpected legacy chat call'); },
 };
 beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Local isolated DB required');
  pool = new Pool({ connectionString: url.toString() });
  db = new PrismaClient({ adapter: new PrismaPg(pool) });
  await db.user.create({ data: { id: userId, workId: userId } });
  await db.space.create({ data: { id: spaceId, slug: spaceId, name: 'E2E', type: 'work' } });
  await db.membership.create({ data: { userId, spaceId } });
  oauthServer = createServer(async (request, response) => {
   request.resume(); response.setHeader('content-type', 'application/json');
   response.end(JSON.stringify({ access_token: 'oauth-test-secret', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-test-secret' }));
  });
  await new Promise<void>(resolve => oauthServer.listen(0, '127.0.0.1', resolve));
  oauthBase = `http://127.0.0.1:${(oauthServer.address() as { port: number }).port}`;
  oauth = new MCPOAuthService({ root: resolve(policyHome, 'oauth'), key: randomBytes(32).toString('base64'), servers: {
   fixture: { serverUrl: oauthBase + '/mcp', authorizationUrl: oauthBase + '/authorize', tokenUrl: oauthBase + '/token', clientId: 'ocean', redirectUri: 'http://127.0.0.1:4321/api/mcp-oauth/callback' },
  } });
  metrics = new MetricsService();
  const outbox = new OutboxService(db);
  mkdirSync(resolve(policyHome, 'workspace'), { recursive: true });
  registry = new ToolRegistry(undefined, undefined, undefined, new GatewayCheckpointService(db, { [spaceId]: resolve(policyHome, 'workspace') }));
  const artifacts = new ArtifactStore(db);
  const hookFile = resolve(policyHome, 'hooks.json');
  writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {} }), { mode: 0o600 });
  const spaces = new SpaceService(db);
  const service = runService = new RunService(db, outbox, spaces, artifacts, metrics);
  schedules = new RunScheduleService(db, spaces, service);
  const subagents = new SubagentRunsService(db, outbox);
  providerContract = await startProviderContract();
  const provider = new AiSdkModelGateway(new ConfigService({
   DEFAULT_AI_PROVIDER: 'local',
   LOCAL_MODEL: providerModelId,
   LOCAL_BASE_URL: providerContract.baseURL,
   LOCAL_API_KEY: 'fixture',
  }));
  const hooks = GatewayHooks.load(hookFile, provider);
  const sim = new SimModelGateway(0);
  const core = new GatewayCoreLifecycle();
  runRunner = new RunRunner(db, {
   generate: req => {
    if (req.modelId === providerModelId) return provider.generate(req);
    if (req.messages.some(message => message.role === 'user' && message.text === 'Gateway delegation fixture')) {
     const result = req.messages.find(message => message.role === 'tool' && message.toolName === 'delegate_task');
     if (result) return Promise.resolve({ text: 'Delegation result received', toolCalls: [] });
     return Promise.resolve({
      text: '', toolCalls: [{ id: 'delegation-fixture', name: 'delegate_task', input: { agent: 'reader', task: 'Inspect the fixture' } }],
     });
    }
    if (req.messages.some(message => message.role === 'user' && message.text === 'Gateway two-tool batch fixture')) {
     const echoed = req.messages.filter(message => message.role === 'tool' && message.toolName === 'echo');
     if (echoed.length === 2) return Promise.resolve({ text: 'Both batch tools completed', toolCalls: [] });
     return Promise.resolve({ text: 'Running both tools', toolCalls: [
      { id: 'batch-echo-first', name: 'echo', input: { text: 'one' } },
      { id: 'batch-echo-second', name: 'echo', input: { text: 'two' } },
     ] });
    }
    return sim.generate(req);
   },
  }, outbox, registry, metrics, hooks, core);
  worker = new WorkerService(runRunner,
   new ToolExecutor(db, registry, outbox, metrics, new AuditService(db), new PermissionService(policyHome), hooks, subagents, service, core), outbox, db, subagents);
  const catalogConfig = new ConfigService();
  const configuredModels: Record<string, string> = { LOCAL_MODEL: providerModelId, OPENAI_MODEL: 'catalog-fixture-model' };
  jest.spyOn(catalogConfig, 'get').mockImplementation(key => configuredModels[String(key)]);
  const modelRegistry = new ModelRegistry(catalogConfig);
  const module = await Test.createTestingModule({ controllers: [RegistrySkillController, UserController, KnowledgeProjectController, ChatController, SessionController, RunScheduleController, SubagentRunsController, RunController, ExternalApprovalController, MCPCredentialsController, MCPOAuthController], providers: [
   { provide: ChatService, useValue: new ChatService(chatConfig, service) },
   { provide: SpaceService, useValue: spaces },
   { provide: SkillOrchestrator, useValue: {
    getAvailableModels: () => modelRegistry.getAvailableModels(),
    streamResponse: (...args: Parameters<SkillOrchestrator['streamResponse']>) => legacyChat.streamResponse(...args),
   } },
   { provide: SkillLoader, useValue: {} },
   { provide: RpcGateway, useValue: { isUserOnline: () => false } },
   { provide: 'PRISMA_CLIENT', useValue: db },
   { provide: SkillService, useValue: new SkillService(db, spaces, new AuditService(db)) },
   { provide: SkillImportService, useValue: new SkillImportService(db) },
   SsoAuthGuard,
   { provide: MCPOAuthService, useValue: oauth },
   { provide: MCPCredentialsService, useValue: new MCPCredentialsService(resolve(policyHome, 'credentials')) },
   { provide: SubagentRunsService, useValue: subagents },
   { provide: RunScheduleService, useValue: schedules },
   { provide: SessionService, useValue: new SessionService(db, spaces) },
   { provide: RunService, useValue: service }, { provide: ArtifactStore, useValue: artifacts },
   { provide: JwtService, useValue: jwt },
   { provide: UserService, useValue: new UserService(db) },
   { provide: ApiKeyService, useValue: new ApiKeyService(db) },
   { provide: APP_GUARD, useClass: SsoAuthGuard },
  ] }).compile();
  app = module.createNestApplication();
  await app.listen(0, '127.0.0.1');
 }, 15000);
 afterAll(async () => {
  worker?.stop();
  await app?.close();
  await providerContract?.close();
  if (oauthServer) await new Promise<void>(resolve => oauthServer.close(() => resolve()));
  if (db) {
   await db.agentRun.deleteMany({ where: { userId } });
   await db.outboxEvent.deleteMany({ where: { payload: { path: ['userId'], equals: userId } } });
   await db.session.deleteMany({ where: { userId } });
   await db.space.deleteMany({ where: { id: spaceId } });
   await db.user.deleteMany({ where: { id: userId } });
   await db.$disconnect();
  }
  await pool?.end();
  rmSync(policyHome, { recursive: true, force: true });
 });
 it('reconciles a persisted unknown external effect through Worker polling without dispatching it again', async () => {
  const run = await db.agentRun.create({ data: {
   userId, spaceId, spaceType: 'work', input: 'Reconcile lost external result', status: 'failed',
  } });
  const key = 'reconcile-' + randomUUID();
  const step = await db.runStep.create({ data: {
   runId: run.id, seq: 1, kind: 'tool_call', status: 'unknown',
   idempotencyKey: key,
   input: { name: 'external.fixture', input: { target: 'remote-resource' }, idempotencyKey: key },
  } });
  const query = jest.fn(async () => ({
   status: 'succeeded' as const, idempotencyKey: key, output: { receipt: 'confirmed' },
  }));
  const adapter: ToolOutcomeQueryAdapter = { query };
  const reconciliationWorker = new WorkerService(
   { execute: jest.fn() } as never,
   { execute: jest.fn() } as never,
   { claimRunRequests: jest.fn().mockResolvedValue([]) } as never,
   db,
   undefined,
   new ToolOutcomeReconciler(db, new Map([['external.fixture', adapter]])),
  );
  try {
   reconciliationWorker.start();
   const deadline = Date.now() + 8000;
   let result = await db.runStep.findUniqueOrThrow({ where: { id: step.id } });
   while (result.status !== 'succeeded' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 30));
    result = await db.runStep.findUniqueOrThrow({ where: { id: step.id } });
   }
   expect(result.status).toBe('succeeded');
   expect(result.output).toEqual({ receipt: 'confirmed' });
   expect(query).toHaveBeenCalledTimes(1);
   expect(query).toHaveBeenCalledWith({
    runId: run.id, stepId: step.id, toolName: 'external.fixture',
    idempotencyKey: key, input: { target: 'remote-resource' },
   });
   expect((await db.agentRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('failed');
  } finally {
   reconciliationWorker.stop();
   await db.agentRun.delete({ where: { id: run.id } });
  }
 }, 15000);

 it('returns the configured model catalog from the HTTP models route', async () => {
  const response = await request(app.getHttpServer()).get('/api/chat/models').expect(200);
  expect(response.body.models).toEqual([
   { id: 'catalog-fixture-model', name: 'catalog-fixture-model', provider: 'openai', icon: 'Zap', color: 'text-green-500' },
   { id: providerModelId, name: providerModelId, provider: 'local', icon: 'Terminal', color: 'text-gray-500' },
  ]);
 });

 it('rejects unauthenticated creation without persisting a Run', async () => {
  await request(app.getHttpServer()).post('/api/runs').send({ space: { id: spaceId, type: 'work' }, input: 'hello' }).expect(401);
  expect(await db.agentRun.count({ where: { userId } })).toBe(0);
 });
 it('forks the latest Gateway message branch into independent records', async () => {
  const original = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Fork fixture' } });
  const root = await db.message.create({ data: { sessionId: original.id, role: 'user', content: 'Root', createdAt: new Date(1000) } });
  await db.message.create({ data: { sessionId: original.id, parentId: root.id, role: 'assistant', content: 'Older branch', createdAt: new Date(2000) } });
  await db.message.create({ data: { sessionId: original.id, parentId: root.id, role: 'assistant', content: 'Latest branch', createdAt: new Date(3000) } });
  const endpoint = `/api/sessions/${original.id}/fork`;
  await request(app.getHttpServer()).post(endpoint).expect(401);
  await expect(app.get(SessionService).forkSession(original.id, randomUUID())).rejects.toThrow('not found');
  const fork = await request(app.getHttpServer()).post(endpoint).auth(auth(), { type: 'bearer' }).expect(201);
  const forkId = fork.body.data.id;
  expect(forkId).not.toBe(original.id);
  const messages = await db.message.findMany({ where: { sessionId: forkId }, orderBy: { createdAt: 'asc' } });
  expect(messages.map(message => message.content)).toEqual(['Root', 'Latest branch']);
  expect(messages[0].id).not.toBe(root.id);
  expect(messages[1].parentId).toBe(messages[0].id);
  const earlierFork = await request(app.getHttpServer()).post(endpoint).auth(auth(), { type: 'bearer' })
   .send({ messageId: root.id }).expect(201);
  const earlierMessages = await db.message.findMany({ where: { sessionId: earlierFork.body.data.id } });
  expect(earlierMessages.map(message => message.content)).toEqual(['Root']);
  await request(app.getHttpServer()).post(endpoint).auth(auth(), { type: 'bearer' })
   .send({ messageId: messages[0].id }).expect(404);
  expect(await db.message.count({ where: { sessionId: original.id } })).toBe(3);
 });

 it('creates one background Run when concurrent workers see the same due schedule', async () => {
  const response = await request(app.getHttpServer()).post('/api/run-schedules').auth(auth(), { type: 'bearer' })
   .send({ spaceId, cron: '* * * * *', recurring: false, prompt: 'scheduled worker fixture' }).expect(201);
  const due = new Date(response.body.nextRunAt);
  const createdCount = () => metrics.snapshot().find(p => p.key === 'run.created' && p.labels.spaceId === spaceId)?.value ?? 0;
  const before = createdCount();
  await Promise.all([schedules.dispatchDue(due), schedules.dispatchDue(due)]);
  expect(createdCount() - before).toBe(1);
  const schedule = await db.runSchedule.findUniqueOrThrow({ where: { id: response.body.id } });
  expect(schedule).toMatchObject({ active: false, nextRunAt: null });
  expect(typeof schedule.lastRunId).toBe('string');
  const runs = await db.agentRun.findMany({ where: { userId, metadata: { path: ['scheduleId'], equals: schedule.id } } });
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ id: schedule.lastRunId, status: 'queued', priority: 'background' });
  await request(app.getHttpServer()).post(`/api/runs/${runs[0].id}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
 });

 it('returns persisted model-driven delegation results to the parent model', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Gateway delegation fixture', metadata: { nonInteractive: true } }).expect(201);
  const runId = response.body.run.id;
  worker.start();
  try { await waitFor(runId, 'succeeded'); } finally { worker.stop(); }
  const child = await db.agentRun.findFirstOrThrow({ where: { parentRunId: runId, parentToolCallId: 'delegation-fixture' } });
  expect(child.status).toBe('succeeded');
  const steps = await db.runStep.findMany({ where: { runId }, orderBy: { seq: 'asc' } });
  expect(steps.some(step => step.kind === 'subagent' && step.status === 'succeeded')).toBe(true);
  expect(steps.at(-1)?.output).toMatchObject({ text: 'Delegation result received' });
 }, 15000);

 it('persists creation and runs a real model/tool continuation through the worker queue', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 echo' }).expect(201);
  const runId = response.body.run?.id ?? response.body.id;
  expect(typeof runId).toBe('string');
  expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested', status: 'pending' } })).toBe(1);
  worker.start();
  const deadline = Date.now() + 12000;
  while ((await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).status !== 'succeeded') {
   if (Date.now() > deadline) throw new Error(JSON.stringify(await db.agentRun.findUnique({ where: { id: runId }, include: { steps: true } })));
   await new Promise(resolve => setTimeout(resolve, 100));
  }
  worker.stop();
  const steps = await db.runStep.findMany({ where: { runId }, orderBy: { seq: 'asc' } });
  expect(steps.filter(s => s.kind === 'model_call' && s.status === 'succeeded')).toHaveLength(2);
  expect(steps.filter(s => s.kind === 'tool_call' && s.status === 'succeeded')).toHaveLength(1);
  expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'tool.requested', status: 'processed' } })).toBe(1);
  const runtimeEvents = await new PrismaRuntimeEventStore(db).read(runId);
  expect(runtimeEvents.map(event => event.type)).toEqual(expect.arrayContaining([
   'run.created', 'tool.proposed', 'tool.prepared', 'tool.settled', 'run.completion_verified',
  ]));
  expect(runtimeEvents.filter(event => event.type === 'run.transitioned').at(-1))
   .toMatchObject({ type: 'run.transitioned', to: 'completed' });
 }, 15000);
 it('acknowledges a duplicate run delivery while one persisted tool is still pending', async () => {
  const initialRequests = providerContract.requests.length;
  const echo = registry.get('echo')!;
  let executions = 0;
  registry.register({ ...echo, requiresApproval: false, async execute(input) {
   executions++;
   return echo.execute(input);
  } });
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Single pending tool redelivery fixture',
     metadata: { modelId: providerModelId, nonInteractive: true } }).expect(201);
   const runId = response.body.run.id;
   const first = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: runId, topic: 'run.requested' } });
   // Drive the first leased production RunRunner directly so the Worker cannot
   // consume the newly persisted tool delivery before its availability is held.
   const lease = 'single-tool-fixture';
   const outbox = new OutboxService(db);
   const claimed = await outbox.claimRunRequests(lease, 100);
   const firstJob = claimed.find(job => job.id === first.id);
   await db.outboxEvent.updateMany({
    where: { lockedBy: lease, id: { not: first.id } }, data: { lockedAt: null, lockedBy: null, attempts: { decrement: 1 } },
   });
   if (!firstJob) throw new Error('Fixture run delivery not claimed');
   const started = await runRunner.execute(firstJob);
   if (started.status !== 'succeeded') throw new Error('First model turn failed: ' + JSON.stringify(started));
   expect(await outbox.markProcessed(first.id, lease)).toBe(true);
   const tool = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: runId, topic: 'tool.requested' } });
   await db.outboxEvent.update({ where: { id: tool.id }, data: { availableAt: new Date('2099-01-01T00:00:00Z') } });
   const duplicate = await db.outboxEvent.create({ data: {
    topic: first.topic, aggregateType: first.aggregateType, aggregateId: runId,
    payload: { version: 1, runId, userId }, priorityRank: first.priorityRank,
   } });
   worker.start();
   const deadline = Date.now() + 6000;
   while ((await db.outboxEvent.findUniqueOrThrow({ where: { id: duplicate.id } })).status !== 'processed') {
    if (Date.now() > deadline) throw new Error('Duplicate run delivery not acknowledged');
    await new Promise(resolve => setTimeout(resolve, 25));
   }
   const state = await db.agentRun.findUniqueOrThrow({ where: { id: runId } });
   const stages = await db.runStep.findMany({ where: { runId }, select: { kind: true, status: true, error: true } });
   if (state.status !== 'queued') throw new Error(JSON.stringify({
    status: state.status, stages, executions, modelRequests: providerContract.requests.length - initialRequests,
    tool: await db.outboxEvent.findUniqueOrThrow({ where: { id: tool.id }, select: { status: true, attempts: true } }),
   }));
   expect(await db.runStep.count({ where: { runId, kind: 'model_call' } })).toBe(1);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
   expect(providerContract.requests.slice(initialRequests)).toHaveLength(1);
   expect(executions).toBe(0);
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'tool.requested', status: 'pending' } })).toBe(1);
   await db.outboxEvent.update({ where: { id: tool.id }, data: { availableAt: new Date(0) } });
   await waitFor(runId, 'succeeded');
   expect(executions).toBe(1);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(1);
   expect(await db.auditLog.count({ where: { runId, action: 'tool.execute' } })).toBe(1);
   expect(providerContract.requests.slice(initialRequests).map(req => req.messages.filter(m => m.role === 'tool').length))
    .toEqual([0, 1]);
  } finally {
   worker.stop();
   registry.register(echo);
   providerContract.requests.splice(initialRequests);
  }
 }, 20000);
 it('completes three provider tool rounds through HTTP, persisted Worker and final model response', async () => {
  const initialRequests = providerContract.requests.length;
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'OCEAN_LONG_TASK: call echo three times and finish',
    metadata: { modelId: providerModelId, nonInteractive: true } }).expect(201);
  const runId = response.body.run?.id ?? response.body.id;
  worker.start();
  try { await waitFor(runId, 'succeeded'); } finally { worker.stop(); }
  const steps = await db.runStep.findMany({ where: { runId }, orderBy: { seq: 'asc' } });
  expect(steps.filter(step => step.kind === 'model_call' && step.status === 'succeeded')).toHaveLength(4);
  expect(steps.filter(step => step.kind === 'tool_call' && step.status === 'succeeded')).toHaveLength(3);
  expect(steps.at(-1)?.output).toMatchObject({ text: 'OCEAN_PROVIDER_OK' });
  const requests = providerContract.requests.slice(initialRequests);
  expect(requests).toHaveLength(4);
  expect(requests.map(req => req.messages.filter(msg => msg.role === 'tool').length)).toEqual([0, 1, 2, 3]);
  expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'tool.requested', status: 'processed' } })).toBe(3);
 }, 20000);
 it('keeps a long current turn within the Worker budget without changing durable tool receipts', async () => {
  const initialRequests = providerContract.requests.length;
  const echo = registry.get('echo')!;
  const limit = 8192;
  const previousLimit = process.env.WORKER_CHAT_CONTEXT_TOKENS;
  const output = { text: 'Large result for the compaction diagnostic. '.repeat(420) };
  expect(countTextTokens(JSON.stringify(output))).toBeLessThan(limit / 2);
  let calls = 0;
  registry.register({ ...echo, requiresApproval: false, async execute() {
   calls += 1;
   return output;
  } });
  process.env.WORKER_CHAT_CONTEXT_TOKENS = String(limit);
  try {
   const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Current context fixture' } });
   const input = 'OCEAN_COMPACT_TASK: summarize three oversized synthetic echo results';
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input,
     metadata: { modelId: providerModelId, nonInteractive: true, sessionId: session.id, chatHistory: [] } }).expect(201);
   const runId = response.body.run.id;
   expect((await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).metadata)
    .toMatchObject({ sessionId: session.id, chatHistory: [] });
   worker.start();
   await waitFor(runId, 'succeeded');
   const steps = await db.runStep.findMany({ where: { runId, kind: 'tool_call' }, orderBy: { seq: 'asc' } });
   expect(calls).toBe(3);
   expect(steps.map(step => step.output)).toEqual([output, output, output]);
   const providerRequests = providerContract.requests.slice(initialRequests);
   const last = providerRequests.at(-1)!;
   expect(countTextTokens(JSON.stringify(last.messages))).toBeLessThanOrEqual(limit);
   const summaries = providerRequests.filter(req => req.messages.some(message =>
    message.role === 'user' && message.content?.startsWith('Summarize the completed tool rounds')));
   expect(summaries).toHaveLength(1);
   expect(countTextTokens(JSON.stringify(summaries[0].messages))).toBeLessThan(limit / 2 + 32);
   const retried = providerContract.droppedCompactions.at(-1);
   expect(retried?.messages).toEqual(last.messages);
   expect(last.messages.some(message => message.role === 'user' && message.content?.includes(input))).toBe(true);
   const toolResults = last.messages.filter(message => message.role === 'tool');
   expect(toolResults.map(message => message.tool_call_id)).toContain('provider-echo-3');
   expect(toolResults.length).toBeLessThan(3);
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'tool.requested', status: 'processed' } })).toBe(3);
   const { totals } = await runService.getSessionTokenUsage(session.id, userId, providerModelId, []);
   expect(totals).toMatchObject({ inputTokens: 60, outputTokens: 25, measuredCalls: 5 });
   const publicSteps = await request(app.getHttpServer()).get(`/api/runs/${runId}/steps`)
    .auth(auth(), { type: 'bearer' }).expect(200);
   expect(JSON.stringify(publicSteps.body)).not.toContain('toolContextCompaction');
  } finally {
   worker.stop();
   registry.register(echo);
   if (previousLimit === undefined) delete process.env.WORKER_CHAT_CONTEXT_TOKENS;
   else process.env.WORKER_CHAT_CONTEXT_TOKENS = previousLimit;
  }
 }, 45000);
 it('routes legacy Gateway plain chat separately from an already queued durable Run', async () => {
  const config = jest.spyOn(chatConfig, 'get').mockReturnValue('true');
  const fallback = jest.spyOn(legacyChat, 'streamResponse').mockImplementation(async (_messages, _ctx, _model, _session, write) => {
   write?.({ type: 'start' });
   write?.({ type: 'text-start', id: 'legacy-fixture' });
   write?.({ type: 'text-delta', id: 'legacy-fixture', delta: 'Plain legacy reply' });
   write?.({ type: 'text-end', id: 'legacy-fixture' });
   write?.({ type: 'finish', finishReason: 'stop' });
  });
  const post = () => request(app.getHttpServer()).post('/api/chat')
   .auth(auth(), { type: 'bearer' }).timeout({ deadline: 10000 });
  const base = { text: 'Plain legacy request', stream: true };
  try {
   const input = 'Gateway ingress switch queued Run fixture';
   const before = providerContract.requests.length;
   const created = await request(app.getHttpServer()).post('/api/runs')
    .auth(auth(), { type: 'bearer' }).send({ space: { id: spaceId, type: 'work' },
     input, metadata: { modelId: providerModelId, maxTurns: 1, toolNames: [] } }).expect(201);
   expect(created.body.run.status).toBe('queued');
   const runId = created.body.run.id;
   const delivery = await db.outboxEvent.findFirstOrThrow({
    where: { aggregateId: runId, topic: 'run.requested', status: 'pending' },
   });
   config.mockReturnValue('false');
   const runsBefore = await db.agentRun.count({ where: { userId } });
   for (const options of [{ nonInteractive: true }, { sdkApproval: true },
    { toolNames: [] }, { systemPrompt: 'Replacement fixture' }, { appendSystemPrompt: 'Addendum fixture' }]) {
    const response = await post().send({ ...base, ...options }).expect(400);
    expect(response.body.message).toBe('Non-interactive execution requires Gateway Run mode.');
   }
   expect(fallback).not.toHaveBeenCalled();
   const response = await post().send(base).expect(200);
   expect(response.headers['content-type']).toContain('text/event-stream');
   expect(response.text).toContain('Plain legacy reply');
   expect(fallback).toHaveBeenCalledTimes(1);
   expect(fallback.mock.calls[0][0]).toEqual([{ role: 'user', content: 'Plain legacy request' }]);
   expect(await db.agentRun.count({ where: { userId } })).toBe(runsBefore);
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'queued' });
   expect(providerContract.requests.slice(before)).toHaveLength(0);

   worker.start();
   await waitFor(runId, 'succeeded');
   const deadline = Date.now() + 4000;
   while ((await db.outboxEvent.findUniqueOrThrow({ where: { id: delivery.id } })).status !== 'processed') {
    if (Date.now() > deadline) throw new Error('Worker did not settle the original durable delivery');
    await new Promise(resolve => setTimeout(resolve, 25));
   }
   const calls = providerContract.requests.slice(before);
   expect(calls).toHaveLength(1);
   expect(calls[0].messages.some(message => message.role === 'user' && message.content?.includes(input))).toBe(true);
   expect(await db.runStep.count({ where: { runId, kind: 'model_call', status: 'succeeded' } })).toBe(1);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
   expect(await db.agentRun.count({ where: { userId } })).toBe(runsBefore);
   expect(fallback).toHaveBeenCalledTimes(1);
  } finally {
   worker.stop();
   config.mockRestore();
   fallback.mockRestore();
  }
 }, 15000);
 it('carries an explicitly selected owned skill into the durable chat model request', async () => {
  const marker = 'OCEAN_SELECTED_SKILL_FIXTURE_GUIDANCE';
  const slug = `owned-probe-${randomUUID()}`;
  const session = await db.session.create({ data: { userId, spaceId, channel: 'web', title: 'Skill fixture' } });
  await db.skill.create({ data: { slug, name: '私有技能示例', userId, isPublic: false, content: marker, tags: [], triggerKws: [] } });
  const before = providerContract.requests.length;
  try {
   worker.start();
   await request(app.getHttpServer()).post('/api/chat').auth(auth(), { type: 'bearer' })
    .send({ modelId: providerModelId, sessionId: session.id, messages: [
     { role: 'user', parts: [{ type: 'skill', name: 'historical-unavailable-skill', provider: 'ocean' }, { type: 'text', text: 'Previous task' }] },
     { role: 'user', parts: [{ type: 'skill', name: '私有技能示例', provider: 'ocean' }, { type: 'text', text: 'Summarize the selected fixture.' }] },
    ], toolNames: [], stream: true }).timeout({ deadline: 10000 }).expect(200);
   const providerRequests = providerContract.requests.slice(before);
   expect(providerRequests).toHaveLength(1);
   expect(JSON.stringify(providerRequests[0].messages)).toContain(marker);
   expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).activeSkillId).toBe('私有技能示例');

   await request(app.getHttpServer()).post('/api/chat').auth(auth(), { type: 'bearer' })
    .send({ modelId: providerModelId, sessionId: session.id, skillIds: ['unavailable-current-selection'],
     messages: [{ role: 'user', content: 'A distinct request' }], toolNames: [] })
    .timeout({ deadline: 10000 }).expect(200);
   expect(providerContract.requests.slice(before)).toHaveLength(1);
   expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).activeSkillId).toBe('私有技能示例');
  } finally {
   worker.stop();
   await db.skill.delete({ where: { slug } });
  }
 }, 15000);
 // Administrator-managed activation is deliberately non-expanding. Exercise the
 // intersection path here; the transport regression below exercises explicit Run activation.
 function restrictFixtureSkillsToManagedPolicy(slugs: readonly string[]): () => void {
  const name = 'OCEAN_MANAGED_SETTINGS_PATH';
  const oldPath = process.env[name];
  const path = resolve(policyHome, `managed-skill-fixture-${randomUUID()}.json`);
  writeFileSync(path, JSON.stringify({
   allowManagedPermissionRulesOnly: true,
   allow: slugs.map(slug => `Skill(${slug})`),
  }), { mode: 0o600 });
  process.env[name] = path;
  return () => {
   if (oldPath === undefined) delete process.env[name];
   else process.env[name] = oldPath;
   rmSync(path, { force: true });
  };
 }
 it.each([
  ['absent', {}, ['echo']],
  ['intersecting', { 'allowed-tools': ['echo', 'file_read'] }, ['echo']],
  ['empty', { 'allowed-tools': [] }, []],
  ['disjoint', { 'allowed-tools': ['counter.increment'] }, []],
 ])('enforces non-expanding selected Skill policy with a %s second scope in Worker', async (_label, manifest, expectedTools) => {
  const slug = `approval-skill-${randomUUID()}`;
  const additionalSlug = `scope-skill-${randomUUID()}`;
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  await db.skill.create({ data: { slug, name: 'Approval fixture', userId, isPublic: false,
   content: 'Additional review guidance', manifest: { 'allowed-tools': 'echo', 'requires-approval': 'echo' }, tags: [], triggerKws: [] } });
  await db.skill.create({ data: { slug: additionalSlug, name: 'Additional scope fixture', userId,
   isPublic: false, content: 'Additional scope fixture guidance', manifest, tags: [], triggerKws: [] } });
  registry.register({ ...echo, requiresApproval: false, execute });
  const before = providerContract.requests.length;
  const restorePolicy = restrictFixtureSkillsToManagedPolicy([slug, additionalSlug]);
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Selected skill approval fixture',
     metadata: { modelId: providerModelId, nonInteractive: true, selectedSkillRefs: [slug, additionalSlug], toolNames: ['echo', 'counter.increment'] } }).expect(201);
   const runId = response.body.run.id;
   await db.skill.update({ where: { slug }, data: { content: 'Revised guidance not selected at Run creation' } });
   worker.start();
   await waitFor(runId, 'succeeded');
   expect(execute).not.toHaveBeenCalled();
   const requests = providerContract.requests.slice(before);
   expect(requests[0].tools?.map(tool => tool.function.name) ?? []).toEqual(expectedTools);
   expect(requests.every(req => JSON.stringify(req.messages).includes('Additional review guidance'))).toBe(true);
   expect(requests.every(req => !JSON.stringify(req.messages).includes('Revised guidance'))).toBe(true);
   if (expectedTools.length) {
    expect(requests.at(-1)?.messages.find(message => message.role === 'tool')?.content).toContain('requires approval');
   } else {
    expect(requests).toHaveLength(1);
    expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'tool.requested' } })).toBe(0);
   }
  } finally {
   worker.stop();
   restorePolicy();
   registry.register(echo);
   await db.skill.deleteMany({ where: { slug: { in: [slug, additionalSlug] } } });
  }
 }, 15000);
 it('continues a legacy selected Skill from restrictive frozen metadata without reopening activation', async () => {
  const slug = `historical-skill-${randomUUID()}`;
  const guidance = 'OCEAN_HISTORICAL_SELECTION_FROZEN_GUIDANCE';
  const current = 'OCEAN_CURRENT_CATALOG_GUIDANCE_NOT_BOUND_TO_RUN';
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  const before = providerContract.requests.length;
  // The queued Run predates selection binding identities, not the saved
  // restricted tool list and mandatory approval snapshot. Seed that exact
  // historical database shape instead of asking today's API to forge it.
  const metadata = {
   modelId: providerModelId, nonInteractive: true, toolNames: ['echo'],
   selectedSkillGuidance: JSON.stringify([{ skill: slug, content: guidance }]),
   selectedSkillApprovalTools: ['echo'],
  };
  const run = await db.$transaction(async tx => {
   const historical = await tx.agentRun.create({ data: {
    userId, spaceId, spaceType: 'work', status: 'queued', input: 'Selected skill approval fixture', metadata,
   } });
   await new OutboxService(db).enqueueRunRequested(tx, { version: 1, runId: historical.id, userId });
   return historical;
  });
  await db.skill.create({ data: { slug, name: 'New catalog entry', userId, isPublic: false,
   content: current, manifest: { 'allowed-tools': ['counter.increment'] }, tags: [], triggerKws: [] } });
  registry.register({ ...echo, requiresApproval: false, execute });
  try {
   worker.start();
   await waitFor(run.id, 'succeeded');
   const requests = providerContract.requests.slice(before);
   expect(requests).toHaveLength(2);
   for (const req of requests) {
    expect(req.tools?.map(tool => tool.function.name)).toEqual(['echo']);
    expect(JSON.stringify(req.messages)).toContain(guidance);
    expect(JSON.stringify(req.messages)).not.toContain(current);
   }
   expect(requests.at(-1)?.messages.find(message => message.role === 'tool')?.content).toContain('requires approval');
   expect((await db.agentRun.findUniqueOrThrow({ where: { id: run.id } })).metadata).toEqual(metadata);
   expect(await db.runApproval.count({ where: { runId: run.id, toolName: 'skill.activate_selection' } })).toBe(0);
   const attempts = await db.runStep.findMany({ where: { runId: run.id, kind: 'tool_call' }, select: { output: true } });
   expect(attempts).toEqual([{ output: { error: expect.stringContaining('requires approval') } }]);
   expect(await db.auditLog.count({ where: { runId: run.id, action: 'tool.execute' } })).toBe(0);
   expect(execute).not.toHaveBeenCalled();
  } finally {
   worker.stop();
   registry.register(echo);
   await db.skill.delete({ where: { slug } });
  }
 }, 15000);

 it('preserves a local YAML import tool policy when the selected Skill reaches Worker', async () => {
  const slug = `yaml-policy-${randomUUID()}`;
  const guidance = 'Imported YAML policy fixture guidance';
  const fileContent = [
   '---', `name: ${slug}`, 'description: Offline fixture',
   'allowed-tools: [echo, file_read]', 'requires-approval: [echo]', '---', guidance,
  ].join('\n');
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  const requestStart = providerContract.requests.length;
  registry.register({ ...echo, requiresApproval: false, execute });
  const restorePolicy = restrictFixtureSkillsToManagedPolicy([slug]);
  try {
   const imported = await request(app.getHttpServer()).post('/api/skills/import')
    .auth(auth(), { type: 'bearer' }).send({ source: 'local', fileContent }).expect(201);
   expect(imported.body.success).toBe(true);
   expect((await db.skill.findUniqueOrThrow({ where: { slug } })).manifest).toMatchObject({
    'allowed-tools': ['echo', 'file_read'], 'requires-approval': ['echo'],
   });
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Imported YAML selected skill fixture',
     metadata: { modelId: providerModelId, nonInteractive: true, selectedSkillRefs: [slug],
      toolNames: ['echo', 'counter.increment'] } }).expect(201);
   worker.start();
   await waitFor(response.body.run.id, 'succeeded');
   const requests = providerContract.requests.slice(requestStart);
   expect(requests).toHaveLength(2);
   expect(requests[0].tools?.map(tool => tool.function.name)).toEqual(['echo']);
   expect(requests.every(req => JSON.stringify(req.messages).includes(guidance))).toBe(true);
   expect(requests.at(-1)?.messages.find(message => message.role === 'tool')?.content).toContain('requires approval');
   expect(execute).not.toHaveBeenCalled();
  } finally {
   worker.stop();
   restorePolicy();
   registry.register(echo);
   await db.skill.deleteMany({ where: { slug } });
  }
 }, 15000);
 it('closes a pending session-history summary when its Run is cancelled', async () => {
  const marker = 'Hold provider until interrupted: prior session summary';
  const priorLimit = process.env.WORKER_CHAT_CONTEXT_TOKENS;
  process.env.WORKER_CHAT_CONTEXT_TOKENS = '8192';
  const before = providerContract.requests.length;
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(marker));
  const until = async (condition: () => boolean, explanation: string, millis = 2500) => {
   const deadline = Date.now() + millis;
   while (!condition()) {
    if (Date.now() >= deadline) throw new Error(explanation);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  try {
   const session = await db.session.create({ data: { spaceId, userId, channel: 'web', title: 'History compaction fixture' } });
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Continue from the recent turn.',
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: [], sessionId: session.id, chatHistory: [
      { id: 'old-user', parentId: null, role: 'user', text: `${marker} ${'archived content '.repeat(3000)}` },
      { id: 'old-reply', parentId: 'old-user', role: 'assistant', text: 'archived answer '.repeat(3000) },
      { id: 'recent-user', parentId: 'old-reply', role: 'user', text: 'Recent topic' },
      { id: 'recent-reply', parentId: 'recent-user', role: 'assistant', text: 'Recent answer' },
     ] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'The session summary request never opened');
   expect(providerContract.requests.find(matching)?.messages[0].content).toMatch(/^Summarize the historical conversation/);
   const step = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'model_call', status: 'started' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(matching), 'Cancelled session summary kept the provider stream open');
   const run = await db.agentRun.findUniqueOrThrow({ where: { id: runId } });
   expect(run.status).toBe('cancelled');
   expect(run.metadata).not.toHaveProperty('chatCompaction');
   expect(await db.runStep.findUnique({ where: { id: step.id } })).toMatchObject({ status: 'interrupted', output: null });
   expect(providerContract.requests.slice(before)).toHaveLength(1);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
  } finally {
   worker.stop();
   if (priorLimit === undefined) delete process.env.WORKER_CHAT_CONTEXT_TOKENS;
   else process.env.WORKER_CHAT_CONTEXT_TOKENS = priorLimit;
  }
 }, 22000);
 it('withholds the provider while a persisted tool delivery is still outstanding', async () => {
  const initialRequests = providerContract.requests.length;
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Outstanding tool delivery fixture',
    metadata: { modelId: providerModelId, nonInteractive: true } }).expect(201);
  const runId = response.body.run?.id ?? response.body.id;
  const outbox = new OutboxService(db);
  await db.$transaction(async tx => {
   await outbox.enqueueToolRequested(tx, { version: 1, runId, userId,
    toolCall: { id: 'pending-echo', name: 'echo', input: { text: 'pending' }, idempotencyKey: 'pending-echo' } });
   await tx.outboxEvent.updateMany({ where: { aggregateId: runId, topic: 'tool.requested' },
    data: { availableAt: new Date(Date.now() + 60_000) } });
  });
  worker.start();
  try {
   const deadline = Date.now() + 8000;
   while (!await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested', status: 'processed' } })) {
    if (Date.now() > deadline) throw new Error('Worker did not evaluate the pending delivery');
    await new Promise(resolve => setTimeout(resolve, 50));
   }
   expect(providerContract.requests).toHaveLength(initialRequests);
   expect(await db.runStep.count({ where: { runId, kind: 'model_call' } })).toBe(0);
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'tool.requested', status: 'pending' } })).toBe(1);
  } finally {
   worker.stop();
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await db.outboxEvent.deleteMany({ where: { aggregateId: runId, topic: 'tool.requested' } });
  }
 }, 12000);
 async function waitFor(runId: string, status: string) {
  const deadline = Date.now() + 12000;
  while ((await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).status !== status) {
   if (Date.now() > deadline) {
    const run = await db.agentRun.findUniqueOrThrow({ where: { id: runId } });
    const steps = await db.runStep.findMany({ where: { runId }, orderBy: { seq: 'asc' },
     select: { kind: true, status: true, error: true } });
    throw new Error(`Run ${runId} never reached ${status}; actual=${run.status}; steps=${JSON.stringify(steps)}`);
   }
   await new Promise(resolve => setTimeout(resolve, 100));
  }
 }
 it('durably retries a dropped provider continuation without re-executing its committed tool', async () => {
  const echo = registry.get('echo')!;
  const file = resolve(policyHome, 'provider-retry-effect');
  const input = 'OCEAN_TRANSPORT_RETRY: continue after the first committed tool';
  const slug = `retry-skill-${randomUUID()}`;
  const originalGuidance = 'Original selected retry guidance';
  const revisedGuidance = 'Revised guidance for a future Run only';
  await db.skill.create({ data: { slug, name: 'Retry fixture', userId, isPublic: false,
   content: originalGuidance, manifest: { 'allowed-tools': 'echo' }, tags: [], triggerKws: [] } });
  let executions = 0;
  registry.register({ ...echo, requiresApproval: false, async execute(args) {
   executions++;
   writeFileSync(file, (existsSync(file) ? readFileSync(file, 'utf8') : '') + String(args.text) + '\n');
   await db.skill.update({ where: { slug }, data: {
    content: revisedGuidance, manifest: { 'allowed-tools': 'counter.increment' },
   } });
   return echo.execute(args);
  } });
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input,
     metadata: { modelId: providerModelId, nonInteractive: true, maxTurns: 2, selectedSkillRefs: [slug], toolNames: ['echo'] } }).expect(201);
   const runId = response.body.run.id;
    const originalBinding = (await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).metadata;
    expect(originalBinding).toMatchObject({ selectedSkillBindings: [{ source: 'registry', slug,
      revision: expect.stringMatching(/^[a-f0-9]{64}$/), allowedTools: ['echo'] }] });
   worker.start();
   await waitFor(runId, 'waiting_for_approval');
   const activation = await db.runApproval.findFirstOrThrow({ where: {
    runId, toolName: 'skill.activate_selection', status: 'pending', scope: 'once',
   } });
   expect(activation.args).toMatchObject({
    skills: [expect.objectContaining({ skill: slug, revision: expect.stringMatching(/^[a-f0-9]{64}$/) })],
   });
   expect(await db.runStep.count({ where: { runId, kind: 'model_call' } })).toBe(0);
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'tool.requested' } })).toBe(0);
   expect(executions).toBe(0);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${activation.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved', scope: 'once' }).expect(201);
   await waitFor(runId, 'succeeded');
    expect((await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).metadata).toMatchObject({
      selectedSkillBindings: (originalBinding as { selectedSkillBindings: unknown }).selectedSkillBindings,
    });
   const tools = await db.runStep.findMany({ where: { runId, kind: 'tool_call' } });
   expect(tools).toMatchObject([{ status: 'succeeded', output: { text: 'provider-round-trip' } }]);
   expect(executions).toBe(1);
   expect(readFileSync(file, 'utf8')).toBe('provider-round-trip\n');
   expect(await db.auditLog.count({ where: { runId, action: 'tool.execute' } })).toBe(1);

   const requests = providerContract.requests.filter(req => req.messages.some(m =>
    m.role === 'user' && m.content?.includes(input)));
   expect(requests).toHaveLength(3);
   expect((await db.skill.findUniqueOrThrow({ where: { slug } })).content).toBe(revisedGuidance);
   for (const req of requests) {
    const messages = JSON.stringify(req.messages);
    expect(messages).toContain(originalGuidance);
    expect(messages).not.toContain(revisedGuidance);
    expect(req.tools?.map(tool => tool.function.name)).toEqual(['echo']);
   }
   expect(providerContract.droppedContinuations).toEqual([requests[1]]);
   const resultFrom = (req: typeof requests[number]) => req.messages.filter(m => m.role === 'tool');
   expect(resultFrom(requests[0])).toEqual([]);
   expect(resultFrom(requests[1])).toHaveLength(1);
   expect(resultFrom(requests[2])).toEqual(resultFrom(requests[1]));

   const models = await db.runStep.findMany({ where: { runId, kind: 'model_call' }, orderBy: { seq: 'asc' } });
   expect(models.map(step => step.status)).toEqual(['succeeded', 'failed', 'succeeded']);
   expect(models[1].error).toMatch(/model call failed:/);
   expect(models[2].output).toMatchObject({ text: 'OCEAN_PROVIDER_OK' });
   const retry = await db.outboxEvent.findFirstOrThrow({
    where: { aggregateId: runId, topic: 'run.requested', attempts: 2 },
   });
   expect(retry.lastError).toMatch(/model call failed:/);
   const deadline = Date.now() + 5000;
   while ((await db.outboxEvent.findUniqueOrThrow({ where: { id: retry.id } })).status !== 'processed') {
    if (Date.now() > deadline) throw new Error('Retried continuation was not acknowledged');
    await new Promise(resolve => setTimeout(resolve, 25));
   }
   const events = await new PrismaRuntimeEventStore(db).read(runId);
   expect(events.filter(event => event.type === 'tool.prepared').map(event => event.invocation.id))
    .toEqual(['provider-echo']);
   expect(events.filter(event => event.type === 'tool.settled').map(event => event.invocationId))
    .toEqual(['provider-echo']);
  } finally {
   worker.stop();
   registry.register(echo);
   rmSync(file, { force: true });
   await db.skill.delete({ where: { slug } });
  }
 }, 25000);

 it('requires a persisted session approval before tool execution and resumes via HTTP', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  try {
   const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Approval fixture' } });
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 approved', metadata: { sessionId: session.id } }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   worker.start();
   await waitFor(runId, 'waiting_for_approval');
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   expect(approval.policyVersion).toBeTruthy();
   expect(approval.argsHash).toBeTruthy();
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(0);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${approval.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved', scope: 'session' }).expect(201);
   await waitFor(runId, 'succeeded');
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ scope: 'session', status: 'approved' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(1);
  } finally { worker.stop(); registry.register(echo); }
 }, 15000);
 (process.env.OCEAN_BROWSER_GATEWAY_TEST === '1' ? it : it.skip)('recovers real persisted approvals through Web and Electron ChatSession', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  const sessions: Record<string, string> = {};
  const runs: string[] = [];
  const before = providerContract.requests.length;
  const credential = jwt.sign({ sub: userId, workId: userId }, { expiresIn: '15m' });
  try {
   worker.start();
   for (const host of ['web', 'desktop']) {
    const session = await db.session.create({ data: { userId, spaceId, channel: host, title: 'Browser approval fixture' } });
    const message = await db.message.create({ data: { sessionId: session.id, role: 'user', content: 'Recover persisted approval ' + host } });
    sessions[host] = session.id;
    const response = await request(app.getHttpServer()).post('/api/runs').auth(credential, { type: 'bearer' })
     .send({ space: { id: spaceId, type: 'work' }, input: message.content,
      metadata: { sessionId: session.id, chatUserMessageId: message.id, modelId: providerModelId } }).expect(201);
    const runId = response.body.run.id;
    runs.push(runId);
    await waitFor(runId, 'waiting_for_approval');
    expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(0);
    const pending = await request(app.getHttpServer()).get('/api/chat/sessions/' + session.id + '/pending-interaction')
     .auth(credential, { type: 'bearer' }).expect(200);
    expect(pending.body.interaction).toMatchObject({ kind: 'approval', data: { runId, toolName: 'echo' } });
   }
   for (const host of ['web', 'desktop']) {
    const session = await db.session.create({ data: { userId, spaceId, channel: host, title: 'Browser inquiry fixture' } });
    const message = await db.message.create({ data: { sessionId: session.id, role: 'user', content: 'OCEAN_BROWSER_INQUIRY ' + host } });
    sessions[host + 'Inquiry'] = session.id;
    const response = await request(app.getHttpServer()).post('/api/runs').auth(credential, { type: 'bearer' })
     .send({ space: { id: spaceId, type: 'work' }, input: message.content,
      metadata: { sessionId: session.id, chatUserMessageId: message.id, modelId: providerModelId } }).expect(201);
    await waitFor(response.body.run.id, 'waiting_for_input');
    const pending = await request(app.getHttpServer()).get('/api/chat/sessions/' + session.id + '/pending-interaction')
     .auth(credential, { type: 'bearer' }).expect(200);
    expect(pending.body.interaction).toMatchObject({ kind: 'inquiry', data: { runId: response.body.run.id } });
    const stream = await db.session.create({ data: { userId, spaceId, channel: host, title: 'Browser stream fixture' } });
    sessions[host + 'Stream'] = stream.id;
   }
   // Jest supplies NODE_ENV=test and JEST_WORKER_ID to its children. Browser
   // development servers must instead use their normal development environment.
   const browserEnv: NodeJS.ProcessEnv = { ...process.env, OCEAN_GATEWAY_URL: await app.getUrl(),
    OCEAN_BROWSER_TEST_TOKEN: credential, OCEAN_BROWSER_TEST_SPACE: spaceId,
    OCEAN_BROWSER_TEST_WEB_SESSION: sessions.web, OCEAN_BROWSER_TEST_DESKTOP_SESSION: sessions.desktop,
    OCEAN_BROWSER_TEST_SCENARIOS: JSON.stringify(sessions) };
   delete browserEnv.NODE_ENV;
   delete browserEnv.JEST_WORKER_ID;
   const report = (stdout = '', stderr = '') => {
    process.stdout.write(stdout.replaceAll(credential, '[fixture-token]'));
    process.stderr.write(stderr.replaceAll(credential, '[fixture-token]'));
   };
   try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['scripts/engineering/browser/run.mjs'], {
     cwd: resolve(__dirname, '../../..'), env: browserEnv,
     timeout: 420000, maxBuffer: 16 * 1024 * 1024,
    });
    report(stdout, stderr);
   } catch (error) {
    const failure = error as Error & { stdout?: string; stderr?: string; code?: string | number; signal?: string; killed?: boolean };
    report(failure.stdout, failure.stderr);
    throw new Error('Browser acceptance failed: exit=' + String(failure.code) +
     ' signal=' + String(failure.signal) + ' killed=' + String(failure.killed));
   }
   for (const runId of runs) {
    await waitFor(runId, 'succeeded');
    expect(await db.runApproval.findFirstOrThrow({ where: { runId } })).toMatchObject({ status: 'approved', scope: 'once' });
    expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(1);
    const events = await new PrismaRuntimeEventStore(db).read(runId);
    expect(events.map(event => event.type)).toContain('run.completion_verified');
   }
   for (const host of ['web', 'desktop']) {
    for (const kind of ['Inquiry', 'Stream']) {
     const sessionId = sessions[host + kind];
     const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: sessionId } } });
     await waitFor(run.id, 'succeeded');
     if (kind === 'Inquiry') {
      const step = await db.runStep.findFirstOrThrow({ where: { runId: run.id, kind: 'tool_call', checkpoint: { path: ['inquiry'], equals: true } } });
      expect(step).toMatchObject({ status: 'succeeded', output: { status: 'answered', answers: { 'Choose a color': 'Blue' } } });
     }
     expect(await db.message.count({ where: { sessionId, role: 'assistant', content: 'OCEAN_PROVIDER_OK' } })).toBe(1);
     expect((await new PrismaRuntimeEventStore(db).read(run.id)).map(event => event.type)).toContain('run.completion_verified');
    }
   }
   expect(providerContract.requests.slice(before)).toHaveLength(10);
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 480000);
 
 it('cancels a queued Run and retries it through the persisted queue', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'cancel then retry' }).expect(201);
  const runId = response.body.run?.id ?? response.body.id;
  await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
  expect(await db.runStep.count({ where: { runId } })).toBe(0);
  await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  worker.start();
  await waitFor(runId, 'succeeded');
  worker.stop();
 }, 15000);

 it('persists portable Agent Core events in PostgreSQL without sharing legacy event sequences', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'runtime core event isolation' }).expect(201);
  const runId = response.body.run?.id ?? response.body.id;
  const store = new PrismaRuntimeEventStore(db);
  const at = new Date().toISOString();
  await expect(store.append(runId, 0, [{ type: 'run.created', runId, at, sessionId: 'session-core', schemaVersion: 1 }])).resolves.toBe(1);
  await expect(store.append(runId, 1, [{ type: 'run.transitioned', runId, at, from: 'created', to: 'preparing_context' }])).resolves.toBe(2);
  expect((await store.read(runId)).map(event => event.type)).toEqual(['run.created', 'run.transitioned']);
  await expect(store.append(runId, 1, [{ type: 'run.transitioned', runId, at, from: 'created', to: 'preparing_context' }])).rejects.toThrow('revision conflict');
 }, 15000);

 it('rejects an unrecognized persisted tool outcome through the real PostgreSQL reader', async () => {
  const at = '2026-01-01T00:00:00.000Z';
  const row = await db.agentRun.create({ data: { userId, spaceId, spaceType: 'work', input: 'Journal validation', status: 'paused' } });
  const runId = row.id;
  const transition = (from: string, to: string) => ({ type: 'run.transitioned', runId, at, from, to });
  const prefix = [{ type: 'run.created', runId, at }, transition('created', 'preparing_context'),
   transition('preparing_context', 'calling_model'), transition('calling_model', 'validating_tools'),
   transition('validating_tools', 'executing_tools'), { type: 'tool.prepared', runId, at,
    invocation: { id: 'fixture', runId, toolName: 'echo', input: {},
     inputDigest: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a', host: 'remote' } }];
  const settlement = { type: 'tool.settled', runId, at, invocationId: 'fixture', outcome: 'unrecognized' };
  await db.runtimeCoreEvent.createMany({ data: [...prefix, settlement].map((payload, index) => ({
   runId, sequence: index + 1, payload,
  })) });
  const store = new PrismaRuntimeEventStore(db);
  await expect(store.read(runId)).rejects.toThrow('Invalid tool settlement outcome');
  await db.runtimeCoreEvent.updateMany({ where: { runId, sequence: prefix.length + 1 },
   data: { payload: { ...settlement, outcome: 'unknown' } } });
  await expect(store.read(runId)).resolves.toHaveLength(prefix.length + 1);
  await db.runtimeCoreEvent.create({ data: { runId, sequence: prefix.length + 2, payload: {
   type: 'tool.unrecognized', runId, at, invocationId: 'fixture', outcome: 'succeeded',
  } } });
  await expect(store.read(runId)).rejects.toThrow('Unknown runtime event type');
  await db.runtimeCoreEvent.deleteMany({ where: { runId, sequence: prefix.length + 2 } });
  await db.runtimeCoreEvent.updateMany({ where: { runId, sequence: 1 },
   data: { payload: { ...prefix[0], schemaVersion: 2 } } });
  await expect(store.read(runId)).rejects.toThrow('Unsupported runtime event schema');

 });
 it('round trips a valid prepared invocation when PostgreSQL normalizes object key order', async () => {
  const row = await db.agentRun.create({ data: { userId, spaceId, spaceType: 'work', input: 'Fixture input order', status: 'paused' } });
  const runId = row.id;
  const { AgentRuntime } = await import('@ocean/core');
  const store = new PrismaRuntimeEventStore(db);
  const runtime = new AgentRuntime(store, { execute: async () => { throw new Error('No tools in this storage-only fixture'); } });
  await runtime.create(runId);
  for (const phase of ['preparing_context', 'calling_model', 'validating_tools', 'executing_tools'] as const)
   await runtime.transition(runId, phase);
  const input = { longerField: 'fixture', x: 1, nested: { descriptive: true, z: 2 } };
  await runtime.prepareTool(runId, { runId, id: 'fixture', toolName: 'echo', host: 'remote', input,
   inputDigest: (await import('node:crypto')).createHash('sha256').update(JSON.stringify(input)).digest('hex') });
  const persisted = await runtime.snapshot(runId);
  expect(persisted.pendingTools).toEqual({ fixture: 'prepared' });
  const raw = await db.runtimeCoreEvent.findFirstOrThrow({ where: { runId }, orderBy: { sequence: 'desc' } });
  const encoded = raw.payload as import('@prisma/client').Prisma.InputJsonObject;
  expect(encoded.preparedInputJson).toBe(JSON.stringify(input));
  await db.runtimeCoreEvent.update({ where: { id: raw.id }, data: { payload: {
   ...encoded, preparedInputJson: JSON.stringify({ ...input, x: 42 }),
  } } });
  await expect(store.read(runId)).rejects.toThrow('Persisted tool input does not match its JSON encoding');
  await db.runtimeCoreEvent.update({ where: { id: raw.id }, data: { payload: {
   ...encoded, preparedInputJson: JSON.stringify({ x: 1, longerField: 'fixture', nested: input.nested }),
  } } });
  await expect(store.read(runId)).rejects.toThrow('Tool invocation digest mismatch');
 });
 it('recovers a persisted stale running Run during Worker startup', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'recover abandoned execution' }).expect(201);
  const runId = response.body.run?.id ?? response.body.id;
  await db.agentRun.update({ where: { id: runId }, data: {
   status: 'running', executionToken: 'dead-worker', executionJobId: 'lost-job', executionAttempt: 1,
   updatedAt: new Date(Date.now() - 600000),
  } });
  await db.outboxEvent.deleteMany({ where: { aggregateId: runId } });
  await worker.onModuleInit();
  await waitFor(runId, 'succeeded');
  // Run completion and outbox acknowledgement are distinct persisted writes.
  // Wait for the delivery acknowledgement instead of racing the Worker.
  const acknowledgementDeadline = Date.now() + 5000;
  while (await db.outboxEvent.count({ where: { aggregateId: runId, status: 'processed' } }) !== 1) {
   if (Date.now() > acknowledgementDeadline) throw new Error('Recovered outbox delivery was not acknowledged');
   await new Promise(resolve => setTimeout(resolve, 50));
  }
  worker.stop();
  expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ executionToken: null });
  expect(await db.outboxEvent.count({ where: { aggregateId: runId, status: 'processed' } })).toBe(1);
  expect(await db.runStep.count({ where: { runId, kind: 'model_call', status: 'succeeded' } })).toBe(1);
 }, 15000);

 it('keeps a stale-looking active Run until its actual Worker lease expires', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Recovery lease fixture', metadata: { toolNames: [] } }).expect(201);
  const runId = response.body.run.id;
  const started = await db.runStep.create({ data: { runId, seq: 1, kind: 'tool_call', status: 'started',
   input: { id: 'lease-fixture', name: 'echo', input: {}, idempotencyKey: 'lease-fixture' } } });
  const token = `owner-${randomUUID()}`;
  const before = providerContract.requests.length;
  try {
   const outbox = new OutboxService(db);
   const leased = (await outbox.claimRunRequests('local-active-owner', 100, 30_000))
    .find(job => job.payload.runId === runId);
   if (!leased) throw new Error('Fixture failed to claim the Run delivery');
   expect(await db.$transaction(tx => claimRun(tx, leased, token, 30_000))).toBe(true);
   await db.agentRun.update({ where: { id: runId }, data: { status: 'running', updatedAt: new Date(Date.now() - 600_000) } });
   const priorEvents = await db.runEvent.count({ where: { runId } });
   await worker['recoverStaleRuns']();
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'running', executionToken: token });
   expect(await db.runStep.findUniqueOrThrow({ where: { id: started.id } })).toMatchObject({ status: 'started' });
   expect(await db.runEvent.count({ where: { runId } })).toBe(priorEvents);
   await db.$transaction(tx => verifyRun(tx, leased, token, 30_000));

   await db.$executeRaw`UPDATE outbox_events SET "lockedAt" = NOW() - INTERVAL '1 minute' WHERE id = ${leased.id}`;
   await worker['recoverStaleRuns']();
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'failed', executionToken: null });
   expect(await db.runStep.findUniqueOrThrow({ where: { id: started.id } })).toMatchObject({ status: 'unknown' });
   expect(await db.runEvent.count({ where: { runId } })).toBe(priorEvents + 1);
   expect(providerContract.requests.slice(before)).toHaveLength(0);
  } finally {
   await db.outboxEvent.deleteMany({ where: { aggregateId: runId } });
   await db.runStep.deleteMany({ where: { runId } });
   await db.agentRun.delete({ where: { id: runId } });
  }
 }, 12000);

 it('renews Worker delivery ownership for one lease interval using the database clock', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Renewal lease fixture', metadata: { toolNames: [] } }).expect(201);
  const runId = response.body.run.id;
  const outbox = new OutboxService(db);
  const duration = 30_000;
  try {
   const first = (await outbox.claimRunRequests('heartbeat-original', 100, duration))
    .find(job => job.payload.runId === runId);
   if (!first) throw new Error('Missing fixture lease');
   expect(await outbox.renewLease(first.id, 'heartbeat-original', duration, first.attempts)).toBe(true);
   const [age] = await db.$queryRaw<Array<{ ms: number }>>`
    SELECT (extract(epoch FROM (clock_timestamp() - "lockedAt")) * 1000)::float8 AS ms
    FROM outbox_events WHERE id = ${first.id}
   `;
   expect(age.ms).toBeGreaterThanOrEqual(-250);
   expect(age.ms).toBeLessThan(3000);
   await db.$executeRaw`UPDATE outbox_events SET "lockedAt" = NOW() - INTERVAL '31 seconds' WHERE id = ${first.id}`;
   expect(await outbox.renewLease(first.id, 'heartbeat-original', duration, first.attempts)).toBe(false);
   const second = (await outbox.claimRunRequests('heartbeat-contender', 100, duration))
    .find(job => job.id === first.id);
   expect(second?.attempts).toBe(first.attempts + 1);
   expect(await outbox.renewLease(first.id, 'heartbeat-contender', duration, first.attempts)).toBe(false);
   expect(await outbox.renewLease(first.id, 'heartbeat-contender', duration, first.attempts + 1)).toBe(true);
   expect(await outbox.renewLease(first.id, 'heartbeat-original', duration, first.attempts)).toBe(false);
  } finally {
   await db.outboxEvent.deleteMany({ where: { aggregateId: runId } });
   await db.agentRun.delete({ where: { id: runId } });
  }
 }, 12000);

 it('delivers the committed end of the Run SSE stream even when cancellation lands between polls', async () => {
  const start = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'SSE terminal race fixture', metadata: { toolNames: [] } }).expect(201);
  const id = start.body.run.id;
  let reads = 0;
  const listEvents = runService.listEvents.bind(runService);
  const spy = jest.spyOn(runService, 'listEvents').mockImplementation(async (runId, owner, after) => {
   const events = await listEvents(runId, owner, after);
   if (runId === id && ++reads === 2) {
    expect(events).toHaveLength(0);
    await request(app.getHttpServer()).post(`/api/runs/${id}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   }
   return events;
  });
  try {
   const sse = await request(app.getHttpServer()).get(`/api/runs/${id}/events`)
    .auth(auth(), { type: 'bearer' }).timeout({ deadline: 8000 }).expect(200);
   const events = await db.runEvent.findMany({ where: { runId: id }, orderBy: { sequence: 'asc' } });
   expect(events).toHaveLength(2);
   const last = events.at(-1)!;
   expect(last.payload).toMatchObject({ status: 'cancelled' });
   expect(sse.text).toContain(`id: ${last.sequence}\nevent: run`);
   expect(sse.text.indexOf('event: done')).toBeGreaterThan(sse.text.indexOf('"status":"cancelled"'));
   const reconnected = await request(app.getHttpServer()).get(`/api/runs/${id}/events`)
    .auth(auth(), { type: 'bearer' }).set('Last-Event-ID', String(last.sequence))
    .timeout({ deadline: 6000 }).expect(200);
   expect(reconnected.text).toContain('event: done');
   expect(reconnected.text).not.toContain('event: run');
  } finally {
   spy.mockRestore();
  }
 }, 18000);

 it('uses the stored event sequence to resume historic SSE rows with a stale payload sequence', async () => {
  const start = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Historic SSE cursor fixture', metadata: { toolNames: [] } }).expect(201);
  const id = start.body.run.id;
  await request(app.getHttpServer()).post(`/api/runs/${id}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  const events = await db.runEvent.findMany({ where: { runId: id }, orderBy: { sequence: 'asc' } });
  expect(events).toHaveLength(2);
  const terminal = events.at(-1)!;
  await db.runEvent.update({ where: { id: terminal.id }, data: { payload: { ...(terminal.payload as Record<string, unknown>), sequence: 0 } as any } });
  const sse = await request(app.getHttpServer()).get(`/api/runs/${id}/events`).auth(auth(), { type: 'bearer' })
   .set('Last-Event-ID', String(events[0].sequence)).timeout({ deadline: 7000 }).expect(200);
  const ids = [...sse.text.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]));
  expect(ids).toEqual([terminal.sequence]);
  expect(sse.text).toContain(`"sequence":${terminal.sequence}`);
  expect(sse.text).toContain('event: done');
 }, 13000);

 it('keeps newly written approval event IDs and sequences consistent with their database rows', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  try {
   const start = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 stream approval fixture', metadata: { toolNames: ['echo'] } }).expect(201);
   const id = start.body.run.id;
   worker.start();
   await waitFor(id, 'waiting_for_approval');
   worker.stop();
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId: id, status: 'pending' } });
   const old = await db.runEvent.findFirstOrThrow({ where: { runId: id }, orderBy: { sequence: 'desc' } });
   await request(app.getHttpServer()).post(`/api/runs/${id}/approvals/${approval.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'rejected' }).expect(201);
   const rows = await db.runEvent.findMany({
    where: { runId: id, sequence: { gt: old.sequence } }, orderBy: { sequence: 'asc' },
   });
   expect(rows).toHaveLength(2);
   for (const row of rows) expect(row.payload).toMatchObject({ id: row.id, sequence: row.sequence });
   const sse = await request(app.getHttpServer()).get(`/api/runs/${id}/events`).auth(auth(), { type: 'bearer' })
    .set('Last-Event-ID', String(old.sequence)).timeout({ deadline: 7000 }).expect(200);
   expect([...sse.text.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]))).toEqual(rows.map(row => row.sequence));
   expect(sse.text).toContain('event: done');
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 13000);

 it('acknowledges a stale model delivery on a terminal Run without repeated backoff', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Terminal delivery fixture', metadata: { toolNames: [] } }).expect(201);
  const runId = response.body.run.id;
  const outbox = new OutboxService(db);
  const before = providerContract.requests.length;
  const priorDelay = process.env.WORKER_RETRY_DELAY_MS;
  process.env.WORKER_RETRY_DELAY_MS = '10000';
  try {
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await db.$transaction(tx => outbox.enqueueRunRequested(tx, { version: 1, runId, userId }));
   const delivery = await db.outboxEvent.findFirstOrThrow({ where: { topic: 'run.requested', aggregateId: runId, status: 'pending' } });
   worker.start();
   const deadline = Date.now() + 6000;
   let settled = await db.outboxEvent.findUniqueOrThrow({ where: { id: delivery.id } });
   while (settled.attempts < 1 || settled.lockedBy) {
    if (Date.now() > deadline) throw new Error('The Worker did not settle its stale claim');
    await new Promise(resolve => setTimeout(resolve, 30));
    settled = await db.outboxEvent.findUniqueOrThrow({ where: { id: delivery.id } });
   }
   expect(settled.status).toBe('processed');
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.count({ where: { runId } })).toBe(0);
   expect(providerContract.requests.slice(before)).toHaveLength(0);
  } finally {
   worker.stop();
   if (priorDelay === undefined) delete process.env.WORKER_RETRY_DELAY_MS;
   else process.env.WORKER_RETRY_DELAY_MS = priorDelay;
   await db.outboxEvent.deleteMany({ where: { aggregateId: runId } });
   await db.agentRun.delete({ where: { id: runId } });
  }
 }, 13000);

 it('commits the Gateway final reply with the original Run before acknowledging duplicate model delivery', async () => {
  const session = await db.session.create({ data: { userId, spaceId, channel: 'web', title: 'Final reply fixture' } });
  const before = providerContract.requests.length;
  const gate = await pool.connect();
  let locked = false;
  const waitUntil = async <T>(read: () => Promise<T | undefined | null>, missing: string): Promise<T> => {
   const deadline = Date.now() + 4500;
   do {
    const value = await read();
    if (value != null) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
   } while (Date.now() < deadline);
   throw new Error(missing);
  };
  const pendingChat = request(app.getHttpServer()).post('/api/chat').auth(auth(), { type: 'bearer' })
   .send({ modelId: providerModelId, sessionId: session.id, stream: true, maxTurns: 1, toolNames: [],
    messages: [{ role: 'user', content: 'Gateway final reply commit fixture' }] })
   .timeout({ deadline: 15000 }).then(response => response);
  void pendingChat.catch(() => {});
  try {
   const run = await waitUntil(() => db.agentRun.findFirst({
    where: { userId, metadata: { path: ['sessionId'], equals: session.id } },
   }), 'Chat did not create the durable Run');
   const runtime = new PrismaRuntimeEventStore(db);
   const reply = () => db.message.findMany({ where: { sessionId: session.id, role: 'assistant' } });
   const verified = async () => (await runtime.read(run.id)).filter(event =>
    event.type === 'run.transitioned' && event.to === 'completed');
   await gate.query('BEGIN');
   locked = true;
   const { rows: [{ pid }] } = await gate.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
   await gate.query('SELECT id FROM sessions WHERE id = $1 FOR UPDATE', [session.id]);
   worker.start();
   await waitUntil(async () => (await pool.query<{ pid: number }>(
    'SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) AND query ILIKE $2',
    [pid, '%FROM sessions WHERE id%FOR UPDATE%'],
   )).rows[0], 'Worker did not reach the final reply transaction');
   expect(providerContract.requests.slice(before)).toHaveLength(1);
   expect(await reply()).toHaveLength(0);
   expect(await verified()).toHaveLength(0);
   expect(await db.runStep.count({ where: { runId: run.id, kind: 'model_call', status: 'succeeded' } })).toBe(0);
   expect((await db.agentRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('running');
   await gate.query('COMMIT');
   locked = false;

   const response = await pendingChat;
   expect(response.status).toBe(200);
   expect(response.text).toContain('OCEAN_PROVIDER_OK');
   await waitFor(run.id, 'succeeded');
   const [saved] = await reply();
   const { chatUserMessageId } = run.metadata as { chatUserMessageId: string };
   expect(typeof chatUserMessageId).toBe('string');
   expect(saved).toMatchObject({ parentId: chatUserMessageId, content: 'OCEAN_PROVIDER_OK',
    parts: [{ type: 'text', text: 'OCEAN_PROVIDER_OK', completedRunId: run.id }] });
   await db.$transaction(tx => new OutboxService(db).enqueueRunRequested(tx, { version: 1, runId: run.id, userId }));
   const lastDelivery = await db.outboxEvent.findFirstOrThrow({
    where: { aggregateId: run.id, topic: 'run.requested' }, orderBy: { createdAt: 'desc' },
   });
   await waitUntil(async () => {
    const row = await db.outboxEvent.findUniqueOrThrow({ where: { id: lastDelivery.id } });
    return row.status === 'processed' ? row : undefined;
   }, 'Worker did not acknowledge the duplicate delivery');
   expect((await reply()).map(row => row.id)).toEqual([saved.id]);
   expect(await verified()).toHaveLength(1);
   expect(await db.runStep.count({ where: { runId: run.id, kind: 'model_call', status: 'succeeded' } })).toBe(1);
   expect(providerContract.requests.slice(before)).toHaveLength(1);
  } finally {
   if (locked) await gate.query('ROLLBACK');
   gate.release();
   await Promise.allSettled([pendingChat]);
   worker.stop();
  }
 }, 25000);

 it('rolls back Gateway final completion when PostgreSQL rejects the assistant message', async () => {
  const sessionId = randomUUID();
  const session = await db.session.create({ data: { id: sessionId, userId, spaceId, channel: 'web', title: 'Final rollback fixture' } });
  const before = providerContract.requests.length;
  // The suite requires a loopback database. Only this fixture's assistant
  // inserts are rejected; the production finalization transaction still runs.
  const { rows: [{ quoted }] } = await pool.query<{ quoted: string }>('SELECT quote_literal($1::text) AS quoted', [sessionId]);
  await pool.query(`ALTER TABLE messages ADD CONSTRAINT final_reply_fixture_rollback
   CHECK ("sessionId" <> ${quoted} OR role <> 'assistant') NOT VALID`);
  try {
   worker.start();
   await request(app.getHttpServer()).post('/api/chat').auth(auth(), { type: 'bearer' })
    .send({ modelId: providerModelId, sessionId: session.id, stream: true, maxTurns: 1, toolNames: [],
     messages: [{ role: 'user', content: 'Gateway final reply rollback fixture' }] })
    .timeout({ deadline: 15000 }).expect(200);
   const run = await db.agentRun.findFirstOrThrow({ where: { userId,
    metadata: { path: ['sessionId'], equals: session.id } } });
   await waitFor(run.id, 'failed');
   const checkpoint = await db.runStep.findMany({ where: { runId: run.id }, select: { kind: true, status: true, error: true } });
   expect(checkpoint).toEqual([{ kind: 'model_call', status: 'failed', error: expect.stringContaining('final_reply_fixture_rollback') }]);
   const messages = await db.message.findMany({ where: { sessionId }, select: { role: true, content: true } });
   expect(messages).toEqual([{ role: 'user', content: 'Gateway final reply rollback fixture' }]);
   const events = await new PrismaRuntimeEventStore(db).read(run.id);
   expect(events.some(event => event.type === 'run.transitioned' && event.to === 'completed')).toBe(false);
   expect(await db.runEvent.count({ where: { runId: run.id, type: 'run.step_completed' } })).toBe(0);
   expect(await db.runEvent.count({ where: { runId: run.id, type: 'run.failed' } })).toBe(1);
   const deadline = Date.now() + 4000;
   while (!await db.outboxEvent.count({ where: { aggregateId: run.id, topic: 'run.requested', status: 'processed' } })) {
    if (Date.now() > deadline) throw new Error('Worker did not settle the terminal delivery');
    await new Promise(resolve => setTimeout(resolve, 25));
   }
   expect(await db.outboxEvent.count({ where: { aggregateId: run.id, status: 'pending' } })).toBe(0);
   expect(providerContract.requests.slice(before)).toHaveLength(1);
   expect(await db.runStep.count({ where: { runId: run.id, kind: 'tool_call' } })).toBe(0);
  } finally {
   worker.stop();
   await pool.query('ALTER TABLE messages DROP CONSTRAINT final_reply_fixture_rollback');
  }
 }, 25000);

 it('serializes HTTP retry behind an in-flight terminal model acknowledgment', async () => {
  const created = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Terminal ack and retry fixture', metadata: { toolNames: [] } }).expect(201);
  const runId = created.body.run.id;
  await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  const outbox = new OutboxService(db);
  await db.$transaction(tx => outbox.enqueueRunRequested(tx, { version: 1, runId, userId }));
  const stale = (await outbox.claimRunRequests('terminal-ack-race', 100, 30_000)).find(job => job.payload.runId === runId);
  if (!stale) throw new Error('Expected a leased stale model delivery');

  const gate = await pool.connect();
  let ack: ReturnType<RunRunner['execute']> | undefined;
  let retry: Promise<request.Response> | undefined;
  let holding = false;
  const waitForBlocked = async (blocker: number, query: string) => {
   const deadline = Date.now() + 2500;
   do {
    const { rows } = await pool.query<{ pid: number }>(`
     SELECT pid FROM pg_stat_activity
     WHERE $1 = ANY(pg_blocking_pids(pid)) AND query ILIKE $2
    `, [blocker, query]);
    if (rows[0]) return rows[0].pid;
    await new Promise(resolve => setTimeout(resolve, 25));
   } while (Date.now() < deadline);
   throw new Error(`Did not observe real lock contention for ${query}`);
  };
  try {
   // Keep the real acknowledgement transaction between its Run lock and
   // its Outbox update. Verify both waits rather than relying on sleeps
   // to place the HTTP retry on the other side of the Run lock.
   await gate.query('BEGIN');
   holding = true;
   const { rows: [{ pid }] } = await gate.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
   await gate.query('SELECT id FROM outbox_events WHERE id = $1 FOR UPDATE', [stale.id]);
   ack = runRunner.execute(stale);
   void ack.catch(() => {});
   const ackPid = await waitForBlocked(pid, '%UPDATE outbox_events SET status%');
   retry = request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).timeout({ deadline: 8000 }).then(response => response);
   void retry.catch(() => {});
   await waitForBlocked(ackPid, '%UPDATE%agent_runs%');
   expect(await db.runStep.count({ where: { runId } })).toBe(0);
   await gate.query('COMMIT');
   holding = false;

   expect(await ack).toMatchObject({ status: 'succeeded' });
   expect((await retry).status).toBe(201);
   const pending = await db.outboxEvent.findMany({ where: { aggregateId: runId, topic: 'run.requested', status: 'pending' } });
   expect(pending).toHaveLength(1);
   expect(pending[0]).toMatchObject({ attempts: 0, lockedAt: null, lockedBy: null });
   expect(pending[0].id).not.toBe(stale.id);
   expect(await db.outboxEvent.findUniqueOrThrow({ where: { id: stale.id } }))
    .toMatchObject({ status: 'processed', attempts: stale.attempts, lockedAt: null, lockedBy: null });

   worker.start();
   await waitFor(runId, 'succeeded');
   expect(await db.runStep.count({ where: { runId, kind: 'model_call' } })).toBe(1);
  } finally {
   if (holding) await gate.query('ROLLBACK');
   gate.release();
   await Promise.allSettled([ack, retry]);
   worker.stop();
  }
 }, 20000);

 it('retains a ToolExecutor delivery when a different Worker still owns the Run', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Contended delivery fixture', metadata: { toolNames: ['echo'] } }).expect(201);
  const runId = response.body.run.id;
  const outbox = new OutboxService(db);
  const token = `owner-${randomUUID()}`;
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute });
  const oldDelay = process.env.WORKER_RETRY_DELAY_MS;
  process.env.WORKER_RETRY_DELAY_MS = '10000';
  try {
   const active = (await outbox.claimRunRequests('contended-model-owner', 100, 30_000)).find(job => job.payload.runId === runId);
   if (!active) throw new Error('Expected fixture owner delivery');
   expect(await db.$transaction(tx => claimRun(tx, active, token, 30_000))).toBe(true);
   await db.agentRun.update({ where: { id: runId }, data: { status: 'running' } });
   await db.$transaction(tx => outbox.enqueueToolRequested(tx, { version: 1, runId, userId,
    toolCall: { id: 'contended-echo', name: 'echo', input: { text: 'delivered once' }, idempotencyKey: 'contended-echo' } }));
   const tool = await db.outboxEvent.findFirstOrThrow({ where: { topic: 'tool.requested', aggregateId: runId } });
   worker.start();
   const deadline = Date.now() + 6000;
   let settled = await db.outboxEvent.findUniqueOrThrow({ where: { id: tool.id } });
   while (settled.attempts < 1 || settled.lockedBy) {
    if (Date.now() > deadline) throw new Error('The contender did not settle its claim');
    await new Promise(resolve => setTimeout(resolve, 30));
    settled = await db.outboxEvent.findUniqueOrThrow({ where: { id: tool.id } });
   }
   expect(settled.status).toBe('pending');
   expect(execute).not.toHaveBeenCalled();
   await db.$transaction(tx => verifyRun(tx, active, token, 30_000));

   await db.$transaction(async tx => {
    await tx.agentRun.update({ where: { id: runId }, data: { executionToken: null, executionJobId: null, executionAttempt: null } });
    await tx.outboxEvent.update({ where: { id: active.id }, data: { status: 'processed', lockedAt: null, lockedBy: null } });
    await tx.outboxEvent.update({ where: { id: tool.id }, data: { availableAt: new Date(0) } });
   });
   await waitFor(runId, 'succeeded');
   expect(execute).toHaveBeenCalledTimes(1);
  } finally {
   worker.stop();
   registry.register(echo);
   if (oldDelay === undefined) delete process.env.WORKER_RETRY_DELAY_MS;
   else process.env.WORKER_RETRY_DELAY_MS = oldDelay;
   await db.outboxEvent.deleteMany({ where: { aggregateId: runId } });
   await db.agentRun.delete({ where: { id: runId } });
  }
 }, 18000);

 it('checks legacy receipt identities without executing tools', async () => {
  const row = await db.agentRun.create({ data: { userId, spaceId, spaceType: 'work', input: 'Receipt verification', status: 'paused' } });
  const runId = row.id;
  const executor = new ToolExecutor(db, registry, new OutboxService(db), metrics, new AuditService(db));
  const lookup = (key: string) => (executor as unknown as {
   findSucceededByIdempotencyKey(id: string, key: string, tool: { id: string; name: string; input: object; idempotencyKey: string }): Promise<{ id: string } | null>;
  }).findSucceededByIdempotencyKey(runId, key, { id: 'fixture', name: 'echo', input: { text: 'receipt' }, idempotencyKey: key });
  const add = (seq: number, key: string, status: string, { nested = false, column, text = 'receipt' }: {
   nested?: boolean; column?: string; text?: string;
  } = {}) => {
   const call = { id: 'fixture', name: 'echo', input: { text }, idempotencyKey: key };
   return db.runStep.create({ data: { runId, seq, kind: 'tool_call', status, idempotencyKey: column,
    input: nested ? { toolCall: call } : call } });
  };
  const nested = await add(1, 'old-nested', 'succeeded', { nested: true });
  await add(2, 'ambiguous', 'unknown', { nested: true });
  await add(3, 'ambiguous', 'succeeded', { column: 'ambiguous' });
  await add(4, 'conflicting', 'succeeded', { text: 'unrelated' });
  await add(5, 'conflicting', 'succeeded');
  await add(6, 'nested-unknown', 'unknown', { nested: true });
  await add(7, 'json-key', 'succeeded', { column: 'column-key' });
  await expect(lookup('nested-unknown')).rejects.toThrow('Prior tool result unknown');
  await expect(lookup('ambiguous')).rejects.toThrow('Ambiguous tool journal');
  await expect(lookup('conflicting')).rejects.toThrow('Ambiguous tool journal');
  await expect(lookup('column-key')).rejects.toThrow('Idempotency key conflicts');
  await expect(lookup('json-key')).rejects.toThrow('Idempotency key conflicts');
  await expect(lookup('old-nested')).resolves.toEqual({ id: nested.id });
  await expect(lookup('unused')).resolves.toBeNull();
 });
 it.each(['flat', 'nested', 'ambiguous', 'unresolved'] as const)(
  'settles a normal Worker delivery after backfilling historical receipts (%s)', async kind => {
   const prompt = 'Historical receipt Worker fixture ' + kind;
   const created = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: prompt,
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: ['echo'] } }).expect(201);
   const runId = created.body.run.id;
   const key = 'journal-' + kind;
   const call = { id: key, name: 'echo', input: { text: 'local fixture' }, idempotencyKey: key };
   const echo = registry.get('echo')!;
   const execute = jest.fn(echo.execute);
   registry.register({ ...echo, requiresApproval: false, execute });
   try {
    await db.outboxEvent.deleteMany({ where: { aggregateId: runId } });
    await db.runStep.create({ data: { runId, seq: 1, kind: 'model_call', status: 'succeeded',
     output: { text: '', toolCalls: [call] } } });
    const first = await db.runStep.create({ data: { runId, seq: 2, kind: 'tool_call',
     status: kind === 'unresolved' ? 'unknown' : 'succeeded',
     input: kind === 'nested' || kind === 'unresolved' ? { toolCall: call } : call,
     output: kind === 'unresolved' ? undefined : { receipt: 'old-' + kind } } });
    if (kind === 'ambiguous') await db.runStep.create({ data: {
     runId, seq: 3, kind: 'tool_call', status: 'unknown', input: { toolCall: call },
    } });
    // Exact static backfill SQL, only on this suite's isolated native database.
    // This projects old data in a new schema, not a complete old-image upgrade.
    await db.$transaction(async tx => {
     await tx.$executeRawUnsafe('CREATE TEMP TABLE run_steps (LIKE public.run_steps INCLUDING DEFAULTS) ON COMMIT DROP');
     await tx.$executeRaw`INSERT INTO pg_temp.run_steps SELECT * FROM public.run_steps WHERE "runId" = ${runId}`;
     await tx.$executeRawUnsafe(readFileSync(resolve(process.cwd(),
      'prisma/migrations/20261122010000_tool_idempotency_backfill/migration.sql'), 'utf8'));
     await tx.$executeRaw`UPDATE public.run_steps original SET "idempotencyKey" = migrated."idempotencyKey"
      FROM pg_temp.run_steps migrated WHERE original.id = migrated.id AND original."runId" = ${runId}`;
    });
    expect((await db.runStep.findUniqueOrThrow({ where: { id: first.id } })).idempotencyKey)
     .toBe(kind === 'flat' || kind === 'ambiguous' ? key : null);
    const outbox = new OutboxService(db);
    await db.$transaction(tx => outbox.enqueueToolRequested(tx, { version: 1, runId, userId, toolCall: call }));
    const toolDelivery = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: runId, topic: 'tool.requested' } });
    worker.start();
    const matched = kind === 'flat' || kind === 'nested';
    await waitFor(runId, matched ? 'succeeded' : 'failed');
    const deadline = Date.now() + 5000;
    while ((await db.outboxEvent.findUniqueOrThrow({ where: { id: toolDelivery.id } })).status !== 'processed') {
     if (Date.now() > deadline) throw new Error('Historical receipt delivery did not settle');
     await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(execute).not.toHaveBeenCalled();
    expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(kind === 'ambiguous' ? 2 : 1);
    const wire = providerContract.requests.filter(req => req.messages.some(m => m.role === 'user' && m.content?.includes(prompt)));
    if (matched) {
     expect(wire).toHaveLength(1);
     const receipts = wire[0].messages.filter(message => message.role === 'tool');
     expect(receipts[0]).toMatchObject({ tool_call_id: key });
     expect(receipts[0].content).toContain('old-' + kind);
    } else {
     expect(wire).toHaveLength(0);
     expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'unknown' } })).toBe(1);
    }
   } finally { worker.stop(); registry.register(echo); }
  }, 20000,
 );

 it('does not repeat a tool side effect when its persisted delivery is duplicated', async () => {
  const echo = registry.get('echo')!;
  let executions = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  registry.register({ ...echo, effect: 'non-idempotent-write', async execute(input, context) {
   executions++; await barrier; return echo.execute(input, context);
  } });
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 duplicate' }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   worker.start();
   const deadline = Date.now() + 12000;
   while (executions === 0) {
    if (Date.now() > deadline) throw new Error('Tool never started');
    await new Promise(resolve => setTimeout(resolve, 50));
   }
   const delivery = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: runId, topic: 'tool.requested' } });
   const duplicate = await db.outboxEvent.create({ data: {
    topic: delivery.topic, aggregateType: delivery.aggregateType, aggregateId: runId,
    payload: delivery.payload!, priorityRank: delivery.priorityRank,
   } });
   release();
   await waitFor(runId, 'succeeded');
   const settled = Date.now() + 5000;
   while ((await db.outboxEvent.findUniqueOrThrow({ where: { id: duplicate.id } })).status !== 'processed') {
    if (Date.now() > settled) throw new Error('Duplicate delivery not acknowledged');
    await new Promise(resolve => setTimeout(resolve, 50));
   }
   expect(executions).toBe(1);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(1);
  } finally { release(); worker.stop(); registry.register(echo); }
 }, 20000);

 it('does not automatically requeue a permanent provider 400 after a committed tool', async () => {
  const input = 'OCEAN_PROVIDER_BAD_REQUEST: reject the continuation';
  const echo = registry.get('echo')!;
  let executions = 0;
  registry.register({ ...echo, requiresApproval: false, async execute(args) {
   executions++;
   return echo.execute(args);
  } });
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input,
     metadata: { modelId: providerModelId, nonInteractive: true } }).expect(201);
   const runId = response.body.run.id;
   const initial = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: runId, topic: 'run.requested' } });
   worker.start();
   const deadline = Date.now() + 10000;
   while (true) {
    const run = await db.agentRun.findUniqueOrThrow({ where: { id: runId } });
    const continuation = await db.outboxEvent.findFirst({
     where: { aggregateId: runId, topic: 'run.requested', id: { not: initial.id } },
    });
    if (run.status === 'failed' && continuation?.status === 'processed') {
     expect(continuation).toMatchObject({ attempts: 1, lastError: null });
     break;
    }
    if (continuation?.lastError || Date.now() > deadline)
     throw new Error(`Expected terminal failure, got Run=${run.status}, delivery=${continuation?.status}, attempts=${continuation?.attempts}, error=${continuation?.lastError}`);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
   const models = await db.runStep.findMany({ where: { runId, kind: 'model_call' }, orderBy: { seq: 'asc' } });
   expect(models.map(step => step.status)).toEqual(['succeeded', 'failed']);
   expect(models[1].error).toBe('Model provider rejected the request (HTTP 400).');
   const requests = providerContract.requests.filter(req => req.messages.some(m => m.role === 'user' && m.content?.includes(input)));
   expect(requests.map(req => req.messages.filter(m => m.role === 'tool').length)).toEqual([0, 1]);
   expect(executions).toBe(1);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(1);
   expect(await db.auditLog.count({ where: { runId, action: 'tool.execute' } })).toBe(1);

   worker.stop();
   const queuedBefore = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } });
   const retry = await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(409);
   expect(retry.body.message).toContain('Start a new Run');
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } })).toBe(queuedBefore);
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'failed' });
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 20000);

 it('supersedes a persisted approval from an obsolete policy before executing the tool', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 stale policy' }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   worker.start(); await waitFor(runId, 'waiting_for_approval');
   const old = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   await db.runApproval.update({ where: { id: old.id }, data: { policyVersion: 'obsolete-policy-version' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${old.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved' }).expect(201);
   await waitFor(runId, 'waiting_for_approval');
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: 'superseded' });
   const fresh = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   expect(fresh.id).not.toBe(old.id);
   expect(fresh.policyVersion).toBe(old.policyVersion);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(0);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${fresh.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved' }).expect(201);
   await waitFor(runId, 'succeeded');
  } finally { worker.stop(); registry.register(echo); }
 }, 20000);

 it('resumes the same persisted model step after a separate Worker is killed with SIGKILL', async () => {
  let child: ChildProcess | undefined;
  let logs = '';
  const launch = (delay: string) => {
   const process = spawn(global.process.execPath, [resolve(__dirname, 'fixtures/crash-worker.cjs')], {
    cwd: global.process.cwd(), env: { ...global.process.env, CRASH_MODEL_DELAY_MS: delay,
     WORKER_POLL_MS: '50', WORKER_LEASE_MS: '1000', WORKER_STALE_MS: '1000' }, stdio: ['ignore', 'pipe', 'pipe'],
   });
   process.stdout?.on('data', chunk => { logs += chunk; });
   process.stderr?.on('data', chunk => { logs += chunk; });
   return process;
  };
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'resume after real kill' }).expect(201);
   const parentId = response.body.run?.id ?? response.body.id;
   const input = { toolCallId: 'durable-child', agent: 'researcher', prompt: 'resume child after real kill' };
   const childResponse = await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`).auth(auth(), { type: 'bearer' }).send(input).expect(201);
   const runId = childResponse.body.id;
   expect(childResponse.body.parentRunId).toBe(parentId);
   const duplicate = await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`).auth(auth(), { type: 'bearer' }).send(input).expect(201);
   expect(duplicate.body.id).toBe(runId);
   await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`).auth(auth(), { type: 'bearer' }).send({ ...input, prompt: 'different' }).expect(400);
   await request(app.getHttpServer()).post(`/api/runs/${parentId}/resume`).auth(auth(), { type: 'bearer' }).send({}).expect(400);
   child = launch('600000');
   const deadline = Date.now() + 15000;
   let started;
   while (!(started = await db.runStep.findFirst({ where: { runId, kind: 'model_call', status: 'started' } }))) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Worker did not begin model step: ${logs}`);
    await new Promise(resolve => setTimeout(resolve, 50));
   }
   const killed = once(child, 'exit'); child.kill('SIGKILL');
   expect((await killed)[1]).toBe('SIGKILL');
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'running' });
   await new Promise(resolve => setTimeout(resolve, 2200));
   child = launch('0');
   await waitFor(runId, 'succeeded');
   const steps = await db.runStep.findMany({ where: { runId, kind: 'model_call' } });
   await waitFor(parentId, 'succeeded');
   const parentStep = await db.runStep.findFirstOrThrow({ where: { runId: parentId, kind: 'subagent' } });
   expect(parentStep).toMatchObject({ status: 'succeeded', checkpoint: { childRunId: runId }, output: { childRunId: runId, status: 'succeeded' } });
   expect(steps).toHaveLength(1);
   expect(steps[0]).toMatchObject({ id: started.id, status: 'succeeded' });
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, status: 'processed' } })).toBe(1);
  } finally {
   if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
   }
  }
 }, 35000);

 it('refuses to replay a non-idempotent side effect after SIGKILL before result persistence', async () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'ocean-kill-effect-'));
  const effectFile = resolve(directory, 'effects');
  let child: ChildProcess | undefined;
  let contender: ChildProcess | undefined;
  let logs = '';
  const launch = () => {
   const process = spawn(global.process.execPath, [resolve(__dirname, 'fixtures/crash-worker.cjs')], {
    cwd: global.process.cwd(), env: { ...global.process.env, CRASH_EFFECT_FILE: effectFile, CRASH_DURABLE_CORE: '1',
     WORKER_POLL_MS: '50', WORKER_LEASE_MS: '1000', WORKER_STALE_MS: '1000' }, stdio: ['ignore', 'pipe', 'pipe'],
   });
   process.stdout?.on('data', chunk => { logs += chunk; });
   process.stderr?.on('data', chunk => { logs += chunk; });
   return process;
  };
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'explicit tool crash' }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   await db.outboxEvent.deleteMany({ where: { aggregateId: runId } });
   await db.$transaction(tx => new OutboxService(db).enqueueToolRequested(tx, {
    version: 1, runId, userId, toolCall: { id: 'crash-call', name: 'counter.increment', input: { key: runId }, idempotencyKey: 'crash-key' },
   }));
   child = launch(); await waitFor(runId, 'waiting_for_approval');
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${approval.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved' }).expect(201);
   const deadline = Date.now() + 12000;
   while (!existsSync(effectFile)) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Side effect never started: ${logs}`);
    await new Promise(resolve => setTimeout(resolve, 50));
   }
   const started = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'tool_call', status: 'started' } });
   const stream = new PrismaRuntimeEventStore(db);
   expect((await stream.read(runId)).at(-1)).toMatchObject({ type: 'tool.prepared', invocation: { id: 'crash-call' } });
   contender = launch();
   await new Promise(resolve => setTimeout(resolve, 1500));
   expect(readFileSync(effectFile, 'utf8')).toBe('effect\n');
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(1);
   const exited = once(child, 'exit'); child.kill('SIGKILL');
   expect((await exited)[1]).toBe('SIGKILL');
   // Exercise fresh-process startup recovery after the former owner is dead.
   // The pre-existing contender may have exhausted its poll cycle before lease expiry.
   if (contender && contender.exitCode === null && contender.signalCode === null) {
    const contenderExit = once(contender, 'exit'); contender.kill('SIGKILL'); await contenderExit;
   }
   contender = launch();
   try {
    await waitFor(runId, 'failed');
   } catch (error) {
    const state = await db.agentRun.findUnique({ where: { id: runId }, select: { status: true, executionToken: true, executionJobId: true } });
    const queue = await db.outboxEvent.findMany({ where: { aggregateId: runId }, select: { topic: true, status: true } });
    const steps = await db.runStep.findMany({ where: { runId }, select: { kind: true, status: true } });
    throw new Error(`Crash recovery: ${String(error)}; state=${JSON.stringify(state)}; queue=${JSON.stringify(queue)}; steps=${JSON.stringify(steps)}; worker=${logs.slice(-2000)}`);
   }
   expect(readFileSync(effectFile, 'utf8')).toBe('effect\n');
   expect(await db.runStep.findUniqueOrThrow({ where: { id: started.id } })).toMatchObject({ status: 'unknown', output: null });
   const recovered = await stream.read(runId);
   expect(recovered).toContainEqual(expect.objectContaining({ type: 'tool.settled', invocationId: 'crash-call', outcome: 'unknown' }));
   expect(recovered.at(-1)).toMatchObject({ type: 'run.transitioned', to: 'failed' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(1);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(409);
   const receiptQuery = jest.fn().mockResolvedValue({ status: 'succeeded', idempotencyKey: 'crash-key', output: { receipt: 'verified-fixture' } });
   const reconciler = new ToolOutcomeReconciler(db, new Map([['counter.increment', { query: receiptQuery }]]));
   await expect(reconciler.reconcile(started.id)).resolves.toBe('succeeded');
   expect(receiptQuery).toHaveBeenCalledTimes(1);
   expect((await stream.read(runId)).at(-1)).toMatchObject({ type: 'tool.reconciled', invocationId: 'crash-call', outcome: 'succeeded' });
   const deliveryCount = await db.outboxEvent.count({ where: { aggregateId: runId } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(409);
   expect(await db.outboxEvent.count({ where: { aggregateId: runId } })).toBe(deliveryCount);
   expect(readFileSync(effectFile, 'utf8')).toBe('effect\n');
  } finally {
   if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
   }
   if (contender && contender.exitCode === null && contender.signalCode === null) {
    const exited = once(contender, 'exit'); contender.kill('SIGKILL'); await exited;
   }
   rmSync(directory, { recursive: true, force: true });
  }
 }, 35000);

 it('retires both journals when ordinary Worker takeover finds an interrupted claim', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Worker takeover fixture',
    metadata: { modelId: providerModelId } }).expect(201);
  const runId = response.body.run.id;
  const core = new GatewayCoreLifecycle();
  const call = { id: 'old-invocation', name: 'echo', input: { text: 'fixture' } };
  const step = await db.$transaction(async tx => {
   await core.prepareToolExecution(tx, runId, call);
   return tx.runStep.create({ data: { runId, seq: 1, kind: 'tool_call', status: 'started', input: call } });
  });
  const before = providerContract.requests.length;
  try {
   // start() is ordinary polling, not onModuleInit startup recovery.
   worker.start();
   await waitFor(runId, 'failed');
   expect(await db.runStep.findUniqueOrThrow({ where: { id: step.id } })).toMatchObject({ status: 'unknown', output: null });
   const stream = await new PrismaRuntimeEventStore(db).read(runId);
   expect(stream.slice(-2)).toEqual([
    expect.objectContaining({ type: 'tool.settled', invocationId: call.id, outcome: 'unknown' }),
    expect.objectContaining({ type: 'run.transitioned', to: 'failed' }),
   ]);
   expect(providerContract.requests).toHaveLength(before);
  } finally {
   worker.stop();
  }
 }, 14000);

 it('does not reuse a session grant issued under an obsolete policy', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Policy grant fixture' } });
  const sessionId = session.id;
  const input = '调用工具 obsolete session grant';
  const create = async () => {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input, metadata: { sessionId } }).expect(201);
   return response.body.run?.id ?? response.body.id;
  };
  try {
   const first = await create(); worker.start(); await waitFor(first, 'waiting_for_approval');
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId: first, status: 'pending' } });
   await request(app.getHttpServer()).post(`/api/runs/${first}/approvals/${approval.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved', scope: 'session' }).expect(201);
   await waitFor(first, 'succeeded'); worker.stop();
   await db.runApproval.update({ where: { id: approval.id }, data: { policyVersion: 'obsolete-policy' } });
   const second = await create(); worker.start();
   await waitFor(second, 'waiting_for_approval');
   expect(await db.runStep.count({ where: { runId: second, kind: 'tool_call', status: 'succeeded' } })).toBe(0);
   const fresh = await db.runApproval.findFirstOrThrow({ where: { runId: second, status: 'pending' } });
   expect(fresh.policyVersion).toBe(approval.policyVersion);
  } finally { worker.stop(); registry.register(echo); }
 }, 20000);

 it('reloads a real policy file and requires fresh approval before executing an approved call', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  const directory = resolve(policyHome, '.ocean'); mkdirSync(directory, { recursive: true });
  const file = resolve(directory, 'settings.json');
  try {
   writeFileSync(file, JSON.stringify({ version: 'unchanged-label', mode: 'default' }));
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 policy file change' }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   worker.start(); await waitFor(runId, 'waiting_for_approval'); worker.stop();
   const old = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   writeFileSync(file, JSON.stringify({ version: 'unchanged-label', mode: 'default', ask: ['echo'] }));
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${old.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved' }).expect(201);
   worker.start(); await waitFor(runId, 'waiting_for_approval');
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: 'superseded' });
   const fresh = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   expect(fresh.policyVersion).not.toBe(old.policyVersion);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(0);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${fresh.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved' }).expect(201);
   await waitFor(runId, 'succeeded');
  } finally { worker.stop(); registry.register(echo); rmSync(file, { force: true }); }
 }, 20000);

 it('rejects a stale chat branch before writing a message or Run and keeps deliberate branching', async () => {
  const session = await db.session.create({ data: { userId, spaceId, channel: 'web', title: 'Branch fixture' } });
  const root = await db.message.create({ data: { sessionId: session.id, role: 'user', content: 'Branch ROOT' } });
  const leaf = await db.message.create({ data: { sessionId: session.id, parentId: root.id, role: 'assistant', content: 'Branch SELECTED' } });
  await db.message.create({ data: { sessionId: session.id, parentId: root.id, role: 'assistant', content: 'Branch SIBLING' } });
  const send = (parentId: string | null, content: string) =>
   request(app.getHttpServer()).post('/api/chat').auth(auth(), { type: 'bearer' })
    .send({ modelId: providerModelId, sessionId: session.id, stream: true, toolNames: [], parentId,
     messages: [{ role: 'user', content }] }).timeout({ deadline: 10000 });
  const findRuns = () => db.agentRun.findMany({ where: { userId, metadata: { path: ['sessionId'], equals: session.id } } });
  const before = providerContract.requests.length;
  try {
   worker.start();
   const stale = await send(randomUUID(), 'Stale selection fixture');
   const runs = await findRuns();
   expect({
    status: stale.status, messages: await db.message.count({ where: { sessionId: session.id } }),
    runs: runs.length, wireRequests: providerContract.requests.length - before,
   }).toEqual({ status: 400, messages: 3, runs: 0, wireRequests: 0 });
   expect(stale.body.message).toMatch(/parent.*session/i);

   // A locally seeded old row whose ancestor is gone must not silently
   // truncate the new Run either, even though the selected row still exists.
   const orphan = await db.message.create({ data: { sessionId: session.id, parentId: randomUUID(), role: 'assistant', content: 'Broken historical branch' } });
   await send(orphan.id, 'Continue broken branch fixture').expect(400);
   expect(await db.message.count({ where: { sessionId: session.id } })).toBe(4);
   expect(await findRuns()).toHaveLength(0);
   expect(providerContract.requests.slice(before)).toHaveLength(0);

   await send(leaf.id, 'Continue selected branch fixture').expect(200);
   const selected = await db.message.findFirstOrThrow({ where: { sessionId: session.id, content: 'Continue selected branch fixture' } });
   expect(selected.parentId).toBe(leaf.id);
   const [continued] = await findRuns();
   expect(continued.metadata).toMatchObject({ chatHistory: [
    { id: root.id, text: 'Branch ROOT' }, { id: leaf.id, text: 'Branch SELECTED' },
   ] });

   await send(null, 'Start independent root fixture').expect(200);
   const restarted = await db.message.findFirstOrThrow({ where: { sessionId: session.id, content: 'Start independent root fixture' } });
   expect(restarted.parentId).toBeNull();
   expect((await findRuns()).find(run => (run.metadata as { chatUserMessageId?: string })?.chatUserMessageId === restarted.id)?.metadata)
    .toMatchObject({ chatHistory: [] });
  } finally {
   worker.stop();
  }
 }, 22000);

 it('restores a completed two-tool batch on the next chat Run without dispatching it again', async () => {
  const session = await db.session.create({ data: { userId, spaceId, channel: 'web', title: 'Tool history fixture' } });
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute });
  const send = (input: string, toolNames: string[], branch: { parentId?: string | null } = {}) =>
   request(app.getHttpServer()).post('/api/chat').auth(auth(), { type: 'bearer' })
    .send({ modelId: providerModelId, sessionId: session.id, stream: true, toolNames,
     messages: [{ role: 'user', content: input }], ...branch })
    .timeout({ deadline: 10000 }).expect(200);
  const wire = (before: number, input: string) => {
   const delivered = providerContract.requests.slice(before);
   expect(delivered).toHaveLength(1);
   expect(JSON.stringify(delivered[0].messages)).toContain(input);
   return delivered[0].messages;
  };
  try {
   worker.start();
   const initial = await send('OCEAN_HISTORY_BATCH_START', ['echo']);
   expect(initial.text).toContain('OCEAN_PROVIDER_');
   expect(execute).toHaveBeenCalledTimes(2);
   const firstRun = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: session.id } } });
   expect(firstRun.status).toBe('succeeded');
   expect(await db.runStep.count({ where: { runId: firstRun.id, kind: 'tool_call', status: 'succeeded' } })).toBe(2);

   const beforeNext = providerContract.requests.length;
   const next = await send('OCEAN_HISTORY_BATCH_FOLLOWUP', []);
   expect(next.text).toContain('OCEAN_PROVIDER_');
   const messages = wire(beforeNext, 'OCEAN_HISTORY_BATCH_FOLLOWUP');
   const batch = messages.findIndex(message => message.role === 'assistant' && message.tool_calls?.length === 2);
   expect(batch).toBeGreaterThanOrEqual(0);
   expect(messages[batch].tool_calls?.map(call => call.id)).toEqual(['history-echo-one', 'history-echo-two']);
   expect(messages.slice(batch + 1, batch + 3).map(message => ({
    role: message.role, id: message.tool_call_id, output: JSON.parse(message.content!),
   }))).toEqual([
    { role: 'tool', id: 'history-echo-one', output: { text: 'one' } },
    { role: 'tool', id: 'history-echo-two', output: { text: 'two' } },
   ]);

   const beforeFork = providerContract.requests.length;
   const fork = await send('OCEAN_HISTORY_BATCH_ROOT', [], { parentId: null });
   expect(fork.text).toContain('OCEAN_PROVIDER_');
   expect(wire(beforeFork, 'OCEAN_HISTORY_BATCH_ROOT').some(message => message.role === 'tool')).toBe(false);
   expect(execute).toHaveBeenCalledTimes(2);
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 25000);

 it('persists and executes the full two-tool model batch before model continuation', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs')
   .auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Gateway two-tool batch fixture' }).expect(201);
  const runId = response.body.run?.id ?? response.body.id;
  try {
   worker.start();
   await waitFor(runId, 'succeeded');
   const models = await db.runStep.findMany({
    where: { runId, kind: 'model_call' }, orderBy: { seq: 'asc' },
   });
   expect(models).toHaveLength(2);
   expect((models[0].output as { toolCalls: unknown[] }).toolCalls).toHaveLength(2);
   expect(models[1].output).toMatchObject({ text: 'Both batch tools completed' });
   const tools = await db.runStep.findMany({
    where: { runId, kind: 'tool_call' }, orderBy: { seq: 'asc' },
   });
   expect(tools).toHaveLength(2);
   expect(tools.map(step => step.status)).toEqual(['succeeded', 'succeeded']);
   expect(tools.map(step => (step.output as { text: string }).text)).toEqual(['one', 'two']);
   const coreEvents = await new PrismaRuntimeEventStore(db).read(runId);
   expect(coreEvents.filter(event => event.type === 'tool.proposed')).toHaveLength(2);
   expect(coreEvents.filter(event => event.type === 'tool.prepared')).toHaveLength(2);
   expect(coreEvents.filter(event => event.type === 'tool.settled')).toHaveLength(2);
  } finally { worker.stop(); }
 }, 20000);

 it('preserves completed work when a tool batch is cancelled and explicitly retried', async () => {
  const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Cancelled tool batch' } });
  const file = resolve(policyHome, 'cancelled-batch-first-effect');
  const echo = registry.get('echo')!;
  const effects: string[] = [];
  registry.register({ ...echo, requiresApproval: false, async execute(input) {
   const text = String(input.text);
   effects.push(text);
   if (text === 'one') {
    writeFileSync(file, text);
    // Finish this claimed tool normally, but do not poll its continuation
    // until the test has cancelled the Run through the real HTTP endpoint.
    worker.stop();
   }
   return echo.execute(input);
  } });
  try {
   const start = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Gateway two-tool batch fixture',
     metadata: { sessionId: session.id, nonInteractive: true } }).expect(201);
   const runId = start.body.run.id;
   worker.start();
   const deadline = Date.now() + 10000;
   while (await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'tool.requested', status: 'processed' } }) === 0) {
    if (Date.now() > deadline) throw new Error('First tool did not finish or acknowledge its delivery');
    await new Promise(resolve => setTimeout(resolve, 25));
   }
   expect(effects).toEqual(['one']);
   const first = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'tool_call' } });
   expect(first).toMatchObject({ status: 'succeeded', output: { text: 'one' } });
   const parked = await db.outboxEvent.findFirstOrThrow({
    where: { aggregateId: runId, topic: 'run.requested', status: 'pending' },
   });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(201);
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.outboxEvent.findUniqueOrThrow({ where: { id: parked.id } })).toMatchObject({
    status: 'processed', lastError: 'Run tree cancelled', attempts: parked.attempts,
   });

   // A new prompt in the same session is not a retry of the cancelled Run.
   const resumed = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Continue without tools',
     metadata: { sessionId: session.id, nonInteractive: true } }).expect(201);
   worker.start();
   await waitFor(resumed.body.run.id, 'succeeded');
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
    status: 'succeeded', output: { text: 'one' },
   });
   expect(await db.runStep.count({ where: { runId, kind: 'model_call' } })).toBe(1);
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(1);
   const events = await new PrismaRuntimeEventStore(db).read(runId);
   expect(events.filter(event => event.type === 'tool.proposed').map(event => event.invocationId))
    .toEqual(['batch-echo-first', 'batch-echo-second']);
   expect(events.filter(event => event.type === 'tool.prepared').map(event => event.invocation.id))
    .toEqual(['batch-echo-first']);
   expect(events.filter(event => event.type === 'tool.settled').map(event => event.invocationId))
    .toEqual(['batch-echo-first']);
   expect(await db.auditLog.count({ where: { runId, action: 'tool.execute' } })).toBe(1);
   expect(effects).toEqual(['one']);
   expect(readFileSync(file, 'utf8')).toBe('one');

   // Only an explicit retry may continue the abandoned batch. It should
   // dispatch the untouched sibling without replaying the committed tool.
   writeFileSync(file, 'changed after cancellation');
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await waitFor(runId, 'succeeded');
   expect(effects).toEqual(['one', 'two']);
   expect(readFileSync(file, 'utf8')).toBe('changed after cancellation');
   const steps = await db.runStep.findMany({ where: { runId, kind: 'tool_call' }, orderBy: { seq: 'asc' } });
   expect(steps).toMatchObject([{ id: first.id, status: 'succeeded', output: { text: 'one' } },
    { status: 'succeeded', output: { text: 'two' } }]);
   expect(await db.auditLog.count({ where: { runId, action: 'tool.execute' } })).toBe(2);
   expect(await db.runStep.count({ where: { runId, kind: 'model_call', status: 'succeeded' } })).toBe(2);
  } finally {
   worker.stop();
   registry.register(echo);
   rmSync(file, { force: true });
  }
 }, 35000);

 it('honors a prompt hook verdict through the durable Worker and actual SDK wire contract', async () => {
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   UserPromptSubmit: [{ hooks: [{ type: 'prompt', prompt: 'OCEAN_PROMPT_HOOK_FIXTURE: $ARGUMENTS' }] }],
  } }));
  try {
   worker.start();
   for (const marker of ['OCEAN_HOOK_BLOCK', 'OCEAN_HOOK_MALFORMED', 'OCEAN_HOOK_ALLOW']) {
    const allowed = marker === 'OCEAN_HOOK_ALLOW';
    const before = providerContract.requests.length;
    const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
     .send({ space: { id: spaceId, type: 'work' }, input: marker,
      metadata: { modelId: providerModelId, nonInteractive: true, toolNames: [] } }).expect(201);
    const runId = response.body.run.id;
    await waitFor(runId, allowed ? 'succeeded' : 'failed');
    const requests = providerContract.requests.slice(before);
    expect(requests).toHaveLength(allowed ? 2 : 1);
    expect(requests[0].messages[0].content).toContain('OCEAN_PROMPT_HOOK_FIXTURE');
    expect(await db.runStep.count({ where: { runId, kind: 'model_call' } })).toBe(allowed ? 1 : 0);
    expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
   }
  } finally {
   worker.stop();
   writeFileSync(hookFile, previous);
  }
 }, 20000);
 it('atomically terminates the existing Core stream when a continuation prompt is rejected', async () => {
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  const marker = resolve(policyHome, 'a02-prompt-' + randomUUID());
  const prompt = 'A02 lifecycle termination fixture';
  const before = providerContract.requests.length;
  const promptScript = `const fs=require('node:fs');const input=JSON.parse(fs.readFileSync(0,'utf8'));if(input.prompt===${JSON.stringify(prompt)}){const p=${JSON.stringify(marker)};if(fs.existsSync(p)){console.log(JSON.stringify({decision:'block',reason:'continuation rejected'}));}else{fs.writeFileSync(p,'1');}}`;
  const stopScript = "console.log(JSON.stringify({decision:'block',reason:'continue once'}))";
  try {
   writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(promptScript)}` }] }],
    Stop: [{ hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(stopScript)}` }] }],
   } }));
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: prompt,
     metadata: { modelId: providerModelId, maxTurns: 3, toolNames: [] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await waitFor(runId, 'failed');
   expect(providerContract.requests.slice(before)).toHaveLength(1);
   const history = await new PrismaRuntimeEventStore(db).read(runId);
   expect(replayRuntime(runId, history)).toMatchObject({ state: 'failed', completionVerified: false });
   expect(history.filter(e => e.type === 'run.transitioned' && e.to === 'failed')).toHaveLength(1);
   expect(await db.runStep.count({ where: { runId, kind: 'model_call' } })).toBe(1);
   expect((await db.runEvent.findFirstOrThrow({ where: { runId, type: 'run.failed' } })).payload)
    .toMatchObject({ code: 'hook_blocked', message: expect.stringContaining('continuation rejected') });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(409);
  } finally {
   worker.stop();
   writeFileSync(hookFile, previous);
   rmSync(marker, { force: true });
  }
 }, 20000);
 it('closes a pending prompt hook provider stream when its Run is cancelled', async () => {
  const marker = 'Hold provider until interrupted: selected prompt hook';
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   UserPromptSubmit: [{ hooks: [{ type: 'prompt', timeout: 5, prompt: 'OCEAN_PROMPT_HOOK_FIXTURE: $ARGUMENTS' }] }],
  } }));
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(marker));
  const until = async (predicate: () => boolean, message: string) => {
   const deadline = Date.now() + 2000;
   while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: marker, metadata: { modelId: providerModelId, toolNames: [] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'Prompt hook did not start');
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(matching), 'Cancelled prompt hook kept the provider stream open');
   expect(await db.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.count({ where: { runId } })).toBe(0);
   expect(providerContract.requests.filter(matching)).toHaveLength(1);
  } finally {
   worker.stop();
   writeFileSync(hookFile, previous);
  }
 }, 12000);
 it('closes a pending Stop hook provider stream when its Run is cancelled', async () => {
  const hookMarker = 'Hold provider until interrupted: selected Stop hook';
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   Stop: [{ hooks: [{ type: 'prompt', timeout: 5, prompt: `OCEAN_PROMPT_HOOK_FIXTURE: ${hookMarker} $ARGUMENTS` }] }],
  } }));
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(hookMarker));
  const until = async (predicate: () => boolean, message: string) => {
   const deadline = Date.now() + 2000;
   while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Cancel during terminal review',
     metadata: { modelId: providerModelId, toolNames: [] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'Stop hook did not start');
   const step = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'model_call', status: 'started' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(matching), 'Cancelled Stop hook kept the provider stream open');
   expect(await db.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.findUnique({ where: { id: step.id } })).toMatchObject({ status: 'interrupted' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
  } finally {
   worker.stop();
   writeFileSync(hookFile, previous);
  }
 }, 12000);
 it('finalizes an existing Core proposal when a pre-dispatch tool hook rejects it', async () => {
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute });
  const script = "console.log(JSON.stringify({decision:'block',reason:'A02 terminal denial'}))";
  try {
   writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
    PreToolUse: [{ matcher: '^echo
  const hookMarker = 'Hold provider until interrupted: pending synthetic PreToolUse hook';
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute });
  writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   PreToolUse: [{ matcher: '^echo$', hooks: [{ type: 'prompt', timeout: 5,
    prompt: `OCEAN_PROMPT_HOOK_FIXTURE: ${hookMarker} $ARGUMENTS` }] }],
  } }));
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(hookMarker));
  const until = async (condition: () => boolean, explanation: string) => {
   const deadline = Date.now() + 2500;
   while (!condition()) {
    if (Date.now() >= deadline) throw new Error(explanation);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  const before = providerContract.requests.length;
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Use local fixture echo',
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: ['echo'] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'PreToolUse did not start');
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(matching), 'Cancelled PreToolUse hook kept the provider stream open');
   expect(await db.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
   expect(execute).not.toHaveBeenCalled();
   expect(providerContract.requests.slice(before)).toHaveLength(2);
  } finally {
   worker.stop();
   registry.register(echo);
   writeFileSync(hookFile, previous);
  }
 }, 12000);
 it('closes a pending PermissionRequest hook when cancelled before execution', async () => {
  const hookMarker = 'Hold provider until interrupted: pending synthetic PermissionRequest hook';
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: true, execute });
  writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   PermissionRequest: [{ matcher: '^echo$', hooks: [{ type: 'prompt', timeout: 5,
    prompt: `OCEAN_PROMPT_HOOK_FIXTURE: ${hookMarker} $ARGUMENTS` }] }],
  } }));
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(hookMarker));
  const until = async (condition: () => boolean, explanation: string) => {
   const deadline = Date.now() + 2500;
   while (!condition()) {
    if (Date.now() >= deadline) throw new Error(explanation);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  const before = providerContract.requests.length;
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Request approval for local fixture echo',
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: ['echo'] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'PermissionRequest did not start');
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(matching), 'Cancelled PermissionRequest hook kept the provider stream open');
   expect(await db.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
   expect(await db.runApproval.count({ where: { runId } })).toBe(0);
   expect(execute).not.toHaveBeenCalled();
   expect(providerContract.requests.slice(before)).toHaveLength(2);
  } finally {
   worker.stop();
   registry.register(echo);
   writeFileSync(hookFile, previous);
  }
 }, 12000);
 it.each([
  { maxTurns: 1, expectedStatus: 'failed' },
  { maxTurns: 2, expectedStatus: 'succeeded' },
 ])('persists Stop feedback and enforces a $maxTurns-turn limit through the real queue', async ({ maxTurns, expectedStatus }) => {
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  const marker = resolve(policyHome, 'stop-once-' + maxTurns);
  const before = providerContract.requests.length;
  const script = `const fs=require('node:fs');const p=${JSON.stringify(marker)};if(!fs.existsSync(p)){fs.writeFileSync(p,'1');console.log(JSON.stringify({decision:'block',reason:'verify before stopping'}));}`;
  try {
   writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: { Stop: [{ hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}` }] }] } }));
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Stop hook continuation',
     metadata: { modelId: providerModelId, maxTurns, toolNames: [] } }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   worker.start(); await waitFor(runId, expectedStatus);
   // Stop feedback always queues a continuation delivery. Even when the
   // turn limit prevents its model call, wait for its durable acknowledgment.
   const ackDeadline = Date.now() + 5000;
   let processed = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested', status: 'processed' } });
   while (processed < 2 && Date.now() < ackDeadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
    processed = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested', status: 'processed' } });
   }
   expect(processed).toBe(2);
   expect(providerContract.requests.slice(before)).toHaveLength(maxTurns);
   const steps = await db.runStep.findMany({ where: { runId, kind: 'model_call' }, orderBy: { seq: 'asc' } });
   expect(steps).toHaveLength(maxTurns);
   expect(steps.every(step => step.status === 'succeeded')).toBe(true);
   expect(steps[0].output).toMatchObject({ hookFeedback: 'verify before stopping' });
   if (maxTurns === 1) {
    expect((await db.runEvent.findFirstOrThrow({ where: { runId, type: 'run.failed' } })).payload)
     .toMatchObject({ message: expect.stringContaining('used 1 model turns (limit 1)') });
   } else {
    expect(steps[1].output).toMatchObject({ text: 'OCEAN_PROVIDER_OK' });
    expect(JSON.stringify(providerContract.requests[before + 1].messages)).toContain('verify before stopping');
   }
  } finally { worker.stop(); writeFileSync(hookFile, previous); rmSync(marker, { force: true }); }
 }, 20000);

 it('allows only one retry transition when concurrent requests see the same cancelled Run', async () => {
  const create = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Concurrent retry fixture', metadata: { toolNames: [] } }).expect(201);
  const runId = create.body.run.id;
  await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  const beforeDeliveries = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } });
  const beforeEvents = await db.runEvent.count({ where: { runId } });
  const get = runService.get.bind(runService);
  let readers = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const timer = setTimeout(release, 2500);
  // Force the real HTTP requests to share their pre-transaction snapshot;
  // keep the Run transitions, event journal and outbox in real PostgreSQL.
  const getSpy = jest.spyOn(runService, 'get').mockImplementation(async (id, caller) => {
   const snapshot = await get(id, caller);
   if (id === runId && readers < 2) {
    readers++;
    if (readers === 2) release();
    await ready;
   }
   return snapshot;
  });
  try {
   const resend = () => request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).timeout({ deadline: 8000 });
   const responses = await Promise.all([resend(), resend()]);
   expect(readers).toBe(2);
   expect(responses.map(resp => resp.status).sort()).toEqual([201, 409]);
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } })).toBe(beforeDeliveries + 1);
   expect(await db.runEvent.count({ where: { runId } })).toBe(beforeEvents + 1);
  } finally {
   clearTimeout(timer);
   getSpy.mockRestore();
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  }
 }, 14000);
 it.each([false, true])('reconciles a cancelled tool and continues on explicit retry (batch=%s)', async batch => {
  const hookMarker = `Hold provider until interrupted: post-effect recovery probe batch=${batch}`;
  const path = resolve(policyHome, 'hooks.json');
  const effectPath = resolve(policyHome, `synthetic-effect-${randomUUID()}`);
  const previous = readFileSync(path, 'utf8');
  const echo = registry.get('echo')!;
  let invocations = 0;
  const dispatched: string[] = [];
  registry.register({ ...echo, requiresApproval: false,
   async execute(input, context) {
    invocations++;
    dispatched.push(String(input.text));
    writeFileSync(effectPath, String(invocations));
    return echo.execute(input, context);
   },
  });
  writeFileSync(path, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   PostToolUse: [{ matcher: '^echo$', hooks: [{ type: 'prompt', timeout: 3,
    prompt: `OCEAN_PROMPT_HOOK_FIXTURE: ${hookMarker} $ARGUMENTS` }] }],
  } }));
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(hookMarker));
  const until = async (condition: () => boolean | Promise<boolean>, explanation: string) => {
   const deadline = Date.now() + 8000;
   while (!await condition()) {
    if (Date.now() >= deadline) throw new Error(explanation);
    await new Promise(resolve => setTimeout(resolve, 30));
   }
  };
  const before = providerContract.requests.length;
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: batch ? 'OCEAN_HISTORY_BATCH_START: cancelled first effect' : 'Produce one synthetic fixture effect',
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: ['echo'] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'PostToolUse did not start');
   expect(readFileSync(effectPath, 'utf8')).toBe('1');
   const started = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'tool_call', status: 'started' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   expect(await db.runStep.findUnique({ where: { id: started.id } })).toMatchObject({ status: 'unknown', output: null });
   await until(() => providerContract.interruptedRequests.some(matching), 'PostToolUse did not settle');
   const deliveries = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } });
   const events = await db.runEvent.count({ where: { runId } });
   const blocked = await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(409);
   expect(blocked.body.message).toContain('tool outcome is unknown');
   expect(await db.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } })).toBe(deliveries);
   expect(await db.runEvent.count({ where: { runId } })).toBe(events);
   expect(invocations).toBe(1);
   expect(readFileSync(effectPath, 'utf8')).toBe('1');
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(1);
   expect(await db.runStep.findUnique({ where: { id: started.id } })).toMatchObject({ status: 'unknown', output: null });
   expect(providerContract.requests.slice(before)).toHaveLength(2);
   const stream = await new PrismaRuntimeEventStore(db).read(runId);
   const invocation = (started.input as { id: string }).id;
   expect(stream).toContainEqual(expect.objectContaining({
    type: 'tool.settled', invocationId: invocation, outcome: 'unknown',
   }));
   expect(stream.at(-1)).toMatchObject({ type: 'run.transitioned', to: 'cancelled' });

   // The isolated provider reports its own receipt; no executor is called.
   // The wrong key cannot advance either journal.
   const key = started.idempotencyKey;
   if (!key) throw new Error('Expected a durable provider idempotency key');
   const query = jest.fn()
    .mockResolvedValueOnce({ status: 'succeeded', idempotencyKey: key + '-wrong', output: { receipt: 'wrong' } })
    .mockResolvedValueOnce({ status: 'succeeded', idempotencyKey: key, output: { receipt: 'fixture-cancel-proof' } });
   const reconciler = new ToolOutcomeReconciler(db, new Map([['echo', { query }]]));
   await expect(reconciler.reconcile(started.id)).rejects.toThrow('idempotency');
   expect(await new PrismaRuntimeEventStore(db).read(runId)).toEqual(stream);
   expect(await db.runStep.findUniqueOrThrow({ where: { id: started.id } })).toMatchObject({ status: 'unknown' });
   await expect(reconciler.reconcile(started.id)).resolves.toBe('succeeded');
   expect(await new PrismaRuntimeEventStore(db).read(runId)).toEqual([
    ...stream, expect.objectContaining({ type: 'tool.reconciled', invocationId: invocation, outcome: 'succeeded',
     result: { receipt: 'fixture-cancel-proof' } }),
   ]);
   expect(await db.runStep.findUniqueOrThrow({ where: { id: started.id } }))
    .toMatchObject({ status: 'succeeded', output: { receipt: 'fixture-cancel-proof' } });
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, status: 'pending' } })).toBe(0);
   expect(providerContract.requests.slice(before)).toHaveLength(2);
   expect(invocations).toBe(1);

   writeFileSync(path, previous);
   const explicitRetry = await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(201);
   expect(explicitRetry.body.run.status).toBe('queued');
   await waitFor(runId, 'succeeded');
   const expectedCount = batch ? 2 : 1;
   expect(dispatched).toEqual(batch ? ['one', 'two'] : ['provider-round-trip']);
   expect(invocations).toBe(expectedCount);
   expect(readFileSync(effectPath, 'utf8')).toBe(String(expectedCount));
   const resumed = providerContract.requests.slice(before + 2);
   expect(resumed).toHaveLength(1);
   const receipts = resumed[0].messages.filter(message => message.role === 'tool');
   expect(receipts.map(message => message.tool_call_id))
    .toEqual(batch ? ['history-echo-one', 'history-echo-two'] : ['provider-echo']);
   expect(receipts[0].content).toContain('fixture-cancel-proof');
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(expectedCount);
   expect((await new PrismaRuntimeEventStore(db).read(runId)).filter(event => event.type === 'run.retry_after_reconciliation')).toHaveLength(1);

  } finally {
   worker.stop();
   registry.register(echo);
   writeFileSync(path, previous);
   rmSync(effectPath, { force: true });
  }
 }, 24000);
 it('feeds PostToolUse feedback to the next model turn without losing the known tool result', async () => {
  const file = resolve(policyHome, 'hooks.json');
  try {
   writeFileSync(file, JSON.stringify({ trustedSpaces: [spaceId], hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify("console.log(JSON.stringify({decision:'block',reason:'inspect the returned result'}))")}` }] }] } }));
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 post feedback' }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   worker.start(); await waitFor(runId, 'succeeded'); worker.stop();
   const tool = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'tool_call' } });
   expect(tool).toMatchObject({ status: 'succeeded', checkpoint: { hookFeedback: 'inspect the returned result' } });
   expect(tool.output).toBeTruthy();
   const model = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'model_call' }, orderBy: { seq: 'desc' } });
   expect(model.output).toMatchObject({ text: '[SIM] inspect the returned result' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(1);
  } finally { worker.stop(); writeFileSync(file, JSON.stringify({ trustedSpaces: [spaceId], hooks: {} })); }
 }, 20000);

 it('provisions MCP credentials only under the authenticated principal and returns no secrets', async () => {
  await request(app.getHttpServer()).put('/api/mcp-credentials/environment').send({ TOKEN: 'secret' }).expect(401);
  const response = await request(app.getHttpServer()).put('/api/mcp-credentials/environment').auth(auth(), { type: 'bearer' })
   .send({ TOKEN: 'secret' }).expect(200);
  expect(response.body).toEqual({ configuredKeys: ['TOKEN'] });
  const root = resolve(policyHome, 'credentials');
  expect(await readMCPUserEnv(mcpUserHome({ userId }, root))).toEqual({ TOKEN: 'secret' });
  expect(await readMCPUserEnv(mcpUserHome({ userId: 'another-principal' }, root))).toEqual({});
  await request(app.getHttpServer()).put('/api/mcp-credentials/environment').auth(auth(), { type: 'bearer' }).send({ TOKEN: 7 }).expect(400);
  expect(await readMCPUserEnv(mcpUserHome({ userId }, root))).toEqual({ TOKEN: 'secret' });
  await request(app.getHttpServer()).put('/api/mcp-credentials/environment').auth(auth(), { type: 'bearer' }).send({}).expect(200);
  expect(await readMCPUserEnv(mcpUserHome({ userId }, root))).toEqual({});
 });

 it('authorizes OAuth with HTTP identity, completes a public one-time callback and isolates the token', async () => {
  await request(app.getHttpServer()).post('/api/mcp-oauth/fixture/authorize').send({}).expect(401);
  const response = await request(app.getHttpServer()).post('/api/mcp-oauth/fixture/authorize').auth(auth(), { type: 'bearer' }).send({ userId: 'attacker-chosen-user' }).expect(201);
  const url = new URL(response.body.authorizationUrl);
  const state = url.searchParams.get('state')!;
  const callback = await request(app.getHttpServer()).get('/api/mcp-oauth/callback').query({ state, code: 'fixture-code' }).expect(200);
  expect(callback.body).toEqual({ connected: true, serverId: 'fixture' });
  expect(await oauth.accessToken(userId, 'fixture')).toBe('oauth-test-secret');
  await expect(oauth.accessToken('attacker-chosen-user', 'fixture')).rejects.toThrow();
  await request(app.getHttpServer()).get('/api/mcp-oauth/callback').query({ state, code: 'fixture-code' }).expect(400);
  await request(app.getHttpServer()).delete('/api/mcp-oauth/fixture').expect(401);
  await request(app.getHttpServer()).delete('/api/mcp-oauth/fixture').auth(auth(), { type: 'bearer' }).expect(200);
  await expect(oauth.accessToken(userId, 'fixture')).rejects.toThrow();
 });

 it('authenticates persisted API keys and profiles and rejects revoked and expired keys', async () => {
  const keys = new ApiKeyService(db);
  const key = await keys.createApiKey(userId, { name: 'real-e2e' });
  const create = (secret: string) => request(app.getHttpServer()).post('/api/runs').auth(secret, { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'real API key identity' });
  const response = await create(key.key).expect(201);
  expect(response.body.run.userId).toBe(userId);
  expect((await db.apiKey.findUniqueOrThrow({ where: { id: key.id } })).lastUsedAt).toBeTruthy();
  await db.apiKey.update({ where: { id: key.id }, data: { revoked: true } });
  await create(key.key).expect(401);
  const expired = await keys.createApiKey(userId, { name: 'expired', expiresAt: new Date(Date.now() - 1000) });
  await create(expired.key).expect(401);
 });

 it('settles unattended expired Run approval and refuses a late decision without dispatch', async () => {
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: true, execute });
  const start = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 approval expiry fixture', metadata: { toolNames: ['echo'] } }).expect(201);
  const runId = start.body.run.id;
  try {
   worker.start();
   await waitFor(runId, 'waiting_for_approval');
   worker.stop();
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   await db.runApproval.update({ where: { id: approval.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
   const cursor = await db.runEvent.findFirstOrThrow({ where: { runId }, orderBy: { sequence: 'desc' } });
   const maintenance = new ApprovalMaintenanceService(db, runService);
   await maintenance.sweep();
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'expired' });
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'interrupted' });
   const runtimeEvents = await new PrismaRuntimeEventStore(db).read(runId);
   expect(runtimeEvents.at(-1)).toMatchObject({ type: 'run.transitioned', to: 'cancelled' });
   expect(runtimeEvents.some(event => event.type === 'tool.prepared')).toBe(false);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(409);
   const settled = await request(app.getHttpServer()).get(`/api/runs/${runId}/events`).auth(auth(), { type: 'bearer' })
    .set('Last-Event-ID', String(cursor.sequence)).timeout({ deadline: 6000 }).expect(200);
   expect(settled.text).toContain('"status":"cancelled"');
   expect(settled.text).toContain('event: done');

   await Promise.all([maintenance.sweep(),
    request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${approval.id}/decide`).auth(auth(), { type: 'bearer' })
     .send({ decision: 'approved' }).expect(201),
   ]);
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'expired' });
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, status: 'pending' } })).toBe(0);
   expect(await db.runEvent.count({ where: { runId, sequence: { gt: cursor.sequence }, type: 'run.status_changed' } })).toBe(1);
   expect(execute).not.toHaveBeenCalled();
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 22000);

 it('serializes Gateway approval expiry against the first late HTTP decision', async () => {
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: true, execute });
  const start = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 racing approval expiry fixture', metadata: { toolNames: ['echo'] } }).expect(201);
  const id = start.body.run.id;
  try {
   worker.start();
   await waitFor(id, 'waiting_for_approval');
   worker.stop();
   const record = await db.runApproval.findFirstOrThrow({ where: { runId: id, status: 'pending' } });
   await db.runApproval.update({ where: { id: record.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
   const cursor = await db.runEvent.findFirstOrThrow({ where: { runId: id }, orderBy: { sequence: 'desc' } });
   const expiry = new ApprovalMaintenanceService(db, runService);
   await Promise.all([expiry.sweep(),
    request(app.getHttpServer()).post(`/api/runs/${id}/approvals/${record.id}/decide`).auth(auth(), { type: 'bearer' })
     .send({ decision: 'approved' }).expect(201),
   ]);
   expect(await db.agentRun.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: record.id } })).toMatchObject({ status: 'expired' });
   expect(await db.outboxEvent.count({ where: { aggregateId: id, status: 'pending' } })).toBe(0);
   const events = await db.runEvent.findMany({ where: { runId: id, sequence: { gt: cursor.sequence } }, orderBy: { sequence: 'asc' } });
   expect(events.map(event => event.type)).toEqual(['run.step_completed', 'run.status_changed']);
   expect(events[0].payload).toMatchObject({ step: { status: 'interrupted', output: { decision: 'expired' } } });
   expect(events[1].payload).toMatchObject({ status: 'cancelled' });
   expect(execute).not.toHaveBeenCalled();
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 22000);

 it('binds CLI grants to policyVersion and cleans expired and old superseded approvals', async () => {
  const sessionId = randomUUID(); const args = { path: 'bound.txt' };
  const response = await request(app.getHttpServer()).post('/api/approvals').auth(auth(), { type: 'bearer' })
   .send({ toolName: 'file_write', args, sessionId, policyVersion: 'cli-v1' }).expect(201);
  const id = response.body.id;
  expect(response.body.policyVersion).toBe('cli-v1');
  await request(app.getHttpServer()).post(`/api/approvals/${id}/decide`).auth(auth(), { type: 'bearer' }).send({ decision: 'approved', scope: 'session' }).expect(201);
  const lookup = (policyVersion: string) => request(app.getHttpServer()).post('/api/approvals/session-grant/lookup').auth(auth(), { type: 'bearer' })
   .send({ sessionId, toolName: 'file_write', args, policyVersion });
  expect((await lookup('cli-v1').expect(201)).body).toEqual({ granted: true });
  expect((await lookup('cli-v2').expect(201)).body).toEqual({ granted: false });
  await db.runApproval.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const old = await db.runApproval.create({ data: { userId, toolName: 'file_write', args, source: 'cli', status: 'superseded', updatedAt: new Date(Date.now() - 31 * 86400000) } });
  await new ApprovalMaintenanceService(db, runService).sweep();
  expect(await db.runApproval.findUnique({ where: { id: old.id } })).toBeNull();
  expect(await db.runApproval.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'expired' });
  expect((await lookup('cli-v1').expect(201)).body).toEqual({ granted: false });
 });

 it('applies an approved Gateway checkpoint and refuses rollback over an external writer', async () => {
  const workspace = resolve(policyHome, 'workspace');
  writeFileSync(resolve(workspace, 'file.txt'), 'before');
  const run = await db.agentRun.create({ data: { userId, spaceId, spaceType: 'work', input: 'checkpoint', metadata: { sessionId: 'checkpoint-session' } } });
  await request(app.getHttpServer()).post(`/api/runs/${run.id}/tool-calls`).auth(auth(), { type: 'bearer' })
   .send({ id: 'checkpoint-call', name: 'checkpoint.write', input: { changes: [{ path: 'file.txt', content: 'after', expectedBefore: 'before' }] }, idempotencyKey: 'checkpoint-call' }).expect(201);
  worker.start(); await waitFor(run.id, 'waiting_for_approval');
  expect(readFileSync(resolve(workspace, 'file.txt'), 'utf8')).toBe('before');
  const approval = await db.runApproval.findFirstOrThrow({ where: { runId: run.id, status: 'pending' } });
  await request(app.getHttpServer()).post(`/api/runs/${run.id}/approvals/${approval.id}/decide`).auth(auth(), { type: 'bearer' }).send({ decision: 'approved' }).expect(201);
  await waitFor(run.id, 'succeeded'); worker.stop();
  expect(readFileSync(resolve(workspace, 'file.txt'), 'utf8')).toBe('after');
  const step = await db.runStep.findFirstOrThrow({ where: { runId: run.id, kind: 'tool_call' } });
  const checkpointId = (step.output as any).checkpointId;
  expect(typeof checkpointId).toBe('string');
  const service = new GatewayCheckpointService(db, { [spaceId]: workspace });
  writeFileSync(resolve(workspace, 'file.txt'), 'external');
  await expect(service.tools()[1].execute({ checkpointId }, { runId: run.id, userId, toolCallId: 'rollback' })).rejects.toThrow('conflict');
  expect(readFileSync(resolve(workspace, 'file.txt'), 'utf8')).toBe('external');
  writeFileSync(resolve(workspace, 'file.txt'), 'after');
  await service.tools()[1].execute({ checkpointId }, { runId: run.id, userId, toolCallId: 'rollback' });
  expect(readFileSync(resolve(workspace, 'file.txt'), 'utf8')).toBe('before');
 }, 20000);

 it('cancels descendants immediately with the parent before another Worker poll', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'cancel tree' }).expect(201);
  const parentId = response.body.run.id;
  const child = await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`).auth(auth(), { type: 'bearer' })
   .send({ toolCallId: 'child', agent: 'worker', prompt: 'child work' }).expect(201);
  const grandchild = await request(app.getHttpServer()).post(`/api/runs/${child.body.id}/subagents`).auth(auth(), { type: 'bearer' })
   .send({ toolCallId: 'grandchild', agent: 'worker', prompt: 'grandchild work' }).expect(201);
  await db.runStep.create({ data: { runId: grandchild.body.id, seq: 1, kind: 'tool_call', status: 'started', input: { name: 'file_write' } } });
  await request(app.getHttpServer()).post(`/api/runs/${parentId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  const ids = [parentId, child.body.id, grandchild.body.id];
  expect((await db.agentRun.findMany({ where: { id: { in: ids } } })).every(run => run.status === 'cancelled' && run.executionToken === null)).toBe(true);
  expect(await db.outboxEvent.count({ where: { aggregateId: { in: ids }, status: 'pending', topic: { in: ['run.requested', 'tool.requested'] } } })).toBe(0);
  expect(await db.runStep.findFirstOrThrow({ where: { runId: grandchild.body.id, kind: 'tool_call' } })).toMatchObject({ status: 'unknown', output: null });
  expect((await db.runStep.findMany({ where: { runId: { in: ids }, kind: 'subagent' } })).every(step => step.status === 'failed')).toBe(true);
 });

 it('closes the active child provider stream when its parent is cancelled', async () => {
  const previous = process.env.OCEAN_SUBAGENT_POLICIES;
  let parentId: string | undefined;
  const marker = 'Hold provider until interrupted: active Gateway child';
  const selectChild = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(marker));
  process.env.OCEAN_SUBAGENT_POLICIES = JSON.stringify({ 'held-reader': { modelId: providerModelId, allowedTools: [] } });
  const until = async (predicate: () => boolean) => {
   const deadline = Date.now() + 8000;
   while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Child provider never opened or closed');
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'cancel an active child' }).expect(201);
   parentId = response.body.run.id;
   if (!parentId) throw new Error('Missing parent Run identity');
   const child = await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`)
    .auth(auth(), { type: 'bearer' }).send({ toolCallId: 'held-child', agent: 'held-reader', prompt: marker }).expect(201);
   const ids = [parentId, child.body.id];
   worker.start();
   await until(() => providerContract.requests.some(selectChild));
   const before = await db.runStep.findFirstOrThrow({ where: { runId: child.body.id, kind: 'model_call', status: 'started' } });
   expect(providerContract.interruptedRequests.filter(selectChild)).toHaveLength(0);

   await request(app.getHttpServer()).post(`/api/runs/${parentId}/cancel`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(selectChild));
   const runs = await db.agentRun.findMany({ where: { id: { in: ids } } });
   expect(runs).toHaveLength(2);
   expect(runs.every(run => run.status === 'cancelled' && run.executionToken === null)).toBe(true);
   expect(await db.runStep.findUniqueOrThrow({ where: { id: before.id } })).toMatchObject({ status: 'interrupted', output: null });
   expect(await db.outboxEvent.count({ where: { aggregateId: { in: ids }, status: 'pending' } })).toBe(0);
   expect(await db.auditLog.count({ where: { runId: { in: ids }, action: 'tool.execute' } })).toBe(0);
   expect(providerContract.requests.filter(selectChild)).toHaveLength(1);
   expect(providerContract.interruptedRequests.filter(selectChild)).toHaveLength(1);
  } finally {
   // If an assertion fails while the loopback stream is held, still cancel
   // the fixture parent so teardown does not leave an open connection.
   if (parentId && !providerContract.interruptedRequests.some(selectChild)) {
    await request(app.getHttpServer()).post(`/api/runs/${parentId}/cancel`)
     .auth(auth(), { type: 'bearer' }).send({}).timeout(3000).catch(() => {});
   }
   worker.stop();
   if (previous === undefined) delete process.env.OCEAN_SUBAGENT_POLICIES;
   else process.env.OCEAN_SUBAGENT_POLICIES = previous;
  }
 }, 20000);

 it('prevents child agents from bypassing their tool policy through HTTP tool requests', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'restricted parent' }).expect(201);
  const parentId = response.body.run.id;
  const child = await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`).auth(auth(), { type: 'bearer' })
   .send({ toolCallId: 'restricted-child', agent: 'reader', prompt: 'read only' }).expect(201);
  await db.outboxEvent.deleteMany({ where: { aggregateId: child.body.id, topic: 'run.requested' } });
  await request(app.getHttpServer()).post(`/api/runs/${child.body.id}/tool-calls`).auth(auth(), { type: 'bearer' })
   .send({ id: 'forbidden-write', name: 'counter.increment', input: { key: 'forbidden' }, idempotencyKey: 'forbidden-write' }).expect(201);
  worker.start(); await waitFor(child.body.id, 'failed'); await waitFor(parentId, 'failed'); worker.stop();
  expect(await db.runApproval.count({ where: { runId: child.body.id } })).toBe(0);
  expect(await db.auditLog.count({ where: { runId: child.body.id, action: 'tool.execute' } })).toBe(0);
  const step = await db.runStep.findFirstOrThrow({ where: { runId: parentId, kind: 'subagent' } });
  expect(step.status).toBe('failed');
 });

 it('streams a provider tool call through cancellation, retry, session approval and completion', async () => {
  const requestsBeforeCancellation = providerContract.requests.length;
  const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Provider fixture' } });
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Provider contract',
    metadata: { modelId: providerModelId, sessionId: session.id, systemPrompt: 'System fixture', appendSystemPrompt: 'Extra fixture' } }).expect(201);
  const runId = response.body.run.id;
  await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
  expect(await db.runStep.count({ where: { runId } })).toBe(0);
  expect(providerContract.requests).toHaveLength(requestsBeforeCancellation);
  await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(201);

  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  try {
   worker.start();
   await waitFor(runId, 'waiting_for_approval');
   expect(providerContract.requests.slice(requestsBeforeCancellation)).toHaveLength(1);
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   expect(approval.argsHash).toBeTruthy();
   expect(approval.policyVersion).toBeTruthy();
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(0);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${approval.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved', scope: 'session' }).expect(201);
   await waitFor(runId, 'succeeded');
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: approval.id } }))
    .toMatchObject({ status: 'approved', scope: 'session' });
   const steps = await db.runStep.findMany({ where: { runId }, orderBy: { seq: 'asc' } });
   expect(steps.map(({ kind, status }) => [kind, status])).toEqual([
    ['model_call', 'succeeded'], ['approval', 'succeeded'], ['tool_call', 'succeeded'], ['model_call', 'succeeded'],
   ]);
   expect(providerContract.requests.slice(requestsBeforeCancellation)).toHaveLength(2);
   expect(providerContract.requests[requestsBeforeCancellation]).toMatchObject({ model: providerModelId, stream: true });
   expect(providerContract.requests[requestsBeforeCancellation].tools).toEqual(expect.arrayContaining([
    expect.objectContaining({ function: expect.objectContaining({ name: 'echo' }) }),
   ]));
   for (const providerRequest of providerContract.requests.slice(requestsBeforeCancellation)) {
    expect(providerRequest.messages.filter(message => message.role === 'system')).toEqual([
     expect.objectContaining({ role: 'system', content: 'System fixture\n\nExtra fixture' }),
    ]);
    expect(providerRequest.messages.some(message => message.role === 'user')).toBe(true);
   }
   const toolMessage = providerContract.requests[requestsBeforeCancellation + 1].messages.find(({ role }) => role === 'tool');
   expect(toolMessage).toMatchObject({ tool_call_id: 'provider-echo' });
   expect(JSON.parse(toolMessage!.content!)).toEqual({ text: 'provider-round-trip' });
   expect(steps[3].output).toMatchObject({ text: 'OCEAN_PROVIDER_OK', usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 } });
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 30000);

 it('applies permission hook replacements and interrupts through the HTTP Worker', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  const hookFile = resolve(policyHome, 'hooks.json');
  const start = providerContract.requests.length;
  try {
   worker.start();
   for (const decision of [
    { behavior: 'allow', updatedInput: { text: 'hook-replacement' } },
    { behavior: 'deny', message: 'hook-interrupted', interrupt: true },
   ]) {
    const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Permission hook' } });
    const verdict = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
    writeFileSync(hookFile, JSON.stringify({
     trustedSpaces: [spaceId],
     hooks: { PermissionRequest: [{ matcher: '^echo$', hooks: [{ type: 'command', command: `printf '%s' '${verdict}'` }] }] },
    }), { mode: 0o600 });
    const before = providerContract.requests.length;
    const response = await request(app.getHttpServer()).post('/api/chat').auth(auth(), { type: 'bearer' })
     .send({ messages: [{ role: 'user', content: 'Permission hook fixture' }], modelId: providerModelId,
      sessionId: session.id, nonInteractive: true, toolNames: ['echo'], stream: true }).expect(200);
    const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: session.id } } });
    expect(await db.runApproval.count({ where: { runId: run.id } })).toBe(0);
    if (decision.behavior === 'allow') {
     expect(run.status).toBe('succeeded');
     expect(response.text).toContain('hook-replacement');
     const requests = providerContract.requests.slice(before);
     expect(requests).toHaveLength(2);
     expect(requests[1].messages.find(message => message.role === 'tool')?.content).toBe('{"text":"hook-replacement"}');
    } else {
     expect(run.status).toBe('cancelled');
     expect(response.text).toContain('"finishReason":"interrupted"');
     expect(providerContract.requests.slice(before)).toHaveLength(1);
     expect(await db.runStep.count({ where: { runId: run.id, kind: 'tool_call' } })).toBe(0);
    }
   }
  } finally {
   worker.stop();
   registry.register(echo);
   writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {} }), { mode: 0o600 });
   providerContract.requests.splice(start);
  }
 }, 30000);

 const cli = process.env.OCEAN_E2E_CLI_ENTRY;
 (cli ? it : it.skip)('stops fresh CLI and Gateway Runs at the explicit model-turn boundary', async () => {
  const workspace = mkdtempSync(resolve(tmpdir(), 'ocean-turn-limit-'));
  const echo = registry.get('echo')!;
  const executeEcho = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute: executeEcho });
  const env = { ...process.env, HOME: workspace, USERPROFILE: workspace, OCEAN_API_KEY: auth(),
   OCEAN_GATEWAY_URL: await app.getUrl(), DEFAULT_AI_PROVIDER: 'local', LOCAL_MODEL: providerModelId,
   LOCAL_BASE_URL: providerContract.baseURL, LOCAL_API_KEY: 'fixture', OCEAN_AGENT_CORE: '' };
  const query = async (prompt: string, withTool: boolean) => {
   const proc = promisify(execFile)(process.execPath, [cli!, '-p', '--workspace', workspace, '--user', userId,
    '--model', providerModelId, '--tools', withTool ? 'file_read' : '', '--setting-sources', '',
    '--max-turns', '1', '--output-format', 'json', prompt], { env, cwd: workspace, timeout: 12000 });
   proc.child.stdin?.end();
   return proc.then(result => JSON.parse(result.stdout), error => JSON.parse(error.stdout));
  };
  const run = async (input: string, tools: string[]) => (await request(app.getHttpServer()).post('/api/runs')
   .auth(auth(), { type: 'bearer' }).send({ space: { id: spaceId, type: 'work' }, input,
    metadata: { modelId: providerModelId, nonInteractive: true, maxTurns: 1, toolNames: tools } }).expect(201)).body.run.id;
  const calls = (prompt: string) => providerContract.requests.filter(req =>
   req.messages.some(message => message.role === 'user' && message.content === prompt));
  try {
   writeFileSync(resolve(workspace, 'note.txt'), 'CLI turn-budget receipt');
   expect(await query('CLI budget terminal fixture', false))
    .toMatchObject({ status: 'succeeded', text: 'OCEAN_PROVIDER_OK' });
   expect(calls('CLI budget terminal fixture')).toHaveLength(1);
   const cappedCli = await query('OCEAN_BUDGET_ROUNDS: CLI fresh tool', true);
   expect(cappedCli).toMatchObject({ status: 'failed', error: 'Agent execution exceeded maximum steps' });
   const saved = JSON.parse(readFileSync(resolve(workspace, '.ocean', 'sessions', cappedCli.sessionId + '.json'), 'utf8'));
   expect(saved.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant', 'tool']);
   expect(JSON.stringify(saved.messages.at(-1))).toContain('CLI turn-budget receipt');
   expect(calls('OCEAN_BUDGET_ROUNDS: CLI fresh tool')).toHaveLength(1);

   worker.start();
   const terminal = await run('Gateway budget terminal fixture', []);
   await waitFor(terminal, 'succeeded');
   expect(calls('Gateway budget terminal fixture')).toHaveLength(1);
   const capped = await run('OCEAN_BUDGET_ROUNDS: Gateway fresh tool', ['echo']);
   await waitFor(capped, 'failed');
   expect((await db.runEvent.findFirstOrThrow({ where: { runId: capped, type: 'run.failed' } })).payload)
    .toMatchObject({ message: expect.stringContaining('used 1 model turns (limit 1)') });
   expect(calls('OCEAN_BUDGET_ROUNDS: Gateway fresh tool')).toHaveLength(1);
   expect(executeEcho).toHaveBeenCalledTimes(1);
   expect(await db.runStep.findMany({ where: { runId: capped, kind: 'tool_call' }, select: { status: true, output: true } }))
    .toEqual([{ status: 'succeeded', output: { text: 'budget-receipt' } }]);
  } finally {
   worker.stop();
   registry.register(echo);
   rmSync(workspace, { recursive: true, force: true });
  }
 }, 35000);

 (cli ? it : it.skip)('preserves the model-turn budget after a settled receipt and same-Run restart', async () => {
  const workspace = mkdtempSync(resolve(tmpdir(), 'ocean-resume-budget-'));
  const localPrompt = 'OCEAN_BUDGET_ROUNDS: CLI resume after receipt';
  const gatewayPrompt = 'OCEAN_BUDGET_ROUNDS: Gateway after receipt';
  const echo = registry.get('echo')!;
  const executeEcho = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute: executeEcho });
  writeFileSync(resolve(workspace, 'note.txt'), 'READ_ONLY_BUDGET_RECEIPT');
  const env = { ...process.env, HOME: workspace, USERPROFILE: workspace, OCEAN_API_KEY: auth(),
   OCEAN_GATEWAY_URL: await app.getUrl(), DEFAULT_AI_PROVIDER: 'local', LOCAL_MODEL: providerModelId,
   LOCAL_BASE_URL: providerContract.baseURL, LOCAL_API_KEY: 'fixture', OCEAN_AGENT_CORE: '' };
  const args = [cli!, '-p', '--workspace', workspace, '--user', userId, '--model', providerModelId,
   '--tools', 'file_read', '--setting-sources', '', '--max-turns', '2'];
  const child = spawn(process.execPath, [...args, '--output-format', 'stream-json', localPrompt],
   { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  let output = '', errors = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });
  const calls = (prompt: string) => providerContract.requests.filter(req =>
   req.messages.some(message => message.role === 'user' && message.content === prompt));
  try {
   const deadline = Date.now() + 10000;
   while (!calls(localPrompt).some(req => req.messages.some(message => message.tool_call_id === 'budget-round-1'))) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error('Missing first durable tool receipt: ' + errors);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
   expect(calls(localPrompt)).toHaveLength(2);
   child.kill('SIGKILL');
   expect((await exited)[1]).toBe('SIGKILL');
   const sessionId = output.trim().split('\n').map(line => JSON.parse(line))
    .find(event => event.type === 'session')?.sessionId;
   expect(sessionId).toEqual(expect.any(String));
   const sessionFile = resolve(workspace, '.ocean', 'sessions', sessionId + '.json');
   const runId = JSON.parse(readFileSync(sessionFile, 'utf8')).coreTurn.runId;
   const resumed = promisify(execFile)(process.execPath, [...args, '--output-format', 'json', '--resume', sessionId],
    { cwd: workspace, env, timeout: 12000 });
   resumed.child.stdin?.end();

   const outcome = await resumed.then(result => ({ succeeded: true, stdout: result.stdout }),
    error => ({ succeeded: false, stdout: error.stdout }));
   expect(outcome.succeeded).toBe(false);
   expect(JSON.parse(outcome.stdout)).toMatchObject({
    status: 'failed', sessionId, error: 'Agent execution exceeded maximum steps',
   });
   const saved = JSON.parse(readFileSync(sessionFile, 'utf8'));
   expect(saved.coreTurn.runId).toBe(runId);
   expect(saved.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool']);
   const requests = calls(localPrompt);
   expect(requests).toHaveLength(3);
   expect(requests.map(req => req.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id)))
    .toEqual([[], ['budget-round-1'], ['budget-round-1']]);

   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: gatewayPrompt,
     metadata: { modelId: providerModelId, nonInteractive: true, maxTurns: 2, toolNames: ['echo'] } }).expect(201);
   const gatewayRunId = response.body.run.id;
   worker.start();
   await waitFor(gatewayRunId, 'failed');
   expect((await db.runEvent.findFirstOrThrow({ where: { runId: gatewayRunId, type: 'run.failed' } })).payload)
    .toMatchObject({ message: expect.stringContaining('used 2 model turns (limit 2)') });
   expect(calls(gatewayPrompt)).toHaveLength(2);
   expect(executeEcho).toHaveBeenCalledTimes(2);
   expect(await db.runStep.count({ where: { runId: gatewayRunId, kind: 'model_call', status: 'succeeded' } })).toBe(2);
   expect(await db.runStep.count({ where: { runId: gatewayRunId, kind: 'tool_call', status: 'succeeded' } })).toBe(2);
  } finally {
   worker.stop();
   registry.register(echo);
   if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
   await exited;
   rmSync(workspace, { recursive: true, force: true });
  }
 }, 35000);

 (cli ? it : it.skip)('replays the same model input after CLI SIGKILL and through the Gateway Worker', async () => {
  const home = mkdtempSync(resolve(tmpdir(), 'ocean-cli-resume-'));
  const prompt = 'OCEAN_RESUME_FIRST_REQUEST';
  const first = providerContract.requests.length;
  const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_API_KEY: auth(),
   DEFAULT_AI_PROVIDER: 'local', LOCAL_MODEL: providerModelId, LOCAL_BASE_URL: providerContract.baseURL,
   LOCAL_API_KEY: 'fixture', OCEAN_AGENT_CORE: '' };
  const args = [cli!, '-p', '--model', providerModelId, '--tools', '', '--system-prompt', 'Resume fixture'];
  const child = spawn(process.execPath, [...args, '--output-format', 'stream-json', prompt], {
   cwd: policyHome, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let output = '', errors = '';
  child.stdout?.on('data', chunk => { output += chunk; });
  child.stderr?.on('data', chunk => { errors += chunk; });
  try {
   const deadline = Date.now() + 10000;
   while (providerContract.requests.length === first) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`CLI never called provider: ${errors}`);
    await new Promise(resolve => setTimeout(resolve, 30));
   }
   child.kill('SIGKILL');
   expect((await exited)[1]).toBe('SIGKILL');
   const session = output.trim().split('\n').map(line => JSON.parse(line)).find(event => event.type === 'session');
   expect(session?.sessionId).toBeTruthy();
   const sessionFile = resolve(home, '.ocean', 'sessions', `${session.sessionId}.json`);
   const runId = JSON.parse(readFileSync(sessionFile, 'utf8')).coreTurn.runId;
   const resume = promisify(execFile)(process.execPath, [...args, '--output-format', 'json', '--resume', session.sessionId], {
    cwd: policyHome, env, timeout: 10000,
   });
   resume.child.stdin?.end();
   const resumed = await resume;
   expect(JSON.parse(resumed.stdout.trim())).toMatchObject({ status: 'succeeded', text: 'OCEAN_PROVIDER_OK', sessionId: session.sessionId });
   const saved = JSON.parse(readFileSync(sessionFile, 'utf8'));
   expect(saved.coreTurn.runId).toBe(runId);
   expect(saved.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant']);

   worker.start();
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: prompt,
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: [], systemPrompt: 'Resume fixture' } }).expect(201);
   await waitFor(response.body.run?.id ?? response.body.id, 'succeeded');
   const calls = providerContract.requests.slice(first);
   expect(calls).toHaveLength(3);
   const checkpoint = (call: typeof calls[number]) => ({
    model: call.model, stream: call.stream, messages: call.messages.map(({ role, content }) => ({ role, content })),
    tools: call.tools ?? [],
   });
   expect(checkpoint(calls[1])).toEqual(checkpoint(calls[0]));
   expect(checkpoint(calls[2])).toEqual(checkpoint(calls[1]));
  } finally {
   worker.stop();
   if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
   await exited;
   rmSync(home, { recursive: true, force: true });
  }
 }, 35000);

 (cli ? it : it.skip)('applies print tool selection across CLI, HTTP, Worker and provider', async () => {
  const execute = promisify(execFile);
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: false });
  const firstRequest = providerContract.requests.length;
  try {
   worker.start();
   for (const [selection, expectedTools] of [['echo', ['echo']], ['', []], ['default', undefined]] as const) {
    const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Tool selection' } });
    const before = providerContract.requests.length;
    const { stdout } = await execute(process.execPath, [
     cli!, '-p', '--gateway', '--tools', selection, '--resume', session.id, '--model', providerModelId,
     '--output-format', 'json', 'Tool selection fixture',
    ], {
     cwd: policyHome,
     env: { ...process.env, OCEAN_GATEWAY_URL: await app.getUrl(), OCEAN_API_KEY: auth() },
     timeout: 10000,
    });
    expect(stdout).toContain('OCEAN_PROVIDER_OK');
    const run = await db.agentRun.findFirstOrThrow({
     where: { userId, metadata: { path: ['sessionId'], equals: session.id } },
    });
    const requests = providerContract.requests.slice(before);
    expect(requests).toHaveLength(selection === '' ? 1 : 2);
    for (const providerRequest of requests) {
     const names = (providerRequest.tools ?? []).map(tool => tool.function.name);
     if (expectedTools) expect(names).toEqual(expectedTools);
     else expect(names.length).toBeGreaterThan(1);
     expect(names).not.toContain('ask_user');
    }
    if (expectedTools) expect(run.metadata).toMatchObject({ toolNames: expectedTools });
    else expect(run.metadata).not.toHaveProperty('toolNames');
   }
  } finally {
   worker.stop();
   registry.register(echo);
   providerContract.requests.splice(firstRequest);
  }
 }, 35000);

 (cli ? it : it.skip)('routes Gateway print approvals to the stdio host', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  const start = providerContract.requests.length;
  try {
   worker.start();
   for (const [behavior, replacement, interrupt] of [
    ['allow', undefined], ['allow', { text: 'sdk-replacement' }], ['allow', { text: 42 }], ['deny', undefined], ['deny', undefined, true],
   ] as const) {
    const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'SDK approval' } });
    const child = spawn(process.execPath, [
     cli!, '-p', '--gateway', '--tools', 'echo', '--resume', session.id, '--model', providerModelId,
     '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio',
    ], {
     cwd: policyHome,
     env: { ...process.env, OCEAN_GATEWAY_URL: await app.getUrl(), OCEAN_API_KEY: auth() },
     stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    const timer = setTimeout(() => child.kill(), 10000);
    const lines = createInterface({ input: child.stdout });
    let requestCount = 0;
    const results: unknown[] = [];
    let status: string | undefined;
    let errors = '';
    child.stderr.on('data', chunk => { errors += String(chunk); });
    child.stdin.write(JSON.stringify({ type: 'user', text: 'Approval fixture' }) + '\n');
    try {
     for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'control_request') {
       requestCount++;
       expect(event.request).toMatchObject({ subtype: 'can_use_tool', tool_name: 'echo', tool_use_id: 'provider-echo' });
       child.stdin.write(JSON.stringify({
        type: 'control_response',
        response: { subtype: 'success', request_id: event.request_id, response: { behavior, toolUseID: 'provider-echo', updatedInput: replacement, interrupt } },
       }) + '\n');
      }
      if (event.type === 'tool_result') results.push(event.result);
      if (event.type === 'result') {
       status = event.status;
       child.stdin.end();
      }
     }
     const [exitCode] = await exited;
     expect({ exitCode, errors, requestCount, status }).toMatchObject({
      exitCode: 0, requestCount: 1, status: interrupt ? 'interrupted' : 'succeeded',
     });
     const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: session.id } } });
     expect(await db.runApproval.findFirst({ where: { runId: run.id } })).toMatchObject({
      status: behavior === 'allow' ? 'approved' : 'rejected', scope: 'once',
     });
     expect(await db.runStep.count({ where: { runId: run.id, kind: 'tool_call' } })).toBe(interrupt ? 0 : 1);
     if (behavior === 'allow') {
      const approval = await db.runApproval.findFirstOrThrow({ where: { runId: run.id } });
      expect(approval.args).toEqual({ text: 'provider-round-trip' });
      expect(results).toEqual([typeof replacement?.text === 'number'
       ? { error: 'Invalid replacement tool input.' } : { text: replacement?.text ?? 'provider-round-trip' }]);
      expect(await db.auditLog.count({ where: { runId: run.id, action: 'tool.execute' } }))
       .toBe(typeof replacement?.text === 'number' ? 0 : 1);
     } else {
      expect(results).toEqual(interrupt ? [] : [{ error: 'SDK host denied tool echo.' }]);
      expect(await db.auditLog.count({ where: { runId: run.id, action: 'tool.execute' } })).toBe(0);
     }
    } finally {
     clearTimeout(timer);
     lines.close();
     if (child.exitCode === null) child.kill();
     await exited;
    }
   }
  } finally {
   registry.register(echo);
   providerContract.requests.splice(start);
   worker.stop();
  }
 }, 30000);

 (cli ? it : it.skip).each(['allow', 'deny'] as const)('handles an explicit %s decision and resumes the same session in local CLI and Gateway', async behavior => {
  const interrupt = behavior === 'allow';
  const initialPrompt = interrupt ? 'OCEAN_PARITY_START' : 'OCEAN_PARITY_DENY';
  const echo = registry.get('echo')!;
  const initialRequests = providerContract.requests.length;
  const initialInterrupts = providerContract.interruptedRequests.length;
  const root = mkdtempSync(resolve(policyHome, 'host-parity-'));
  const providerModel = providerModelId;
  const endpoint = await app.getUrl();
  try {
   worker.start();
   for (const host of ['local', 'gateway'] as const) {
    const workspace = resolve(root, host);
    mkdirSync(workspace);
    const file = resolve(workspace, 'parity.txt');
    const before = providerContract.requests.length;
    const interruptedBefore = providerContract.interruptedRequests.length;
    let gatewayWrites = 0;
    registry.register({ ...echo, requiresApproval: true, effect: 'non-idempotent-write', async execute(input) {
     gatewayWrites++;
     writeFileSync(file, String(input.text));
     return echo.execute(input);
    } });
    const hostedSession = host === 'gateway'
     ? await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Host parity' } })
     : undefined;
    const toolName = host === 'local' ? 'file_write' : 'echo';
    const env = {
     ...process.env, HOME: workspace, USERPROFILE: workspace,
     OCEAN_GATEWAY_URL: endpoint, OCEAN_API_KEY: auth(),
     OCEAN_AGENT_CORE: '', DEFAULT_AI_PROVIDER: 'local',
     LOCAL_API_KEY: 'fixture', LOCAL_BASE_URL: providerContract.baseURL, LOCAL_MODEL: providerModel,
    };
    const invoke = async (prompt: string, resume: string | undefined, requestApproval: boolean) => {
     const child = spawn(process.execPath, [
      cli!, '-p', '--workspace', workspace, '--user', userId, '--model', providerModel,
      ...(host === 'gateway' ? ['--gateway'] : ['--permission-mode', 'default', '--setting-sources', '']),
      '--tools', toolName, ...(resume ? ['--resume', resume] : []),
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio',
     ], { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] });
     const exited = once(child, 'exit');
     const lines = createInterface({ input: child.stdout });
     let stderr = '';
     const events: any[] = [];
     let exitCode: number | null | undefined;
     child.stderr.on('data', chunk => { stderr += String(chunk); });
     child.stdin.on('error', () => { /* Child exit is checked below. */ });
     lines.on('line', line => { try { events.push(JSON.parse(line)); } catch { /* Protocol assertions below. */ } });
     const send = (event: object) => child.stdin.write(JSON.stringify(event) + String.fromCharCode(10));
     const waitUntil = async (check: () => boolean) => {
      const deadline = Date.now() + 10000;
      while (!check()) {
       if (Date.now() >= deadline || child.exitCode !== null) {
        throw new Error(host + ' parity timeout: ' + stderr + ' ' + JSON.stringify(events));
       }
       await new Promise(resolve => setTimeout(resolve, 25));
      }
     };
     try {
      send({ type: 'user', id: prompt, text: prompt });
      if (requestApproval) {
       await waitUntil(() => events.some(event => event.type === 'control_request'));
       const approval = events.find(event => event.type === 'control_request');
       expect(approval.request).toMatchObject({ subtype: 'can_use_tool', tool_name: toolName, tool_use_id: 'parity-write' });
       expect(existsSync(file)).toBe(false);
       send({ type: 'control_response', response: {
        subtype: 'success', request_id: approval.request_id, response: { behavior, toolUseID: 'parity-write' },
       } });
      }
      if (requestApproval && interrupt) {
       // Interrupt only after the result has made it back to the provider.
       await waitUntil(() => providerContract.requests.slice(before).some(req =>
        req.messages.some(message => message.role === 'tool' && message.tool_call_id === 'parity-write')));
       expect(readFileSync(file, 'utf8')).toBe('approved');
       send({ type: 'control_request', request_id: 'interrupt', request: { subtype: 'interrupt' } });
      }
      await waitUntil(() => events.some(event => event.type === 'result'));
      child.stdin.end();
      // Exit must be bounded even if a renderer or protocol regression keeps handles open.
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      try { [exitCode] = await exited as [number | null, string | null]; } finally { clearTimeout(timer); }
      if (exitCode !== 0) throw new Error(host + ' parity exit ' + exitCode + ': ' + stderr + ' ' + JSON.stringify(events));
      expect(events.filter(event => event.type === 'control_request')).toHaveLength(requestApproval ? 1 : 0);
      if (requestApproval && interrupt) {
       expect(events.find(event => event.type === 'control_response' && event.response?.request_id === 'interrupt')?.response)
        .toMatchObject({ subtype: 'success' });
      } else {
       expect(events.filter(event => event.type === 'text_delta').map(event => event.delta).join('')).toContain('OCEAN_PROVIDER_OK');
      }
      return events.find(event => event.type === 'result');
     } finally {
      lines.close();
      if (exitCode === undefined && child.exitCode === null) child.kill('SIGKILL');
      await exited;
     }
    };
    const first = await invoke(initialPrompt, hostedSession?.id, true);
    expect(first).toMatchObject({ status: interrupt ? 'interrupted' : 'succeeded', sessionId: expect.any(String) });
    if (interrupt) {
     const interruptDeadline = Date.now() + 5000;
     while (providerContract.interruptedRequests.length === interruptedBefore && Date.now() < interruptDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
     }
    } else {
     expect(existsSync(file)).toBe(false);
     const result = providerContract.requests.slice(before).flatMap(req => req.messages)
      .find(message => message.role === 'tool' && message.tool_call_id === 'parity-write');
     expect(result?.content).toMatch(/denied/i);
    }
    expect(providerContract.interruptedRequests.slice(interruptedBefore)).toHaveLength(interrupt ? 1 : 0);
    if (hostedSession) {
     const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: hostedSession.id } } });
     expect(run.status).toBe(interrupt ? 'cancelled' : 'succeeded');
     expect(await db.runApproval.findFirst({ where: { runId: run.id } })).toMatchObject({
      status: interrupt ? 'approved' : 'rejected',
     });
    }
    // Detect a real replay even if writing the same bytes would be invisible.
    if (interrupt) writeFileSync(file, 'changed after interruption');
    const second = await invoke('OCEAN_PARITY_RESUME', first.sessionId, false);
    expect(second).toMatchObject({ status: 'succeeded', sessionId: first.sessionId });
    if (interrupt) expect(readFileSync(file, 'utf8')).toBe('changed after interruption');
    else expect(existsSync(file)).toBe(false);
    expect(gatewayWrites).toBe(host === 'gateway' && interrupt ? 1 : 0);
    if (hostedSession) {
     const runs = await db.agentRun.findMany({
      where: { userId, metadata: { path: ['sessionId'], equals: hostedSession.id } },
     });
     expect(runs).toHaveLength(2);
     expect(await db.auditLog.count({ where: { runId: { in: runs.map(run => run.id) }, action: 'tool.execute' } }))
      .toBe(interrupt ? 1 : 0);
    }
    const requests = providerContract.requests.slice(before);
    expect(requests).toHaveLength(3);
    expect(requests.at(-1)?.messages).toContainEqual(expect.objectContaining({ role: 'user', content: expect.stringContaining(initialPrompt) }));
   }
  } finally {
   worker.stop();
   registry.register(echo);
   providerContract.requests.splice(initialRequests);
   providerContract.interruptedRequests.splice(initialInterrupts);
   rmSync(root, { recursive: true, force: true });
  }
 }, 45000);

 (cli ? it : it.skip)('interrupts an active provider stream from CLI stdin and continues the session', async () => {
  const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Control protocol' } });
  const firstRequest = providerContract.requests.length;
  const endpoint = await app.getUrl();
  const child = spawn(process.execPath, [
   cli!, '-p', '--gateway', '--tools', '', '--resume', session.id,
   '--input-format', 'stream-json', '--output-format', 'stream-json',
  ], {
   cwd: policyHome,
   env: { ...process.env, OCEAN_GATEWAY_URL: endpoint, OCEAN_API_KEY: auth() },
   stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  const events: any[] = [];
  lines.on('line', line => { try { events.push(JSON.parse(line)); } catch { /* checked through expected events */ } });
  let errors = '';
  child.stderr.on('data', chunk => { errors += String(chunk); });
  const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n');
  const control = (id: string, request: object) => send({ type: 'control_request', request_id: id, request });
  const waitUntil = async (condition: () => boolean) => {
   const deadline = Date.now() + 8000;
   while (!condition()) {
    if (Date.now() >= deadline || child.exitCode !== null) throw new Error(`CLI control timed out: ${errors} ${JSON.stringify(events)}`);
    await new Promise(resolve => setTimeout(resolve, 30));
   }
  };

  try {
   worker.start();
   control('init', { subtype: 'initialize', systemPrompt: 'Control fixture' });
   control('model', { subtype: 'set_model', model: providerModelId });
   send({ type: 'user', id: 'first', text: 'Hold provider until interrupted' });
   await waitUntil(() => providerContract.requests.length > firstRequest);
   const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: session.id } } });
   control('interrupt', { subtype: 'interrupt' });
   await waitUntil(() => events.some(event => event.type === 'result' && event.requestId === 'first' && event.status === 'interrupted'));
   await waitFor(run.id, 'cancelled');
   await waitUntil(() => providerContract.interruptedRequests.length > 0);
   send({ type: 'user', id: 'next', text: 'Finish without tools' });
   child.stdin.end();
   await waitUntil(() => events.some(event => event.type === 'result' && event.requestId === 'next' && event.status === 'succeeded'));
   expect(await exited).toEqual([0, null]);
   expect(events.filter(event => event.type === 'control_response').map(event => event.response)).toEqual([
    expect.objectContaining({ request_id: 'init', subtype: 'success' }),
    expect.objectContaining({ request_id: 'model', subtype: 'success' }),
    expect.objectContaining({ request_id: 'interrupt', subtype: 'success' }),
   ]);
   expect(providerContract.requests.slice(firstRequest)).toHaveLength(2);
   expect(providerContract.requests.at(-1)?.messages).toContainEqual(expect.objectContaining({ role: 'system', content: 'Control fixture' }));
  } finally {
   child.kill();
   lines.close();
   await exited;
   worker.stop();
   providerContract.requests.splice(firstRequest);
   providerContract.interruptedRequests.length = 0;
  }
 }, 30000);

});
, hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}` }] }],
   } }));
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'A02 terminal tool refusal',
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: ['echo'] } }).expect(201);
   const runId = response.body.run.id;
   worker.start(); await waitFor(runId, 'failed');
   expect(execute).not.toHaveBeenCalled();
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
   const history = await new PrismaRuntimeEventStore(db).read(runId);
   expect(history.some(e => e.type === 'tool.proposed')).toBe(true);
   expect(history.some(e => e.type === 'tool.prepared' || e.type === 'tool.settled')).toBe(false);
   expect(replayRuntime(runId, history).state).toBe('failed');
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(409);
  } finally {
   worker.stop(); registry.register(echo); writeFileSync(hookFile, previous);
  }
 }, 20000);
 it('atomically records an uncertain thrown write in both Runtime journals', async () => {
  const counter = registry.get('counter.increment')!;
  const effectFile = resolve(policyHome, 'a02-unknown-' + randomUUID());
  const key = 'a02-' + randomUUID();
  const execute = jest.fn(async () => {
   writeFileSync(effectFile, 'effect');
   throw new Error('provider receipt lost');
  });
  registry.register({ ...counter, requiresApproval: true, execute });
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'A02 uncertain write' }).expect(201);
   const runId = response.body.run.id;
   await db.outboxEvent.deleteMany({ where: { aggregateId: runId } });
   await db.$transaction(tx => new OutboxService(db).enqueueToolRequested(tx, {
    version: 1, runId, userId, toolCall: { id: 'a02-write', name: 'counter.increment', input: { key }, idempotencyKey: key },
   }));
   worker.start(); await waitFor(runId, 'waiting_for_approval');
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${approval.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved' }).expect(201);
   await waitFor(runId, 'failed');
   expect(execute).toHaveBeenCalledTimes(1);
   expect(readFileSync(effectFile, 'utf8')).toBe('effect');
   const step = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'tool_call' } });
   expect(step.status).toBe('unknown');
   const stream = new PrismaRuntimeEventStore(db);
   expect(replayRuntime(runId, await stream.read(runId))).toMatchObject({ state: 'failed', pendingTools: { 'a02-write': 'unknown' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(409);
   const receipt = jest.fn().mockResolvedValue({ status: 'succeeded', idempotencyKey: key, output: { receipt: 'fixture-proof' } });
   const reconciler = new ToolOutcomeReconciler(db, new Map([['counter.increment', { query: receipt }]]));
   await expect(reconciler.reconcile(step.id)).resolves.toBe('succeeded');
   expect(replayRuntime(runId, await stream.read(runId))).toMatchObject({ state: 'failed', pendingTools: { 'a02-write': 'succeeded' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(409);
   expect(execute).toHaveBeenCalledTimes(1);
  } finally {
   worker.stop(); registry.register(counter); rmSync(effectFile, { force: true });
  }
 }, 20000);
 it('closes a pending PreToolUse hook when cancelled before execution', async () => {
  const hookMarker = 'Hold provider until interrupted: pending synthetic PreToolUse hook';
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute });
  writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   PreToolUse: [{ matcher: '^echo$', hooks: [{ type: 'prompt', timeout: 5,
    prompt: `OCEAN_PROMPT_HOOK_FIXTURE: ${hookMarker} $ARGUMENTS` }] }],
  } }));
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(hookMarker));
  const until = async (condition: () => boolean, explanation: string) => {
   const deadline = Date.now() + 2500;
   while (!condition()) {
    if (Date.now() >= deadline) throw new Error(explanation);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  const before = providerContract.requests.length;
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Use local fixture echo',
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: ['echo'] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'PreToolUse did not start');
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(matching), 'Cancelled PreToolUse hook kept the provider stream open');
   expect(await db.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
   expect(execute).not.toHaveBeenCalled();
   expect(providerContract.requests.slice(before)).toHaveLength(2);
  } finally {
   worker.stop();
   registry.register(echo);
   writeFileSync(hookFile, previous);
  }
 }, 12000);
 it('closes a pending PermissionRequest hook when cancelled before execution', async () => {
  const hookMarker = 'Hold provider until interrupted: pending synthetic PermissionRequest hook';
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: true, execute });
  writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   PermissionRequest: [{ matcher: '^echo$', hooks: [{ type: 'prompt', timeout: 5,
    prompt: `OCEAN_PROMPT_HOOK_FIXTURE: ${hookMarker} $ARGUMENTS` }] }],
  } }));
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(hookMarker));
  const until = async (condition: () => boolean, explanation: string) => {
   const deadline = Date.now() + 2500;
   while (!condition()) {
    if (Date.now() >= deadline) throw new Error(explanation);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  const before = providerContract.requests.length;
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Request approval for local fixture echo',
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: ['echo'] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'PermissionRequest did not start');
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(matching), 'Cancelled PermissionRequest hook kept the provider stream open');
   expect(await db.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(0);
   expect(await db.runApproval.count({ where: { runId } })).toBe(0);
   expect(execute).not.toHaveBeenCalled();
   expect(providerContract.requests.slice(before)).toHaveLength(2);
  } finally {
   worker.stop();
   registry.register(echo);
   writeFileSync(hookFile, previous);
  }
 }, 12000);
 it.each([
  { maxTurns: 1, expectedStatus: 'failed' },
  { maxTurns: 2, expectedStatus: 'succeeded' },
 ])('persists Stop feedback and enforces a $maxTurns-turn limit through the real queue', async ({ maxTurns, expectedStatus }) => {
  const hookFile = resolve(policyHome, 'hooks.json');
  const previous = readFileSync(hookFile, 'utf8');
  const marker = resolve(policyHome, 'stop-once-' + maxTurns);
  const before = providerContract.requests.length;
  const script = `const fs=require('node:fs');const p=${JSON.stringify(marker)};if(!fs.existsSync(p)){fs.writeFileSync(p,'1');console.log(JSON.stringify({decision:'block',reason:'verify before stopping'}));}`;
  try {
   writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: { Stop: [{ hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}` }] }] } }));
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'Stop hook continuation',
     metadata: { modelId: providerModelId, maxTurns, toolNames: [] } }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   worker.start(); await waitFor(runId, expectedStatus);
   // Stop feedback always queues a continuation delivery. Even when the
   // turn limit prevents its model call, wait for its durable acknowledgment.
   const ackDeadline = Date.now() + 5000;
   let processed = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested', status: 'processed' } });
   while (processed < 2 && Date.now() < ackDeadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
    processed = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested', status: 'processed' } });
   }
   expect(processed).toBe(2);
   expect(providerContract.requests.slice(before)).toHaveLength(maxTurns);
   const steps = await db.runStep.findMany({ where: { runId, kind: 'model_call' }, orderBy: { seq: 'asc' } });
   expect(steps).toHaveLength(maxTurns);
   expect(steps.every(step => step.status === 'succeeded')).toBe(true);
   expect(steps[0].output).toMatchObject({ hookFeedback: 'verify before stopping' });
   if (maxTurns === 1) {
    expect((await db.runEvent.findFirstOrThrow({ where: { runId, type: 'run.failed' } })).payload)
     .toMatchObject({ message: expect.stringContaining('used 1 model turns (limit 1)') });
   } else {
    expect(steps[1].output).toMatchObject({ text: 'OCEAN_PROVIDER_OK' });
    expect(JSON.stringify(providerContract.requests[before + 1].messages)).toContain('verify before stopping');
   }
  } finally { worker.stop(); writeFileSync(hookFile, previous); rmSync(marker, { force: true }); }
 }, 20000);

 it('allows only one retry transition when concurrent requests see the same cancelled Run', async () => {
  const create = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Concurrent retry fixture', metadata: { toolNames: [] } }).expect(201);
  const runId = create.body.run.id;
  await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  const beforeDeliveries = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } });
  const beforeEvents = await db.runEvent.count({ where: { runId } });
  const get = runService.get.bind(runService);
  let readers = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const timer = setTimeout(release, 2500);
  // Force the real HTTP requests to share their pre-transaction snapshot;
  // keep the Run transitions, event journal and outbox in real PostgreSQL.
  const getSpy = jest.spyOn(runService, 'get').mockImplementation(async (id, caller) => {
   const snapshot = await get(id, caller);
   if (id === runId && readers < 2) {
    readers++;
    if (readers === 2) release();
    await ready;
   }
   return snapshot;
  });
  try {
   const resend = () => request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).timeout({ deadline: 8000 });
   const responses = await Promise.all([resend(), resend()]);
   expect(readers).toBe(2);
   expect(responses.map(resp => resp.status).sort()).toEqual([201, 409]);
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } })).toBe(beforeDeliveries + 1);
   expect(await db.runEvent.count({ where: { runId } })).toBe(beforeEvents + 1);
  } finally {
   clearTimeout(timer);
   getSpy.mockRestore();
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  }
 }, 14000);
 it.each([false, true])('reconciles a cancelled tool and continues on explicit retry (batch=%s)', async batch => {
  const hookMarker = `Hold provider until interrupted: post-effect recovery probe batch=${batch}`;
  const path = resolve(policyHome, 'hooks.json');
  const effectPath = resolve(policyHome, `synthetic-effect-${randomUUID()}`);
  const previous = readFileSync(path, 'utf8');
  const echo = registry.get('echo')!;
  let invocations = 0;
  const dispatched: string[] = [];
  registry.register({ ...echo, requiresApproval: false,
   async execute(input, context) {
    invocations++;
    dispatched.push(String(input.text));
    writeFileSync(effectPath, String(invocations));
    return echo.execute(input, context);
   },
  });
  writeFileSync(path, JSON.stringify({ trustedSpaces: [spaceId], hooks: {
   PostToolUse: [{ matcher: '^echo$', hooks: [{ type: 'prompt', timeout: 3,
    prompt: `OCEAN_PROMPT_HOOK_FIXTURE: ${hookMarker} $ARGUMENTS` }] }],
  } }));
  const matching = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(hookMarker));
  const until = async (condition: () => boolean | Promise<boolean>, explanation: string) => {
   const deadline = Date.now() + 8000;
   while (!await condition()) {
    if (Date.now() >= deadline) throw new Error(explanation);
    await new Promise(resolve => setTimeout(resolve, 30));
   }
  };
  const before = providerContract.requests.length;
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: batch ? 'OCEAN_HISTORY_BATCH_START: cancelled first effect' : 'Produce one synthetic fixture effect',
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: ['echo'] } }).expect(201);
   const runId = response.body.run.id;
   worker.start();
   await until(() => providerContract.requests.some(matching), 'PostToolUse did not start');
   expect(readFileSync(effectPath, 'utf8')).toBe('1');
   const started = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'tool_call', status: 'started' } });
   await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
   expect(await db.runStep.findUnique({ where: { id: started.id } })).toMatchObject({ status: 'unknown', output: null });
   await until(() => providerContract.interruptedRequests.some(matching), 'PostToolUse did not settle');
   const deliveries = await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } });
   const events = await db.runEvent.count({ where: { runId } });
   const blocked = await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(409);
   expect(blocked.body.message).toContain('tool outcome is unknown');
   expect(await db.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, topic: 'run.requested' } })).toBe(deliveries);
   expect(await db.runEvent.count({ where: { runId } })).toBe(events);
   expect(invocations).toBe(1);
   expect(readFileSync(effectPath, 'utf8')).toBe('1');
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(1);
   expect(await db.runStep.findUnique({ where: { id: started.id } })).toMatchObject({ status: 'unknown', output: null });
   expect(providerContract.requests.slice(before)).toHaveLength(2);
   const stream = await new PrismaRuntimeEventStore(db).read(runId);
   const invocation = (started.input as { id: string }).id;
   expect(stream).toContainEqual(expect.objectContaining({
    type: 'tool.settled', invocationId: invocation, outcome: 'unknown',
   }));
   expect(stream.at(-1)).toMatchObject({ type: 'run.transitioned', to: 'cancelled' });

   // The isolated provider reports its own receipt; no executor is called.
   // The wrong key cannot advance either journal.
   const key = started.idempotencyKey;
   if (!key) throw new Error('Expected a durable provider idempotency key');
   const query = jest.fn()
    .mockResolvedValueOnce({ status: 'succeeded', idempotencyKey: key + '-wrong', output: { receipt: 'wrong' } })
    .mockResolvedValueOnce({ status: 'succeeded', idempotencyKey: key, output: { receipt: 'fixture-cancel-proof' } });
   const reconciler = new ToolOutcomeReconciler(db, new Map([['echo', { query }]]));
   await expect(reconciler.reconcile(started.id)).rejects.toThrow('idempotency');
   expect(await new PrismaRuntimeEventStore(db).read(runId)).toEqual(stream);
   expect(await db.runStep.findUniqueOrThrow({ where: { id: started.id } })).toMatchObject({ status: 'unknown' });
   await expect(reconciler.reconcile(started.id)).resolves.toBe('succeeded');
   expect(await new PrismaRuntimeEventStore(db).read(runId)).toEqual([
    ...stream, expect.objectContaining({ type: 'tool.reconciled', invocationId: invocation, outcome: 'succeeded',
     result: { receipt: 'fixture-cancel-proof' } }),
   ]);
   expect(await db.runStep.findUniqueOrThrow({ where: { id: started.id } }))
    .toMatchObject({ status: 'succeeded', output: { receipt: 'fixture-cancel-proof' } });
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, status: 'pending' } })).toBe(0);
   expect(providerContract.requests.slice(before)).toHaveLength(2);
   expect(invocations).toBe(1);

   writeFileSync(path, previous);
   const explicitRetry = await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(201);
   expect(explicitRetry.body.run.status).toBe('queued');
   await waitFor(runId, 'succeeded');
   const expectedCount = batch ? 2 : 1;
   expect(dispatched).toEqual(batch ? ['one', 'two'] : ['provider-round-trip']);
   expect(invocations).toBe(expectedCount);
   expect(readFileSync(effectPath, 'utf8')).toBe(String(expectedCount));
   const resumed = providerContract.requests.slice(before + 2);
   expect(resumed).toHaveLength(1);
   const receipts = resumed[0].messages.filter(message => message.role === 'tool');
   expect(receipts.map(message => message.tool_call_id))
    .toEqual(batch ? ['history-echo-one', 'history-echo-two'] : ['provider-echo']);
   expect(receipts[0].content).toContain('fixture-cancel-proof');
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(expectedCount);
   expect((await new PrismaRuntimeEventStore(db).read(runId)).filter(event => event.type === 'run.retry_after_reconciliation')).toHaveLength(1);

  } finally {
   worker.stop();
   registry.register(echo);
   writeFileSync(path, previous);
   rmSync(effectPath, { force: true });
  }
 }, 24000);
 it('feeds PostToolUse feedback to the next model turn without losing the known tool result', async () => {
  const file = resolve(policyHome, 'hooks.json');
  try {
   writeFileSync(file, JSON.stringify({ trustedSpaces: [spaceId], hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify("console.log(JSON.stringify({decision:'block',reason:'inspect the returned result'}))")}` }] }] } }));
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 post feedback' }).expect(201);
   const runId = response.body.run?.id ?? response.body.id;
   worker.start(); await waitFor(runId, 'succeeded'); worker.stop();
   const tool = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'tool_call' } });
   expect(tool).toMatchObject({ status: 'succeeded', checkpoint: { hookFeedback: 'inspect the returned result' } });
   expect(tool.output).toBeTruthy();
   const model = await db.runStep.findFirstOrThrow({ where: { runId, kind: 'model_call' }, orderBy: { seq: 'desc' } });
   expect(model.output).toMatchObject({ text: '[SIM] inspect the returned result' });
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call' } })).toBe(1);
  } finally { worker.stop(); writeFileSync(file, JSON.stringify({ trustedSpaces: [spaceId], hooks: {} })); }
 }, 20000);

 it('provisions MCP credentials only under the authenticated principal and returns no secrets', async () => {
  await request(app.getHttpServer()).put('/api/mcp-credentials/environment').send({ TOKEN: 'secret' }).expect(401);
  const response = await request(app.getHttpServer()).put('/api/mcp-credentials/environment').auth(auth(), { type: 'bearer' })
   .send({ TOKEN: 'secret' }).expect(200);
  expect(response.body).toEqual({ configuredKeys: ['TOKEN'] });
  const root = resolve(policyHome, 'credentials');
  expect(await readMCPUserEnv(mcpUserHome({ userId }, root))).toEqual({ TOKEN: 'secret' });
  expect(await readMCPUserEnv(mcpUserHome({ userId: 'another-principal' }, root))).toEqual({});
  await request(app.getHttpServer()).put('/api/mcp-credentials/environment').auth(auth(), { type: 'bearer' }).send({ TOKEN: 7 }).expect(400);
  expect(await readMCPUserEnv(mcpUserHome({ userId }, root))).toEqual({ TOKEN: 'secret' });
  await request(app.getHttpServer()).put('/api/mcp-credentials/environment').auth(auth(), { type: 'bearer' }).send({}).expect(200);
  expect(await readMCPUserEnv(mcpUserHome({ userId }, root))).toEqual({});
 });

 it('authorizes OAuth with HTTP identity, completes a public one-time callback and isolates the token', async () => {
  await request(app.getHttpServer()).post('/api/mcp-oauth/fixture/authorize').send({}).expect(401);
  const response = await request(app.getHttpServer()).post('/api/mcp-oauth/fixture/authorize').auth(auth(), { type: 'bearer' }).send({ userId: 'attacker-chosen-user' }).expect(201);
  const url = new URL(response.body.authorizationUrl);
  const state = url.searchParams.get('state')!;
  const callback = await request(app.getHttpServer()).get('/api/mcp-oauth/callback').query({ state, code: 'fixture-code' }).expect(200);
  expect(callback.body).toEqual({ connected: true, serverId: 'fixture' });
  expect(await oauth.accessToken(userId, 'fixture')).toBe('oauth-test-secret');
  await expect(oauth.accessToken('attacker-chosen-user', 'fixture')).rejects.toThrow();
  await request(app.getHttpServer()).get('/api/mcp-oauth/callback').query({ state, code: 'fixture-code' }).expect(400);
  await request(app.getHttpServer()).delete('/api/mcp-oauth/fixture').expect(401);
  await request(app.getHttpServer()).delete('/api/mcp-oauth/fixture').auth(auth(), { type: 'bearer' }).expect(200);
  await expect(oauth.accessToken(userId, 'fixture')).rejects.toThrow();
 });

 it('authenticates persisted API keys and profiles and rejects revoked and expired keys', async () => {
  const keys = new ApiKeyService(db);
  const key = await keys.createApiKey(userId, { name: 'real-e2e' });
  const create = (secret: string) => request(app.getHttpServer()).post('/api/runs').auth(secret, { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'real API key identity' });
  const response = await create(key.key).expect(201);
  expect(response.body.run.userId).toBe(userId);
  expect((await db.apiKey.findUniqueOrThrow({ where: { id: key.id } })).lastUsedAt).toBeTruthy();
  await db.apiKey.update({ where: { id: key.id }, data: { revoked: true } });
  await create(key.key).expect(401);
  const expired = await keys.createApiKey(userId, { name: 'expired', expiresAt: new Date(Date.now() - 1000) });
  await create(expired.key).expect(401);
 });

 it('settles unattended expired Run approval and refuses a late decision without dispatch', async () => {
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: true, execute });
  const start = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 approval expiry fixture', metadata: { toolNames: ['echo'] } }).expect(201);
  const runId = start.body.run.id;
  try {
   worker.start();
   await waitFor(runId, 'waiting_for_approval');
   worker.stop();
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   await db.runApproval.update({ where: { id: approval.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
   const cursor = await db.runEvent.findFirstOrThrow({ where: { runId }, orderBy: { sequence: 'desc' } });
   const maintenance = new ApprovalMaintenanceService(db, runService);
   await maintenance.sweep();
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'expired' });
   expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runStep.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'interrupted' });
   const runtimeEvents = await new PrismaRuntimeEventStore(db).read(runId);
   expect(runtimeEvents.at(-1)).toMatchObject({ type: 'run.transitioned', to: 'cancelled' });
   expect(runtimeEvents.some(event => event.type === 'tool.prepared')).toBe(false);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(409);
   const settled = await request(app.getHttpServer()).get(`/api/runs/${runId}/events`).auth(auth(), { type: 'bearer' })
    .set('Last-Event-ID', String(cursor.sequence)).timeout({ deadline: 6000 }).expect(200);
   expect(settled.text).toContain('"status":"cancelled"');
   expect(settled.text).toContain('event: done');

   await Promise.all([maintenance.sweep(),
    request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${approval.id}/decide`).auth(auth(), { type: 'bearer' })
     .send({ decision: 'approved' }).expect(201),
   ]);
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'expired' });
   expect(await db.outboxEvent.count({ where: { aggregateId: runId, status: 'pending' } })).toBe(0);
   expect(await db.runEvent.count({ where: { runId, sequence: { gt: cursor.sequence }, type: 'run.status_changed' } })).toBe(1);
   expect(execute).not.toHaveBeenCalled();
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 22000);

 it('serializes Gateway approval expiry against the first late HTTP decision', async () => {
  const echo = registry.get('echo')!;
  const execute = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: true, execute });
  const start = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: '调用工具 racing approval expiry fixture', metadata: { toolNames: ['echo'] } }).expect(201);
  const id = start.body.run.id;
  try {
   worker.start();
   await waitFor(id, 'waiting_for_approval');
   worker.stop();
   const record = await db.runApproval.findFirstOrThrow({ where: { runId: id, status: 'pending' } });
   await db.runApproval.update({ where: { id: record.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
   const cursor = await db.runEvent.findFirstOrThrow({ where: { runId: id }, orderBy: { sequence: 'desc' } });
   const expiry = new ApprovalMaintenanceService(db, runService);
   await Promise.all([expiry.sweep(),
    request(app.getHttpServer()).post(`/api/runs/${id}/approvals/${record.id}/decide`).auth(auth(), { type: 'bearer' })
     .send({ decision: 'approved' }).expect(201),
   ]);
   expect(await db.agentRun.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'cancelled' });
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: record.id } })).toMatchObject({ status: 'expired' });
   expect(await db.outboxEvent.count({ where: { aggregateId: id, status: 'pending' } })).toBe(0);
   const events = await db.runEvent.findMany({ where: { runId: id, sequence: { gt: cursor.sequence } }, orderBy: { sequence: 'asc' } });
   expect(events.map(event => event.type)).toEqual(['run.step_completed', 'run.status_changed']);
   expect(events[0].payload).toMatchObject({ step: { status: 'interrupted', output: { decision: 'expired' } } });
   expect(events[1].payload).toMatchObject({ status: 'cancelled' });
   expect(execute).not.toHaveBeenCalled();
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 22000);

 it('binds CLI grants to policyVersion and cleans expired and old superseded approvals', async () => {
  const sessionId = randomUUID(); const args = { path: 'bound.txt' };
  const response = await request(app.getHttpServer()).post('/api/approvals').auth(auth(), { type: 'bearer' })
   .send({ toolName: 'file_write', args, sessionId, policyVersion: 'cli-v1' }).expect(201);
  const id = response.body.id;
  expect(response.body.policyVersion).toBe('cli-v1');
  await request(app.getHttpServer()).post(`/api/approvals/${id}/decide`).auth(auth(), { type: 'bearer' }).send({ decision: 'approved', scope: 'session' }).expect(201);
  const lookup = (policyVersion: string) => request(app.getHttpServer()).post('/api/approvals/session-grant/lookup').auth(auth(), { type: 'bearer' })
   .send({ sessionId, toolName: 'file_write', args, policyVersion });
  expect((await lookup('cli-v1').expect(201)).body).toEqual({ granted: true });
  expect((await lookup('cli-v2').expect(201)).body).toEqual({ granted: false });
  await db.runApproval.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const old = await db.runApproval.create({ data: { userId, toolName: 'file_write', args, source: 'cli', status: 'superseded', updatedAt: new Date(Date.now() - 31 * 86400000) } });
  await new ApprovalMaintenanceService(db, runService).sweep();
  expect(await db.runApproval.findUnique({ where: { id: old.id } })).toBeNull();
  expect(await db.runApproval.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'expired' });
  expect((await lookup('cli-v1').expect(201)).body).toEqual({ granted: false });
 });

 it('applies an approved Gateway checkpoint and refuses rollback over an external writer', async () => {
  const workspace = resolve(policyHome, 'workspace');
  writeFileSync(resolve(workspace, 'file.txt'), 'before');
  const run = await db.agentRun.create({ data: { userId, spaceId, spaceType: 'work', input: 'checkpoint', metadata: { sessionId: 'checkpoint-session' } } });
  await request(app.getHttpServer()).post(`/api/runs/${run.id}/tool-calls`).auth(auth(), { type: 'bearer' })
   .send({ id: 'checkpoint-call', name: 'checkpoint.write', input: { changes: [{ path: 'file.txt', content: 'after', expectedBefore: 'before' }] }, idempotencyKey: 'checkpoint-call' }).expect(201);
  worker.start(); await waitFor(run.id, 'waiting_for_approval');
  expect(readFileSync(resolve(workspace, 'file.txt'), 'utf8')).toBe('before');
  const approval = await db.runApproval.findFirstOrThrow({ where: { runId: run.id, status: 'pending' } });
  await request(app.getHttpServer()).post(`/api/runs/${run.id}/approvals/${approval.id}/decide`).auth(auth(), { type: 'bearer' }).send({ decision: 'approved' }).expect(201);
  await waitFor(run.id, 'succeeded'); worker.stop();
  expect(readFileSync(resolve(workspace, 'file.txt'), 'utf8')).toBe('after');
  const step = await db.runStep.findFirstOrThrow({ where: { runId: run.id, kind: 'tool_call' } });
  const checkpointId = (step.output as any).checkpointId;
  expect(typeof checkpointId).toBe('string');
  const service = new GatewayCheckpointService(db, { [spaceId]: workspace });
  writeFileSync(resolve(workspace, 'file.txt'), 'external');
  await expect(service.tools()[1].execute({ checkpointId }, { runId: run.id, userId, toolCallId: 'rollback' })).rejects.toThrow('conflict');
  expect(readFileSync(resolve(workspace, 'file.txt'), 'utf8')).toBe('external');
  writeFileSync(resolve(workspace, 'file.txt'), 'after');
  await service.tools()[1].execute({ checkpointId }, { runId: run.id, userId, toolCallId: 'rollback' });
  expect(readFileSync(resolve(workspace, 'file.txt'), 'utf8')).toBe('before');
 }, 20000);

 it('cancels descendants immediately with the parent before another Worker poll', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'cancel tree' }).expect(201);
  const parentId = response.body.run.id;
  const child = await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`).auth(auth(), { type: 'bearer' })
   .send({ toolCallId: 'child', agent: 'worker', prompt: 'child work' }).expect(201);
  const grandchild = await request(app.getHttpServer()).post(`/api/runs/${child.body.id}/subagents`).auth(auth(), { type: 'bearer' })
   .send({ toolCallId: 'grandchild', agent: 'worker', prompt: 'grandchild work' }).expect(201);
  await db.runStep.create({ data: { runId: grandchild.body.id, seq: 1, kind: 'tool_call', status: 'started', input: { name: 'file_write' } } });
  await request(app.getHttpServer()).post(`/api/runs/${parentId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  const ids = [parentId, child.body.id, grandchild.body.id];
  expect((await db.agentRun.findMany({ where: { id: { in: ids } } })).every(run => run.status === 'cancelled' && run.executionToken === null)).toBe(true);
  expect(await db.outboxEvent.count({ where: { aggregateId: { in: ids }, status: 'pending', topic: { in: ['run.requested', 'tool.requested'] } } })).toBe(0);
  expect(await db.runStep.findFirstOrThrow({ where: { runId: grandchild.body.id, kind: 'tool_call' } })).toMatchObject({ status: 'unknown', output: null });
  expect((await db.runStep.findMany({ where: { runId: { in: ids }, kind: 'subagent' } })).every(step => step.status === 'failed')).toBe(true);
 });

 it('closes the active child provider stream when its parent is cancelled', async () => {
  const previous = process.env.OCEAN_SUBAGENT_POLICIES;
  let parentId: string | undefined;
  const marker = 'Hold provider until interrupted: active Gateway child';
  const selectChild = (req: typeof providerContract.requests[number]) =>
   req.messages.some(message => message.role === 'user' && message.content?.includes(marker));
  process.env.OCEAN_SUBAGENT_POLICIES = JSON.stringify({ 'held-reader': { modelId: providerModelId, allowedTools: [] } });
  const until = async (predicate: () => boolean) => {
   const deadline = Date.now() + 8000;
   while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Child provider never opened or closed');
    await new Promise(resolve => setTimeout(resolve, 25));
   }
  };
  try {
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: 'cancel an active child' }).expect(201);
   parentId = response.body.run.id;
   if (!parentId) throw new Error('Missing parent Run identity');
   const child = await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`)
    .auth(auth(), { type: 'bearer' }).send({ toolCallId: 'held-child', agent: 'held-reader', prompt: marker }).expect(201);
   const ids = [parentId, child.body.id];
   worker.start();
   await until(() => providerContract.requests.some(selectChild));
   const before = await db.runStep.findFirstOrThrow({ where: { runId: child.body.id, kind: 'model_call', status: 'started' } });
   expect(providerContract.interruptedRequests.filter(selectChild)).toHaveLength(0);

   await request(app.getHttpServer()).post(`/api/runs/${parentId}/cancel`)
    .auth(auth(), { type: 'bearer' }).send({}).expect(201);
   await until(() => providerContract.interruptedRequests.some(selectChild));
   const runs = await db.agentRun.findMany({ where: { id: { in: ids } } });
   expect(runs).toHaveLength(2);
   expect(runs.every(run => run.status === 'cancelled' && run.executionToken === null)).toBe(true);
   expect(await db.runStep.findUniqueOrThrow({ where: { id: before.id } })).toMatchObject({ status: 'interrupted', output: null });
   expect(await db.outboxEvent.count({ where: { aggregateId: { in: ids }, status: 'pending' } })).toBe(0);
   expect(await db.auditLog.count({ where: { runId: { in: ids }, action: 'tool.execute' } })).toBe(0);
   expect(providerContract.requests.filter(selectChild)).toHaveLength(1);
   expect(providerContract.interruptedRequests.filter(selectChild)).toHaveLength(1);
  } finally {
   // If an assertion fails while the loopback stream is held, still cancel
   // the fixture parent so teardown does not leave an open connection.
   if (parentId && !providerContract.interruptedRequests.some(selectChild)) {
    await request(app.getHttpServer()).post(`/api/runs/${parentId}/cancel`)
     .auth(auth(), { type: 'bearer' }).send({}).timeout(3000).catch(() => {});
   }
   worker.stop();
   if (previous === undefined) delete process.env.OCEAN_SUBAGENT_POLICIES;
   else process.env.OCEAN_SUBAGENT_POLICIES = previous;
  }
 }, 20000);

 it('prevents child agents from bypassing their tool policy through HTTP tool requests', async () => {
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'restricted parent' }).expect(201);
  const parentId = response.body.run.id;
  const child = await request(app.getHttpServer()).post(`/api/runs/${parentId}/subagents`).auth(auth(), { type: 'bearer' })
   .send({ toolCallId: 'restricted-child', agent: 'reader', prompt: 'read only' }).expect(201);
  await db.outboxEvent.deleteMany({ where: { aggregateId: child.body.id, topic: 'run.requested' } });
  await request(app.getHttpServer()).post(`/api/runs/${child.body.id}/tool-calls`).auth(auth(), { type: 'bearer' })
   .send({ id: 'forbidden-write', name: 'counter.increment', input: { key: 'forbidden' }, idempotencyKey: 'forbidden-write' }).expect(201);
  worker.start(); await waitFor(child.body.id, 'failed'); await waitFor(parentId, 'failed'); worker.stop();
  expect(await db.runApproval.count({ where: { runId: child.body.id } })).toBe(0);
  expect(await db.auditLog.count({ where: { runId: child.body.id, action: 'tool.execute' } })).toBe(0);
  const step = await db.runStep.findFirstOrThrow({ where: { runId: parentId, kind: 'subagent' } });
  expect(step.status).toBe('failed');
 });

 it('streams a provider tool call through cancellation, retry, session approval and completion', async () => {
  const requestsBeforeCancellation = providerContract.requests.length;
  const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Provider fixture' } });
  const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
   .send({ space: { id: spaceId, type: 'work' }, input: 'Provider contract',
    metadata: { modelId: providerModelId, sessionId: session.id, systemPrompt: 'System fixture', appendSystemPrompt: 'Extra fixture' } }).expect(201);
  const runId = response.body.run.id;
  await request(app.getHttpServer()).post(`/api/runs/${runId}/cancel`).auth(auth(), { type: 'bearer' }).send({}).expect(201);
  expect(await db.agentRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'cancelled' });
  expect(await db.runStep.count({ where: { runId } })).toBe(0);
  expect(providerContract.requests).toHaveLength(requestsBeforeCancellation);
  await request(app.getHttpServer()).post(`/api/runs/${runId}/retry`).auth(auth(), { type: 'bearer' }).send({}).expect(201);

  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  try {
   worker.start();
   await waitFor(runId, 'waiting_for_approval');
   expect(providerContract.requests.slice(requestsBeforeCancellation)).toHaveLength(1);
   const approval = await db.runApproval.findFirstOrThrow({ where: { runId, status: 'pending' } });
   expect(approval.argsHash).toBeTruthy();
   expect(approval.policyVersion).toBeTruthy();
   expect(await db.runStep.count({ where: { runId, kind: 'tool_call', status: 'succeeded' } })).toBe(0);
   await request(app.getHttpServer()).post(`/api/runs/${runId}/approvals/${approval.id}/decide`)
    .auth(auth(), { type: 'bearer' }).send({ decision: 'approved', scope: 'session' }).expect(201);
   await waitFor(runId, 'succeeded');
   expect(await db.runApproval.findUniqueOrThrow({ where: { id: approval.id } }))
    .toMatchObject({ status: 'approved', scope: 'session' });
   const steps = await db.runStep.findMany({ where: { runId }, orderBy: { seq: 'asc' } });
   expect(steps.map(({ kind, status }) => [kind, status])).toEqual([
    ['model_call', 'succeeded'], ['approval', 'succeeded'], ['tool_call', 'succeeded'], ['model_call', 'succeeded'],
   ]);
   expect(providerContract.requests.slice(requestsBeforeCancellation)).toHaveLength(2);
   expect(providerContract.requests[requestsBeforeCancellation]).toMatchObject({ model: providerModelId, stream: true });
   expect(providerContract.requests[requestsBeforeCancellation].tools).toEqual(expect.arrayContaining([
    expect.objectContaining({ function: expect.objectContaining({ name: 'echo' }) }),
   ]));
   for (const providerRequest of providerContract.requests.slice(requestsBeforeCancellation)) {
    expect(providerRequest.messages.filter(message => message.role === 'system')).toEqual([
     expect.objectContaining({ role: 'system', content: 'System fixture\n\nExtra fixture' }),
    ]);
    expect(providerRequest.messages.some(message => message.role === 'user')).toBe(true);
   }
   const toolMessage = providerContract.requests[requestsBeforeCancellation + 1].messages.find(({ role }) => role === 'tool');
   expect(toolMessage).toMatchObject({ tool_call_id: 'provider-echo' });
   expect(JSON.parse(toolMessage!.content!)).toEqual({ text: 'provider-round-trip' });
   expect(steps[3].output).toMatchObject({ text: 'OCEAN_PROVIDER_OK', usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 } });
  } finally {
   worker.stop();
   registry.register(echo);
  }
 }, 30000);

 it('applies permission hook replacements and interrupts through the HTTP Worker', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  const hookFile = resolve(policyHome, 'hooks.json');
  const start = providerContract.requests.length;
  try {
   worker.start();
   for (const decision of [
    { behavior: 'allow', updatedInput: { text: 'hook-replacement' } },
    { behavior: 'deny', message: 'hook-interrupted', interrupt: true },
   ]) {
    const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Permission hook' } });
    const verdict = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
    writeFileSync(hookFile, JSON.stringify({
     trustedSpaces: [spaceId],
     hooks: { PermissionRequest: [{ matcher: '^echo$', hooks: [{ type: 'command', command: `printf '%s' '${verdict}'` }] }] },
    }), { mode: 0o600 });
    const before = providerContract.requests.length;
    const response = await request(app.getHttpServer()).post('/api/chat').auth(auth(), { type: 'bearer' })
     .send({ messages: [{ role: 'user', content: 'Permission hook fixture' }], modelId: providerModelId,
      sessionId: session.id, nonInteractive: true, toolNames: ['echo'], stream: true }).expect(200);
    const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: session.id } } });
    expect(await db.runApproval.count({ where: { runId: run.id } })).toBe(0);
    if (decision.behavior === 'allow') {
     expect(run.status).toBe('succeeded');
     expect(response.text).toContain('hook-replacement');
     const requests = providerContract.requests.slice(before);
     expect(requests).toHaveLength(2);
     expect(requests[1].messages.find(message => message.role === 'tool')?.content).toBe('{"text":"hook-replacement"}');
    } else {
     expect(run.status).toBe('cancelled');
     expect(response.text).toContain('"finishReason":"interrupted"');
     expect(providerContract.requests.slice(before)).toHaveLength(1);
     expect(await db.runStep.count({ where: { runId: run.id, kind: 'tool_call' } })).toBe(0);
    }
   }
  } finally {
   worker.stop();
   registry.register(echo);
   writeFileSync(hookFile, JSON.stringify({ trustedSpaces: [spaceId], hooks: {} }), { mode: 0o600 });
   providerContract.requests.splice(start);
  }
 }, 30000);

 const cli = process.env.OCEAN_E2E_CLI_ENTRY;
 (cli ? it : it.skip)('stops fresh CLI and Gateway Runs at the explicit model-turn boundary', async () => {
  const workspace = mkdtempSync(resolve(tmpdir(), 'ocean-turn-limit-'));
  const echo = registry.get('echo')!;
  const executeEcho = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute: executeEcho });
  const env = { ...process.env, HOME: workspace, USERPROFILE: workspace, OCEAN_API_KEY: auth(),
   OCEAN_GATEWAY_URL: await app.getUrl(), DEFAULT_AI_PROVIDER: 'local', LOCAL_MODEL: providerModelId,
   LOCAL_BASE_URL: providerContract.baseURL, LOCAL_API_KEY: 'fixture', OCEAN_AGENT_CORE: '' };
  const query = async (prompt: string, withTool: boolean) => {
   const proc = promisify(execFile)(process.execPath, [cli!, '-p', '--workspace', workspace, '--user', userId,
    '--model', providerModelId, '--tools', withTool ? 'file_read' : '', '--setting-sources', '',
    '--max-turns', '1', '--output-format', 'json', prompt], { env, cwd: workspace, timeout: 12000 });
   proc.child.stdin?.end();
   return proc.then(result => JSON.parse(result.stdout), error => JSON.parse(error.stdout));
  };
  const run = async (input: string, tools: string[]) => (await request(app.getHttpServer()).post('/api/runs')
   .auth(auth(), { type: 'bearer' }).send({ space: { id: spaceId, type: 'work' }, input,
    metadata: { modelId: providerModelId, nonInteractive: true, maxTurns: 1, toolNames: tools } }).expect(201)).body.run.id;
  const calls = (prompt: string) => providerContract.requests.filter(req =>
   req.messages.some(message => message.role === 'user' && message.content === prompt));
  try {
   writeFileSync(resolve(workspace, 'note.txt'), 'CLI turn-budget receipt');
   expect(await query('CLI budget terminal fixture', false))
    .toMatchObject({ status: 'succeeded', text: 'OCEAN_PROVIDER_OK' });
   expect(calls('CLI budget terminal fixture')).toHaveLength(1);
   const cappedCli = await query('OCEAN_BUDGET_ROUNDS: CLI fresh tool', true);
   expect(cappedCli).toMatchObject({ status: 'failed', error: 'Agent execution exceeded maximum steps' });
   const saved = JSON.parse(readFileSync(resolve(workspace, '.ocean', 'sessions', cappedCli.sessionId + '.json'), 'utf8'));
   expect(saved.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant', 'tool']);
   expect(JSON.stringify(saved.messages.at(-1))).toContain('CLI turn-budget receipt');
   expect(calls('OCEAN_BUDGET_ROUNDS: CLI fresh tool')).toHaveLength(1);

   worker.start();
   const terminal = await run('Gateway budget terminal fixture', []);
   await waitFor(terminal, 'succeeded');
   expect(calls('Gateway budget terminal fixture')).toHaveLength(1);
   const capped = await run('OCEAN_BUDGET_ROUNDS: Gateway fresh tool', ['echo']);
   await waitFor(capped, 'failed');
   expect((await db.runEvent.findFirstOrThrow({ where: { runId: capped, type: 'run.failed' } })).payload)
    .toMatchObject({ message: expect.stringContaining('used 1 model turns (limit 1)') });
   expect(calls('OCEAN_BUDGET_ROUNDS: Gateway fresh tool')).toHaveLength(1);
   expect(executeEcho).toHaveBeenCalledTimes(1);
   expect(await db.runStep.findMany({ where: { runId: capped, kind: 'tool_call' }, select: { status: true, output: true } }))
    .toEqual([{ status: 'succeeded', output: { text: 'budget-receipt' } }]);
  } finally {
   worker.stop();
   registry.register(echo);
   rmSync(workspace, { recursive: true, force: true });
  }
 }, 35000);

 (cli ? it : it.skip)('preserves the model-turn budget after a settled receipt and same-Run restart', async () => {
  const workspace = mkdtempSync(resolve(tmpdir(), 'ocean-resume-budget-'));
  const localPrompt = 'OCEAN_BUDGET_ROUNDS: CLI resume after receipt';
  const gatewayPrompt = 'OCEAN_BUDGET_ROUNDS: Gateway after receipt';
  const echo = registry.get('echo')!;
  const executeEcho = jest.fn(echo.execute);
  registry.register({ ...echo, requiresApproval: false, execute: executeEcho });
  writeFileSync(resolve(workspace, 'note.txt'), 'READ_ONLY_BUDGET_RECEIPT');
  const env = { ...process.env, HOME: workspace, USERPROFILE: workspace, OCEAN_API_KEY: auth(),
   OCEAN_GATEWAY_URL: await app.getUrl(), DEFAULT_AI_PROVIDER: 'local', LOCAL_MODEL: providerModelId,
   LOCAL_BASE_URL: providerContract.baseURL, LOCAL_API_KEY: 'fixture', OCEAN_AGENT_CORE: '' };
  const args = [cli!, '-p', '--workspace', workspace, '--user', userId, '--model', providerModelId,
   '--tools', 'file_read', '--setting-sources', '', '--max-turns', '2'];
  const child = spawn(process.execPath, [...args, '--output-format', 'stream-json', localPrompt],
   { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  let output = '', errors = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });
  const calls = (prompt: string) => providerContract.requests.filter(req =>
   req.messages.some(message => message.role === 'user' && message.content === prompt));
  try {
   const deadline = Date.now() + 10000;
   while (!calls(localPrompt).some(req => req.messages.some(message => message.tool_call_id === 'budget-round-1'))) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error('Missing first durable tool receipt: ' + errors);
    await new Promise(resolve => setTimeout(resolve, 25));
   }
   expect(calls(localPrompt)).toHaveLength(2);
   child.kill('SIGKILL');
   expect((await exited)[1]).toBe('SIGKILL');
   const sessionId = output.trim().split('\n').map(line => JSON.parse(line))
    .find(event => event.type === 'session')?.sessionId;
   expect(sessionId).toEqual(expect.any(String));
   const sessionFile = resolve(workspace, '.ocean', 'sessions', sessionId + '.json');
   const runId = JSON.parse(readFileSync(sessionFile, 'utf8')).coreTurn.runId;
   const resumed = promisify(execFile)(process.execPath, [...args, '--output-format', 'json', '--resume', sessionId],
    { cwd: workspace, env, timeout: 12000 });
   resumed.child.stdin?.end();

   const outcome = await resumed.then(result => ({ succeeded: true, stdout: result.stdout }),
    error => ({ succeeded: false, stdout: error.stdout }));
   expect(outcome.succeeded).toBe(false);
   expect(JSON.parse(outcome.stdout)).toMatchObject({
    status: 'failed', sessionId, error: 'Agent execution exceeded maximum steps',
   });
   const saved = JSON.parse(readFileSync(sessionFile, 'utf8'));
   expect(saved.coreTurn.runId).toBe(runId);
   expect(saved.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool']);
   const requests = calls(localPrompt);
   expect(requests).toHaveLength(3);
   expect(requests.map(req => req.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id)))
    .toEqual([[], ['budget-round-1'], ['budget-round-1']]);

   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: gatewayPrompt,
     metadata: { modelId: providerModelId, nonInteractive: true, maxTurns: 2, toolNames: ['echo'] } }).expect(201);
   const gatewayRunId = response.body.run.id;
   worker.start();
   await waitFor(gatewayRunId, 'failed');
   expect((await db.runEvent.findFirstOrThrow({ where: { runId: gatewayRunId, type: 'run.failed' } })).payload)
    .toMatchObject({ message: expect.stringContaining('used 2 model turns (limit 2)') });
   expect(calls(gatewayPrompt)).toHaveLength(2);
   expect(executeEcho).toHaveBeenCalledTimes(2);
   expect(await db.runStep.count({ where: { runId: gatewayRunId, kind: 'model_call', status: 'succeeded' } })).toBe(2);
   expect(await db.runStep.count({ where: { runId: gatewayRunId, kind: 'tool_call', status: 'succeeded' } })).toBe(2);
  } finally {
   worker.stop();
   registry.register(echo);
   if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
   await exited;
   rmSync(workspace, { recursive: true, force: true });
  }
 }, 35000);

 (cli ? it : it.skip)('replays the same model input after CLI SIGKILL and through the Gateway Worker', async () => {
  const home = mkdtempSync(resolve(tmpdir(), 'ocean-cli-resume-'));
  const prompt = 'OCEAN_RESUME_FIRST_REQUEST';
  const first = providerContract.requests.length;
  const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_API_KEY: auth(),
   DEFAULT_AI_PROVIDER: 'local', LOCAL_MODEL: providerModelId, LOCAL_BASE_URL: providerContract.baseURL,
   LOCAL_API_KEY: 'fixture', OCEAN_AGENT_CORE: '' };
  const args = [cli!, '-p', '--model', providerModelId, '--tools', '', '--system-prompt', 'Resume fixture'];
  const child = spawn(process.execPath, [...args, '--output-format', 'stream-json', prompt], {
   cwd: policyHome, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let output = '', errors = '';
  child.stdout?.on('data', chunk => { output += chunk; });
  child.stderr?.on('data', chunk => { errors += chunk; });
  try {
   const deadline = Date.now() + 10000;
   while (providerContract.requests.length === first) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`CLI never called provider: ${errors}`);
    await new Promise(resolve => setTimeout(resolve, 30));
   }
   child.kill('SIGKILL');
   expect((await exited)[1]).toBe('SIGKILL');
   const session = output.trim().split('\n').map(line => JSON.parse(line)).find(event => event.type === 'session');
   expect(session?.sessionId).toBeTruthy();
   const sessionFile = resolve(home, '.ocean', 'sessions', `${session.sessionId}.json`);
   const runId = JSON.parse(readFileSync(sessionFile, 'utf8')).coreTurn.runId;
   const resume = promisify(execFile)(process.execPath, [...args, '--output-format', 'json', '--resume', session.sessionId], {
    cwd: policyHome, env, timeout: 10000,
   });
   resume.child.stdin?.end();
   const resumed = await resume;
   expect(JSON.parse(resumed.stdout.trim())).toMatchObject({ status: 'succeeded', text: 'OCEAN_PROVIDER_OK', sessionId: session.sessionId });
   const saved = JSON.parse(readFileSync(sessionFile, 'utf8'));
   expect(saved.coreTurn.runId).toBe(runId);
   expect(saved.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant']);

   worker.start();
   const response = await request(app.getHttpServer()).post('/api/runs').auth(auth(), { type: 'bearer' })
    .send({ space: { id: spaceId, type: 'work' }, input: prompt,
     metadata: { modelId: providerModelId, nonInteractive: true, toolNames: [], systemPrompt: 'Resume fixture' } }).expect(201);
   await waitFor(response.body.run?.id ?? response.body.id, 'succeeded');
   const calls = providerContract.requests.slice(first);
   expect(calls).toHaveLength(3);
   const checkpoint = (call: typeof calls[number]) => ({
    model: call.model, stream: call.stream, messages: call.messages.map(({ role, content }) => ({ role, content })),
    tools: call.tools ?? [],
   });
   expect(checkpoint(calls[1])).toEqual(checkpoint(calls[0]));
   expect(checkpoint(calls[2])).toEqual(checkpoint(calls[1]));
  } finally {
   worker.stop();
   if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
   await exited;
   rmSync(home, { recursive: true, force: true });
  }
 }, 35000);

 (cli ? it : it.skip)('applies print tool selection across CLI, HTTP, Worker and provider', async () => {
  const execute = promisify(execFile);
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: false });
  const firstRequest = providerContract.requests.length;
  try {
   worker.start();
   for (const [selection, expectedTools] of [['echo', ['echo']], ['', []], ['default', undefined]] as const) {
    const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Tool selection' } });
    const before = providerContract.requests.length;
    const { stdout } = await execute(process.execPath, [
     cli!, '-p', '--gateway', '--tools', selection, '--resume', session.id, '--model', providerModelId,
     '--output-format', 'json', 'Tool selection fixture',
    ], {
     cwd: policyHome,
     env: { ...process.env, OCEAN_GATEWAY_URL: await app.getUrl(), OCEAN_API_KEY: auth() },
     timeout: 10000,
    });
    expect(stdout).toContain('OCEAN_PROVIDER_OK');
    const run = await db.agentRun.findFirstOrThrow({
     where: { userId, metadata: { path: ['sessionId'], equals: session.id } },
    });
    const requests = providerContract.requests.slice(before);
    expect(requests).toHaveLength(selection === '' ? 1 : 2);
    for (const providerRequest of requests) {
     const names = (providerRequest.tools ?? []).map(tool => tool.function.name);
     if (expectedTools) expect(names).toEqual(expectedTools);
     else expect(names.length).toBeGreaterThan(1);
     expect(names).not.toContain('ask_user');
    }
    if (expectedTools) expect(run.metadata).toMatchObject({ toolNames: expectedTools });
    else expect(run.metadata).not.toHaveProperty('toolNames');
   }
  } finally {
   worker.stop();
   registry.register(echo);
   providerContract.requests.splice(firstRequest);
  }
 }, 35000);

 (cli ? it : it.skip)('routes Gateway print approvals to the stdio host', async () => {
  const echo = registry.get('echo')!;
  registry.register({ ...echo, requiresApproval: true });
  const start = providerContract.requests.length;
  try {
   worker.start();
   for (const [behavior, replacement, interrupt] of [
    ['allow', undefined], ['allow', { text: 'sdk-replacement' }], ['allow', { text: 42 }], ['deny', undefined], ['deny', undefined, true],
   ] as const) {
    const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'SDK approval' } });
    const child = spawn(process.execPath, [
     cli!, '-p', '--gateway', '--tools', 'echo', '--resume', session.id, '--model', providerModelId,
     '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio',
    ], {
     cwd: policyHome,
     env: { ...process.env, OCEAN_GATEWAY_URL: await app.getUrl(), OCEAN_API_KEY: auth() },
     stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    const timer = setTimeout(() => child.kill(), 10000);
    const lines = createInterface({ input: child.stdout });
    let requestCount = 0;
    const results: unknown[] = [];
    let status: string | undefined;
    let errors = '';
    child.stderr.on('data', chunk => { errors += String(chunk); });
    child.stdin.write(JSON.stringify({ type: 'user', text: 'Approval fixture' }) + '\n');
    try {
     for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'control_request') {
       requestCount++;
       expect(event.request).toMatchObject({ subtype: 'can_use_tool', tool_name: 'echo', tool_use_id: 'provider-echo' });
       child.stdin.write(JSON.stringify({
        type: 'control_response',
        response: { subtype: 'success', request_id: event.request_id, response: { behavior, toolUseID: 'provider-echo', updatedInput: replacement, interrupt } },
       }) + '\n');
      }
      if (event.type === 'tool_result') results.push(event.result);
      if (event.type === 'result') {
       status = event.status;
       child.stdin.end();
      }
     }
     const [exitCode] = await exited;
     expect({ exitCode, errors, requestCount, status }).toMatchObject({
      exitCode: 0, requestCount: 1, status: interrupt ? 'interrupted' : 'succeeded',
     });
     const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: session.id } } });
     expect(await db.runApproval.findFirst({ where: { runId: run.id } })).toMatchObject({
      status: behavior === 'allow' ? 'approved' : 'rejected', scope: 'once',
     });
     expect(await db.runStep.count({ where: { runId: run.id, kind: 'tool_call' } })).toBe(interrupt ? 0 : 1);
     if (behavior === 'allow') {
      const approval = await db.runApproval.findFirstOrThrow({ where: { runId: run.id } });
      expect(approval.args).toEqual({ text: 'provider-round-trip' });
      expect(results).toEqual([typeof replacement?.text === 'number'
       ? { error: 'Invalid replacement tool input.' } : { text: replacement?.text ?? 'provider-round-trip' }]);
      expect(await db.auditLog.count({ where: { runId: run.id, action: 'tool.execute' } }))
       .toBe(typeof replacement?.text === 'number' ? 0 : 1);
     } else {
      expect(results).toEqual(interrupt ? [] : [{ error: 'SDK host denied tool echo.' }]);
      expect(await db.auditLog.count({ where: { runId: run.id, action: 'tool.execute' } })).toBe(0);
     }
    } finally {
     clearTimeout(timer);
     lines.close();
     if (child.exitCode === null) child.kill();
     await exited;
    }
   }
  } finally {
   registry.register(echo);
   providerContract.requests.splice(start);
   worker.stop();
  }
 }, 30000);

 (cli ? it : it.skip).each(['allow', 'deny'] as const)('handles an explicit %s decision and resumes the same session in local CLI and Gateway', async behavior => {
  const interrupt = behavior === 'allow';
  const initialPrompt = interrupt ? 'OCEAN_PARITY_START' : 'OCEAN_PARITY_DENY';
  const echo = registry.get('echo')!;
  const initialRequests = providerContract.requests.length;
  const initialInterrupts = providerContract.interruptedRequests.length;
  const root = mkdtempSync(resolve(policyHome, 'host-parity-'));
  const providerModel = providerModelId;
  const endpoint = await app.getUrl();
  try {
   worker.start();
   for (const host of ['local', 'gateway'] as const) {
    const workspace = resolve(root, host);
    mkdirSync(workspace);
    const file = resolve(workspace, 'parity.txt');
    const before = providerContract.requests.length;
    const interruptedBefore = providerContract.interruptedRequests.length;
    let gatewayWrites = 0;
    registry.register({ ...echo, requiresApproval: true, effect: 'non-idempotent-write', async execute(input) {
     gatewayWrites++;
     writeFileSync(file, String(input.text));
     return echo.execute(input);
    } });
    const hostedSession = host === 'gateway'
     ? await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Host parity' } })
     : undefined;
    const toolName = host === 'local' ? 'file_write' : 'echo';
    const env = {
     ...process.env, HOME: workspace, USERPROFILE: workspace,
     OCEAN_GATEWAY_URL: endpoint, OCEAN_API_KEY: auth(),
     OCEAN_AGENT_CORE: '', DEFAULT_AI_PROVIDER: 'local',
     LOCAL_API_KEY: 'fixture', LOCAL_BASE_URL: providerContract.baseURL, LOCAL_MODEL: providerModel,
    };
    const invoke = async (prompt: string, resume: string | undefined, requestApproval: boolean) => {
     const child = spawn(process.execPath, [
      cli!, '-p', '--workspace', workspace, '--user', userId, '--model', providerModel,
      ...(host === 'gateway' ? ['--gateway'] : ['--permission-mode', 'default', '--setting-sources', '']),
      '--tools', toolName, ...(resume ? ['--resume', resume] : []),
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio',
     ], { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] });
     const exited = once(child, 'exit');
     const lines = createInterface({ input: child.stdout });
     let stderr = '';
     const events: any[] = [];
     let exitCode: number | null | undefined;
     child.stderr.on('data', chunk => { stderr += String(chunk); });
     child.stdin.on('error', () => { /* Child exit is checked below. */ });
     lines.on('line', line => { try { events.push(JSON.parse(line)); } catch { /* Protocol assertions below. */ } });
     const send = (event: object) => child.stdin.write(JSON.stringify(event) + String.fromCharCode(10));
     const waitUntil = async (check: () => boolean) => {
      const deadline = Date.now() + 10000;
      while (!check()) {
       if (Date.now() >= deadline || child.exitCode !== null) {
        throw new Error(host + ' parity timeout: ' + stderr + ' ' + JSON.stringify(events));
       }
       await new Promise(resolve => setTimeout(resolve, 25));
      }
     };
     try {
      send({ type: 'user', id: prompt, text: prompt });
      if (requestApproval) {
       await waitUntil(() => events.some(event => event.type === 'control_request'));
       const approval = events.find(event => event.type === 'control_request');
       expect(approval.request).toMatchObject({ subtype: 'can_use_tool', tool_name: toolName, tool_use_id: 'parity-write' });
       expect(existsSync(file)).toBe(false);
       send({ type: 'control_response', response: {
        subtype: 'success', request_id: approval.request_id, response: { behavior, toolUseID: 'parity-write' },
       } });
      }
      if (requestApproval && interrupt) {
       // Interrupt only after the result has made it back to the provider.
       await waitUntil(() => providerContract.requests.slice(before).some(req =>
        req.messages.some(message => message.role === 'tool' && message.tool_call_id === 'parity-write')));
       expect(readFileSync(file, 'utf8')).toBe('approved');
       send({ type: 'control_request', request_id: 'interrupt', request: { subtype: 'interrupt' } });
      }
      await waitUntil(() => events.some(event => event.type === 'result'));
      child.stdin.end();
      // Exit must be bounded even if a renderer or protocol regression keeps handles open.
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      try { [exitCode] = await exited as [number | null, string | null]; } finally { clearTimeout(timer); }
      if (exitCode !== 0) throw new Error(host + ' parity exit ' + exitCode + ': ' + stderr + ' ' + JSON.stringify(events));
      expect(events.filter(event => event.type === 'control_request')).toHaveLength(requestApproval ? 1 : 0);
      if (requestApproval && interrupt) {
       expect(events.find(event => event.type === 'control_response' && event.response?.request_id === 'interrupt')?.response)
        .toMatchObject({ subtype: 'success' });
      } else {
       expect(events.filter(event => event.type === 'text_delta').map(event => event.delta).join('')).toContain('OCEAN_PROVIDER_OK');
      }
      return events.find(event => event.type === 'result');
     } finally {
      lines.close();
      if (exitCode === undefined && child.exitCode === null) child.kill('SIGKILL');
      await exited;
     }
    };
    const first = await invoke(initialPrompt, hostedSession?.id, true);
    expect(first).toMatchObject({ status: interrupt ? 'interrupted' : 'succeeded', sessionId: expect.any(String) });
    if (interrupt) {
     const interruptDeadline = Date.now() + 5000;
     while (providerContract.interruptedRequests.length === interruptedBefore && Date.now() < interruptDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
     }
    } else {
     expect(existsSync(file)).toBe(false);
     const result = providerContract.requests.slice(before).flatMap(req => req.messages)
      .find(message => message.role === 'tool' && message.tool_call_id === 'parity-write');
     expect(result?.content).toMatch(/denied/i);
    }
    expect(providerContract.interruptedRequests.slice(interruptedBefore)).toHaveLength(interrupt ? 1 : 0);
    if (hostedSession) {
     const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: hostedSession.id } } });
     expect(run.status).toBe(interrupt ? 'cancelled' : 'succeeded');
     expect(await db.runApproval.findFirst({ where: { runId: run.id } })).toMatchObject({
      status: interrupt ? 'approved' : 'rejected',
     });
    }
    // Detect a real replay even if writing the same bytes would be invisible.
    if (interrupt) writeFileSync(file, 'changed after interruption');
    const second = await invoke('OCEAN_PARITY_RESUME', first.sessionId, false);
    expect(second).toMatchObject({ status: 'succeeded', sessionId: first.sessionId });
    if (interrupt) expect(readFileSync(file, 'utf8')).toBe('changed after interruption');
    else expect(existsSync(file)).toBe(false);
    expect(gatewayWrites).toBe(host === 'gateway' && interrupt ? 1 : 0);
    if (hostedSession) {
     const runs = await db.agentRun.findMany({
      where: { userId, metadata: { path: ['sessionId'], equals: hostedSession.id } },
     });
     expect(runs).toHaveLength(2);
     expect(await db.auditLog.count({ where: { runId: { in: runs.map(run => run.id) }, action: 'tool.execute' } }))
      .toBe(interrupt ? 1 : 0);
    }
    const requests = providerContract.requests.slice(before);
    expect(requests).toHaveLength(3);
    expect(requests.at(-1)?.messages).toContainEqual(expect.objectContaining({ role: 'user', content: expect.stringContaining(initialPrompt) }));
   }
  } finally {
   worker.stop();
   registry.register(echo);
   providerContract.requests.splice(initialRequests);
   providerContract.interruptedRequests.splice(initialInterrupts);
   rmSync(root, { recursive: true, force: true });
  }
 }, 45000);

 (cli ? it : it.skip)('interrupts an active provider stream from CLI stdin and continues the session', async () => {
  const session = await db.session.create({ data: { userId, spaceId, channel: 'cli', title: 'Control protocol' } });
  const firstRequest = providerContract.requests.length;
  const endpoint = await app.getUrl();
  const child = spawn(process.execPath, [
   cli!, '-p', '--gateway', '--tools', '', '--resume', session.id,
   '--input-format', 'stream-json', '--output-format', 'stream-json',
  ], {
   cwd: policyHome,
   env: { ...process.env, OCEAN_GATEWAY_URL: endpoint, OCEAN_API_KEY: auth() },
   stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  const events: any[] = [];
  lines.on('line', line => { try { events.push(JSON.parse(line)); } catch { /* checked through expected events */ } });
  let errors = '';
  child.stderr.on('data', chunk => { errors += String(chunk); });
  const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n');
  const control = (id: string, request: object) => send({ type: 'control_request', request_id: id, request });
  const waitUntil = async (condition: () => boolean) => {
   const deadline = Date.now() + 8000;
   while (!condition()) {
    if (Date.now() >= deadline || child.exitCode !== null) throw new Error(`CLI control timed out: ${errors} ${JSON.stringify(events)}`);
    await new Promise(resolve => setTimeout(resolve, 30));
   }
  };

  try {
   worker.start();
   control('init', { subtype: 'initialize', systemPrompt: 'Control fixture' });
   control('model', { subtype: 'set_model', model: providerModelId });
   send({ type: 'user', id: 'first', text: 'Hold provider until interrupted' });
   await waitUntil(() => providerContract.requests.length > firstRequest);
   const run = await db.agentRun.findFirstOrThrow({ where: { userId, metadata: { path: ['sessionId'], equals: session.id } } });
   control('interrupt', { subtype: 'interrupt' });
   await waitUntil(() => events.some(event => event.type === 'result' && event.requestId === 'first' && event.status === 'interrupted'));
   await waitFor(run.id, 'cancelled');
   await waitUntil(() => providerContract.interruptedRequests.length > 0);
   send({ type: 'user', id: 'next', text: 'Finish without tools' });
   child.stdin.end();
   await waitUntil(() => events.some(event => event.type === 'result' && event.requestId === 'next' && event.status === 'succeeded'));
   expect(await exited).toEqual([0, null]);
   expect(events.filter(event => event.type === 'control_response').map(event => event.response)).toEqual([
    expect.objectContaining({ request_id: 'init', subtype: 'success' }),
    expect.objectContaining({ request_id: 'model', subtype: 'success' }),
    expect.objectContaining({ request_id: 'interrupt', subtype: 'success' }),
   ]);
   expect(providerContract.requests.slice(firstRequest)).toHaveLength(2);
   expect(providerContract.requests.at(-1)?.messages).toContainEqual(expect.objectContaining({ role: 'system', content: 'Control fixture' }));
  } finally {
   child.kill();
   lines.close();
   await exited;
   worker.stop();
   providerContract.requests.splice(firstRequest);
   providerContract.interruptedRequests.length = 0;
  }
 }, 30000);

});
