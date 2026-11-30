import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { SsoAuthGuard } from '../src/auth/sso.guard';
import { UserService } from '../src/auth/user.service';
import { ApiKeyService } from '../src/auth/api-key.service';
import { ChatController } from '../src/chat/chat.controller';
import { ChatService } from '../src/chat/chat.service';
import { SkillOrchestrator } from '../src/skill/skill.orchestrator';
import { SkillLoader } from '../src/skill/skill.loader';
import { RpcGateway } from '../src/chat/rpc.gateway';
import { SessionService } from '../src/session/session.service';
import { SpaceService } from '../src/space/space.service';
import { MCPServerController } from '../src/mcp-server/mcp-server.controller';
import { MCPServerService } from '../src/mcp-server/mcp-server.service';
import { MCPResourcesController } from '../src/mcp-server/mcp-resources.controller';
import { MCPClientManager } from '../src/mcp/mcp-client.manager';
import { MCPConfigWatcher } from '../src/mcp/mcp-config.watcher';
import { SkillController } from '../src/skill-registry/skill.controller';
import { SkillService } from '../src/skill-registry/skill.service';
import { SkillImportService } from '../src/skill-registry/skill-import.service';

describe('Production ingress application authorization boundary', () => {
  let app: INestApplication;
  const originalEnv = process.env.NODE_ENV;
  const jwt = new JwtService({ secret: 'test-only-ingress-secret' });
  const model = { generateTitle: jest.fn(), autocomplete: jest.fn() };
  const registry = { getServers: jest.fn().mockResolvedValue([]), syncFromConfig: jest.fn(), checkHealth: jest.fn(), createServer: jest.fn() };
  const manager = { listResources: jest.fn().mockResolvedValue([]), readResource: jest.fn(), reconnectServer: jest.fn() };
  const watcher = { reloadConfigManually: jest.fn() };
  const users = { getUserFullProfile: jest.fn().mockResolvedValue({ name: 'Tester' }), syncUserFromSso: jest.fn() };
  const skills = { getInstallationStatus: jest.fn().mockResolvedValue({ installed: false }) };
  const token = () => jwt.sign({ sub: 'user-test', workId: 'tester' }, { expiresIn: '1m' });
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ChatController, MCPServerController, MCPResourcesController, SkillController],
      providers: [
        { provide: JwtService, useValue: jwt },
        { provide: UserService, useValue: users },
        { provide: ApiKeyService, useValue: { findUserByApiKey: async () => null } },
        { provide: SkillOrchestrator, useValue: model },
        { provide: SkillLoader, useValue: {} },
        { provide: RpcGateway, useValue: {} },
        { provide: SessionService, useValue: {} },
        { provide: ChatService, useValue: {} },
        { provide: SpaceService, useValue: {} },
        { provide: MCPServerService, useValue: registry },
        { provide: MCPClientManager, useValue: manager },
        { provide: MCPConfigWatcher, useValue: watcher },
        { provide: SkillService, useValue: skills },
        { provide: SkillImportService, useValue: {} },
        { provide: APP_GUARD, useClass: SsoAuthGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => { process.env.NODE_ENV = 'production'; jest.clearAllMocks(); });
  afterEach(() => {
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  });

  it('rejects anonymous billable calls before reaching the model or multipart handler', async () => {
    const http = request(app.getHttpServer());
    await http.post('/api/chat/generate-title').send({ message: 'hello' }).expect(401);
    await http.post('/api/chat/autocomplete').send({ prefix: 'hello' }).expect(401);
    await http.post('/api/chat/audio/transcribe').attach('file', Buffer.from('test'), 'test.wav').expect(401);
    expect(model.generateTitle).not.toHaveBeenCalled();
    expect(model.autocomplete).not.toHaveBeenCalled();
  });

  it('allows a valid JWT to reach normal model input validation', async () => {
    const http = request(app.getHttpServer());
    await http.post('/api/chat/generate-title').auth(token(), { type: 'bearer' }).send({ message: '' }).expect(400);
    await http.post('/api/chat/autocomplete').auth(token(), { type: 'bearer' }).send({ prefix: 42 }).expect(400);
    await http.post('/api/chat/audio/transcribe').auth(token(), { type: 'bearer' }).expect(400);
    expect(model.generateTitle).not.toHaveBeenCalled();
    expect(model.autocomplete).not.toHaveBeenCalled();
  });

  it('requires identity for user-specific skill installation status', async () => {
    const http = request(app.getHttpServer());
    await http.get('/api/skills/test/install/status').expect(401);
    await http.get('/api/skills/test/install/status').auth(token(), { type: 'bearer' }).expect(200);
    expect(skills.getInstallationStatus).toHaveBeenCalledTimes(1);
    expect(skills.getInstallationStatus).toHaveBeenCalledWith('test', 'user-test');
  });

  it('rejects anonymous shared MCP routes and authenticated production access', async () => {
    const http = request(app.getHttpServer());
    const routes = [
      ['get', '/api/mcp-servers'],
      ['get', '/api/mcp-servers/test/health'],
      ['post', '/api/mcp-servers/sync'],
      ['post', '/api/mcp-servers'],
      ['get', '/api/mcp/resources'],
      ['get', '/api/mcp/resources/read?uri=test'],
      ['post', '/api/mcp/servers/test/reconnect'],
      ['post', '/api/mcp/config/reload'],
    ] as const;
    for (const [method, path] of routes) {
      await http[method](path).expect(401);
      await http[method](path).auth(token(), { type: 'bearer' }).expect(403);
    }
    for (const fn of [...Object.values(registry), ...Object.values(manager), ...Object.values(watcher)]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('does not mistake a supplied IM signature for production authentication', async () => {
    await request(app.getHttpServer()).post('/api/chat/webhook-im')
      .set('x-up-signature', 'unverified').send({}).expect(403);
    expect(users.syncUserFromSso).not.toHaveBeenCalled();
  });

  it('retains authenticated development MCP access', async () => {
    process.env.NODE_ENV = 'development';
    const http = request(app.getHttpServer());
    await http.get('/api/mcp-servers').expect(401);
    await http.get('/api/mcp-servers').auth(token(), { type: 'bearer' }).expect(200);
    expect(registry.getServers).toHaveBeenCalledTimes(1);
  });
});
