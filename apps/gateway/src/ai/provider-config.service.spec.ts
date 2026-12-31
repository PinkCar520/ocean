jest.mock('ai', () => ({
  wrapLanguageModel: jest.fn((options: any) => options),
}));
jest.mock('@ai-sdk/openai', () => ({
  createOpenAI: jest.fn(() => ({ chat: jest.fn(() => 'chat-model') })),
}));
jest.mock('@ai-sdk/deepseek', () => ({
  createDeepSeek: jest.fn(() => jest.fn(() => 'deepseek-model')),
}));

import { randomBytes } from 'node:crypto';
import { ProviderConfigService } from './provider-config.service';
import {
  clearProviderConfigOverrides,
  providerConfigOverride,
} from './provider-config.cache';
import { effectiveChatModelConfigs } from './model.factory';

function fakePrisma() {
  const rows = new Map<string, any>();
  return {
    rows,
    providerConfig: {
      findMany: jest.fn(async (args?: any) =>
        [...rows.values()].filter(
          (row) => !args?.where?.enabled || row.enabled,
        ),
      ),
      findUnique: jest.fn(
        async ({ where }: any) => rows.get(where.providerId) ?? null,
      ),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const existing = rows.get(where.providerId);
        const row = {
          id: existing?.id ?? 'row-1',
          providerId: where.providerId,
          ...(existing ?? create),
          ...(existing ? update : {}),
          updatedAt: new Date(),
        };
        rows.set(where.providerId, row);
        return row;
      }),
      deleteMany: jest.fn(async ({ where }: any) => ({
        count: rows.delete(where.providerId) ? 1 : 0,
      })),
    },
  };
}

function service(prisma: any, env: Record<string, string> = {}) {
  return new ProviderConfigService(prisma, {
    get: (key: string) => env[key],
  } as any);
}

const KEY = randomBytes(32).toString('base64');

describe('ProviderConfigService', () => {
  afterEach(() => {
    clearProviderConfigOverrides();
    jest.restoreAllMocks();
  });

  it('stores the API key encrypted, returns only a hint, and feeds the factory cache', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma, { OCEAN_PROVIDER_CONFIG_KEY: KEY });
    const view = await svc.upsert('deepseek', {
      apiKey: 'sk-secret-value-1234',
      baseUrl: 'https://proxy.example.com/v1/',
      model: 'deepseek-v4-flash, deepseek-v4-pro',
    });
    expect(view.source).toBe('settings');
    expect(view.apiKeyHint).toBe('1234');
    expect(JSON.stringify(view)).not.toContain('sk-secret');
    const stored = prisma.rows.get('deepseek');
    expect(stored.apiKeyCiphertext).not.toContain('sk-secret');
    expect(providerConfigOverride('deepseek')).toEqual({
      apiKey: 'sk-secret-value-1234',
      baseURL: 'https://proxy.example.com/v1',
      model: 'deepseek-v4-flash,deepseek-v4-pro',
    });
    const effective = effectiveChatModelConfigs({
      get: (key: string) =>
        ({ DEEPSEEK_API_KEY: 'env-key', DEEPSEEK_MODEL: 'env-model' })[key],
    } as any);
    expect(effective.deepseek.apiKey).toBe('sk-secret-value-1234');
    expect(effective.deepseek.model).toBe(
      'deepseek-v4-flash,deepseek-v4-pro',
    );
  });

  it('keeps the stored key on blank edit, clears on null, and refuses plaintext storage', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma, { OCEAN_PROVIDER_CONFIG_KEY: KEY });
    await svc.upsert('openai', { apiKey: 'sk-first-aaaa' });
    await svc.upsert('openai', { model: 'gpt-x' });
    expect(providerConfigOverride('openai')?.apiKey).toBe('sk-first-aaaa');
    const cleared = await svc.upsert('openai', { apiKey: null });
    expect(cleared.apiKeyHint).toBeNull();
    expect(providerConfigOverride('openai')?.apiKey).toBeUndefined();

    const noKey = service(fakePrisma(), {});
    await expect(
      noKey.upsert('openai', { apiKey: 'sk-plain' }),
    ).rejects.toThrow(/OCEAN_PROVIDER_CONFIG_KEY/);
  });

  it('disabled rows do not override the environment; delete restores it', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma, {
      OCEAN_PROVIDER_CONFIG_KEY: KEY,
      OPENAI_API_KEY: 'env-key',
      OPENAI_MODEL: 'env-model',
    });
    await svc.upsert('openai', {
      apiKey: 'sk-settings-bbbb',
      model: 'settings-model',
      enabled: false,
    });
    expect(providerConfigOverride('openai')).toBeUndefined();
    const listed = await svc.list();
    expect(listed.find((row) => row.providerId === 'openai')?.source).toBe(
      'environment',
    );
    await svc.remove('openai');
    await expect(svc.remove('openai')).rejects.toThrow(/No settings/);
  });

  it('rejects credential-bearing base URLs and unknown providers', async () => {
    const svc = service(fakePrisma(), { OCEAN_PROVIDER_CONFIG_KEY: KEY });
    await expect(
      svc.upsert('openai', { baseUrl: 'https://user:pass@example.com/v1' }),
    ).rejects.toThrow(/credentials/);
    await expect(svc.upsert('nope', {})).rejects.toThrow(/Unknown provider/);
  });

  it('connectivity test reports auth failure and model presence without echoing the key', async () => {
    const svc = service(fakePrisma(), { OCEAN_PROVIDER_CONFIG_KEY: KEY });
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        body: { cancel: async () => undefined },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'gpt-x' }, { id: 'gpt-y' }] }),
      });
    global.fetch = fetchMock as any;

    const unsaved = await svc.testConnectivity('openai', {
      apiKey: 'sk-wrong',
      baseUrl: 'https://api.example.com/v1',
    });
    expect(unsaved.ok).toBe(false);
    expect(unsaved.error).toMatch(/Save this Base URL first/);
    expect(fetchMock).not.toHaveBeenCalled();
    await svc.upsert('openai', {
      baseUrl: 'https://api.example.com/v1',
    });

    const denied = await svc.testConnectivity('openai', {
      apiKey: 'sk-wrong',
      baseUrl: 'https://api.example.com/v1',
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toMatch(/Authentication failed/);
    expect(JSON.stringify(denied)).not.toContain('sk-wrong');
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe(
      'Bearer sk-wrong',
    );

    const ok = await svc.testConnectivity('openai', {
      apiKey: 'sk-right',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-x',
    });
    expect(ok).toMatchObject({ ok: true, modelCount: 2, modelPresent: true });
  });
});

