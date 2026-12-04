import { RunController } from '../src/run/run.controller';
import { RunService } from '../src/run/run.service';
import { OutboxService } from '../src/run/outbox.service';
import { ArtifactStore } from '../src/artifact/artifact.store';
import { MetricsService } from '../src/obs/metrics.service';
import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { ApiKeyService } from '../src/auth/api-key.service';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { OAuthController } from '../src/auth/oauth.controller';
import { OAuthService } from '../src/auth/oauth.service';
import { SsoAuthGuard } from '../src/auth/sso.guard';
import { UserService } from '../src/auth/user.service';
import { ConversationShareController } from '../src/session/conversation-share.controller';
import { ConversationShareService } from '../src/session/conversation-share.service';
import { SessionController } from '../src/session/session.controller';
import { SessionService } from '../src/session/session.service';
import { SpaceController } from '../src/space/space.controller';
import { SpaceService } from '../src/space/space.service';

const integration = process.env.OCEAN_GATEWAY_E2E_PG_TEST === '1' ? describe : describe.skip;

integration('organization HTTP scope on PostgreSQL', () => {
  let app: INestApplication;
  let db: PrismaClient;
  const authorization = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Local isolated database required');
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href }) });
    const module = await Test.createTestingModule({
      controllers: [RunController, AuthController, OAuthController, SpaceController, SessionController, ConversationShareController],
      providers: [
        { provide: 'PRISMA_CLIENT', useValue: db },
        { provide: JwtService, useValue: new JwtService({ secret: 'isolated-org-test', signOptions: { expiresIn: '5m' } }) },
        { provide: APP_GUARD, useClass: SsoAuthGuard },
        RunService, OutboxService, ArtifactStore, MetricsService,
        AuthService, ApiKeyService, OAuthService, UserService, SpaceService, SessionService, ConversationShareService,
      ],
    }).compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
  });

  it('isolates spaces and private conversations across organizations and binds a CLI key', async () => {
    const http = request(app.getHttpServer());
    const registered = await http.post('/api/auth/register')
      .send({ email: 'organization-test@example.test', password: 'sample-test-password' }).expect(201);
    const legacyToken = registered.body.access_token;
    const userId = registered.body.user.id;
    const second = await http.post('/api/auth/login')
      .send({ email: 'organization-test@example.test', password: 'sample-test-password' }).expect(201);
    const secondToken = second.body.access_token;
    const result = await http.get('/api/auth/organizations').set(authorization(legacyToken)).expect(200);
    const personalId = result.body.memberships[0].organization.id;
    const enterprise = await http.post('/api/auth/organizations').set(authorization(legacyToken))
      .send({ name: 'Enterprise' }).expect(201);
    const enterpriseId = enterprise.body.id;
    const personal = await http.post(`/api/auth/organizations/${personalId}/switch`)
      .set(authorization(legacyToken)).expect(201);
    await http.get('/api/auth/organizations').set(authorization(legacyToken)).expect(401);
    const personalToken = personal.body.access_token;
    const scopedSpaces = await http.get('/api/spaces').set(authorization(personalToken)).expect(200);
    expect(scopedSpaces.body.data.map(({ type }: { type: string }) => type).sort()).toEqual(['code', 'life', 'work']);

    const created = await http.post('/api/sessions').set(authorization(personalToken))
      .send({ title: 'Private conversation', spaceId: 'work' }).expect(201);
    const sessionId = created.body.data.id;
    await http.get(`/api/sessions/${sessionId}`).set(authorization(secondToken)).expect(404);
    const org = await http.post(`/api/auth/organizations/${enterpriseId}/switch`)
      .set(authorization(secondToken)).expect(201);
    const enterpriseToken = org.body.access_token;
    await http.get(`/api/sessions/${sessionId}`).set(authorization(enterpriseToken)).expect(404);
    await http.get(`/api/sessions/${sessionId}/shares`).set(authorization(enterpriseToken)).expect(404);
    await http.delete('/api/sessions/all').set(authorization(enterpriseToken)).expect(200);
    await http.get(`/api/sessions/${sessionId}`).set(authorization(personalToken)).expect(200);

    const runInput = { input: 'test', space: { id: 'work', type: 'work' }, idempotencyKey: 'same-request' };
    const personalRun = await http.post('/api/runs').set(authorization(personalToken)).send(runInput).expect(201);
    const enterpriseRun = await http.post('/api/runs').set(authorization(enterpriseToken)).send(runInput).expect(201);
    const personalRunId = personalRun.body.run.id;
    expect(enterpriseRun.body.run.id).not.toBe(personalRunId);
    await http.get(`/api/runs/${personalRunId}`).set(authorization(enterpriseToken)).expect(404);
    await http.post(`/api/runs/${personalRunId}/cancel`).set(authorization(enterpriseToken)).expect(404);
    await http.post(`/api/runs/${personalRunId}/cancel`).set(authorization(personalToken)).expect(201);
    const listing = await http.get('/api/runs').set(authorization(enterpriseToken)).expect(200);
    expect(listing.body.map(({ id }: { id: string }) => id)).toEqual([enterpriseRun.body.run.id]);

    const { body: { code } } = await http.post('/api/auth/oauth/code').set(authorization(enterpriseToken)).expect(201);
    const exchanged = await http.post('/api/auth/oauth/token').send({ code }).expect(201);
    expect(exchanged.body.organizationId).toBe(enterpriseId);
    await http.post('/api/auth/oauth/token').send({ code }).expect(401);
    await http.get(`/api/sessions/${sessionId}`).set(authorization(exchanged.body.key)).expect(404);
    await db.organizationMembership.delete({ where: { organizationId_userId: { organizationId: enterpriseId, userId } } });
    await http.get('/api/spaces').set(authorization(exchanged.body.key)).expect(401);
  });
  it('authenticates the same external subject independently for two enterprise issuers', async () => {
    const http = request(app.getHttpServer());
    const oldMap = process.env.SSO_ORGANIZATION_MAP;
    const oldTrust = process.env.SSO_TRUSTED_PROXY;
    const issuers = ['https://sso-a.example.test', 'https://sso-b.example.test'];
    const organizations = await Promise.all(issuers.map(async (issuer, index) => {
      const user = await db.user.create({ data: { workId: `sso-local-${index}` } });
      const org = await db.organization.create({
        data: {
          name: issuer, kind: 'ENTERPRISE',
          memberships: { create: { userId: user.id, ssoIssuer: issuer, ssoSubject: 'shared-subject' } },
        },
      });
      return org.id;
    }));
    process.env.SSO_ORGANIZATION_MAP = JSON.stringify(Object.fromEntries(issuers.map((issuer, index) => [issuer, organizations[index]])));
    process.env.SSO_TRUSTED_PROXY = '127.0.0.1/32';
    try {
      for (const [index, issuer] of issuers.entries()) {
        const response = await http.get('/api/auth/organizations').set({
          'x-sso-token': 'verified-by-fixture',
          'x-sso-issuer': issuer,
          'x-user-id': 'shared-subject',
        }).expect(200);
        expect(response.body.organizationId).toBe(organizations[index]);
        expect(response.body.memberships).toHaveLength(1);
      }
      await http.get('/api/auth/organizations').set({
        'x-sso-token': 'verified-by-fixture',
        'x-sso-issuer': 'https://unknown.example.test',
        'x-user-id': 'shared-subject',
      }).expect(401);
    } finally {
      if (oldMap === undefined) delete process.env.SSO_ORGANIZATION_MAP;
      else process.env.SSO_ORGANIZATION_MAP = oldMap;
      if (oldTrust === undefined) delete process.env.SSO_TRUSTED_PROXY;
      else process.env.SSO_TRUSTED_PROXY = oldTrust;
    }
  });
});