describe('ProviderConfigService verification fixes', () => {
  afterEach(() => {
    clearProviderConfigOverrides();
    jest.restoreAllMocks();
  });

  it('partial update keeps absent fields; view separates settings from effective values', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma, {
      OCEAN_PROVIDER_CONFIG_KEY: KEY,
      OPENAI_BASE_URL: 'https://env.example.com/v1',
      OPENAI_MODEL: 'env-model',
    });
    await svc.upsert('openai', {
      apiKey: 'sk-keep-aaaa',
      baseUrl: 'https://proxy.example.com/v1',
      model: 'settings-model',
    });
    const toggled = await svc.upsert('openai', { enabled: false });
    expect(toggled.baseUrl).toBe('https://proxy.example.com/v1');
    expect(toggled.model).toBe('settings-model');
    expect(toggled.effectiveBaseUrl).toBe('https://env.example.com/v1');
    expect(toggled.effectiveModel).toBe('env-model');
    const cleared = await svc.upsert('openai', { baseUrl: null, enabled: true });
    expect(cleared.baseUrl).toBeNull();
    expect(cleared.effectiveBaseUrl).toBe('https://env.example.com/v1');
    expect(providerConfigOverride('openai')?.apiKey).toBe('sk-keep-aaaa');
  });

  it('changed draft URL never receives the stored or environment key', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma, {
      OCEAN_PROVIDER_CONFIG_KEY: KEY,
      OPENAI_API_KEY: 'env-key',
    });
    await svc.upsert('openai', {
      apiKey: 'sk-stored-bbbb',
      baseUrl: 'https://proxy.example.com/v1',
    });
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;
    const changed = await svc.testConnectivity('openai', {
      baseUrl: 'https://attacker.example.com/v1',
    });
    expect(changed.ok).toBe(false);
    expect(changed.error).toMatch(/Base URL changed/);
    expect(fetchMock).not.toHaveBeenCalled();
    const cleared = await svc.testConnectivity('openai', {
      baseUrl: 'https://proxy.example.com/v1',
      apiKey: null,
    });
    expect(cleared.ok).toBe(false);
    expect(cleared.error).toMatch(/No API Key/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('2xx without a model list, or without the requested model, is not success', async () => {
    const svc = service(fakePrisma(), { OCEAN_PROVIDER_CONFIG_KEY: KEY });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error('html');
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'other-model' }] }),
      }) as any;
    await svc.upsert('openai', {
      baseUrl: 'https://api.example.com/v1',
    });
    const html = await svc.testConnectivity('openai', {
      apiKey: 'sk-x',
      baseUrl: 'https://api.example.com/v1',
    });
    expect(html.ok).toBe(false);
    expect(html.error).toMatch(/did not return a model list/);
    const absent = await svc.testConnectivity('openai', {
      apiKey: 'sk-x',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-x',
    });
    expect(absent).toMatchObject({ ok: false, modelPresent: false });
  });

  it('decryption failure is visible and never mixes the environment key', async () => {
    const prisma = fakePrisma();
    const writer = service(prisma, { OCEAN_PROVIDER_CONFIG_KEY: KEY });
    await writer.upsert('openai', {
      apiKey: 'sk-stored-cccc',
      baseUrl: 'https://proxy.example.com/v1',
    });
    const rotated = service(prisma, {
      OCEAN_PROVIDER_CONFIG_KEY: randomBytes(32).toString('base64'),
      OPENAI_API_KEY: 'env-key',
    });
    await rotated.refresh();
    expect(providerConfigOverride('openai')).toMatchObject({
      apiKeyUnavailable: true,
      baseURL: 'https://proxy.example.com/v1',
    });
    const effective = effectiveChatModelConfigs({
      get: (key: string) => ({ OPENAI_API_KEY: 'env-key' })[key],
    } as any);
    expect(effective.openai.apiKey).toBeUndefined();
    const listed = await rotated.list();
    const view = listed.find((row) => row.providerId === 'openai');
    expect(view?.apiKeyError).toMatch(/cannot be decrypted/);
    expect(view?.hasApiKey).toBe(false);
  });
});
