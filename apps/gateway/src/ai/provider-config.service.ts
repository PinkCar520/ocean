import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';
import {
  CHAT_PROVIDER_API_KEY_ENV,
  isChatProviderId,
  type ChatProviderId,
} from '../config/chat-provider.env';
import {
  assertOutboundUrlAllowed,
  assertOutboundUrlResolvesAllowed,
} from '../config/outbound-url';
import {
  setProviderConfigOverrides,
  type ProviderConfigOverride,
} from './provider-config.cache';

/**
 * UI-managed provider configuration
 * (docs/specs/settings-configuration.md §1).
 *
 * One row per provider overrides the same-named environment
 * variables for the cloud gateway. API keys are write-only: they
 * are stored as AES-256-GCM ciphertext (key from
 * OCEAN_PROVIDER_CONFIG_KEY, 32-byte base64) plus a last-four
 * hint, decrypted only into the in-process override cache, and
 * never returned, logged, or embedded in error messages. Without
 * an encryption key, storing a key is refused explicitly rather
 * than downgraded to plaintext.
 */

export const PROVIDER_IDS = Object.keys(
  CHAT_PROVIDER_API_KEY_ENV,
) as ChatProviderId[];

/** Default API bases, mirroring model.factory environment defaults. */
const DEFAULT_BASE_URL: Partial<Record<ChatProviderId, string>> = {
  deepseek: 'https://api.deepseek.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  dashscope: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  openai: 'https://api.openai.com/v1',
  local: 'http://localhost:11434/v1',
};

const ENV_BASE_URL: Partial<Record<ChatProviderId, string>> = {
  deepseek: 'DEEPSEEK_BASE_URL',
  dashscope: 'DASHSCOPE_BASE_URL',
  openai: 'OPENAI_BASE_URL',
  local: 'LOCAL_BASE_URL',
};

const ENV_MODEL: Record<ChatProviderId, string> = {
  deepseek: 'DEEPSEEK_MODEL',
  anthropic: 'ANTHROPIC_MODEL',
  gemini: 'GEMINI_MODEL',
  dashscope: 'DASHSCOPE_MODEL',
  openai: 'OPENAI_MODEL',
  local: 'LOCAL_MODEL',
};

export interface ProviderConfigView {
  providerId: ChatProviderId;
  /** Where the effective configuration currently comes from. */
  source: 'settings' | 'environment' | 'unconfigured';
  /** A settings row exists (even when disabled). */
  configured: boolean;
  enabled: boolean;
  /** Settings-row values only (null = inherit environment); the form
   * prefills from these so environment values are never frozen into
   * the settings row by an unrelated edit. */
  baseUrl: string | null;
  model: string | null;
  /** Effective values after environment fallback, for display. */
  effectiveBaseUrl: string | null;
  effectiveModel: string | null;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  /** Stored key cannot be decrypted (missing/rotated encryption key). */
  apiKeyError: string | null;
  updatedAt: string | null;
}

export interface ProviderConfigInput {
  baseUrl?: string | null;
  model?: string | null;
  /** Absent or empty keeps the stored key; null clears it. */
  apiKey?: string | null;
  enabled?: boolean;
}

export interface ProviderConnectivityResult {
  ok: boolean;
  status: number | null;
  latencyMs: number;
  modelCount: number | null;
  modelPresent: boolean | null;
  error: string | null;
}

interface StoredRow {
  providerId: string;
  baseUrl: string | null;
  model: string | null;
  apiKeyCiphertext: string | null;
  apiKeyHint: string | null;
  enabled: boolean;
  updatedAt: Date;
}

const REFRESH_INTERVAL_MS = 30_000;

@Injectable()
export class ProviderConfigService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProviderConfigService.name);
  private timer: NodeJS.Timeout | null = null;
  /** Last override-cache refresh failure, surfaced instead of swallowed. */
  private refreshError: string | null = null;

  constructor(
    @Optional() @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient | null,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.refresh().catch(() => {
      // A missing table or database must not stop the gateway:
      // environment configuration keeps serving, and the periodic
      // refresh picks settings up once storage is reachable.
      this.logger.warn(
        'Provider settings could not be loaded; environment configuration remains in effect.',
      );
    });
    this.timer = setInterval(() => {
      void this.refresh().catch((error) => {
        this.logger.warn(
          `Provider settings refresh failed; previous overrides remain in effect: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      });
    }, REFRESH_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private encryptionKey(): Buffer | null {
    const raw = this.config.get<string>('OCEAN_PROVIDER_CONFIG_KEY');
    if (!raw) return null;
    const key = Buffer.from(raw, 'base64');
    return key.length === 32 ? key : null;
  }

  private encrypt(providerId: ChatProviderId, apiKey: string): string {
    const key = this.encryptionKey();
    if (!key) {
      throw new BadRequestException(
        'OCEAN_PROVIDER_CONFIG_KEY is not configured on the gateway; API keys cannot be stored without encryption.',
      );
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(providerId));
    const ciphertext = Buffer.concat([
      cipher.update(apiKey, 'utf8'),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
      'base64',
    );
  }

  private decrypt(providerId: string, stored: string): string | null {
    const key = this.encryptionKey();
    if (!key) return null;
    try {
      const bytes = Buffer.from(stored, 'base64');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        bytes.subarray(0, 12),
      );
      decipher.setAAD(Buffer.from(providerId));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      // Wrong or rotated key: the stored secret is unusable. Report
      // through the missing-key state, never the secret itself.
      return null;
    }
  }

  private requireProvider(providerId: string): ChatProviderId {
    if (!isChatProviderId(providerId)) {
      throw new BadRequestException(`Unknown provider "${providerId}".`);
    }
    return providerId;
  }

  private requirePrisma(): PrismaClient {
    if (!this.prisma) {
      throw new BadRequestException('Provider settings storage is unavailable.');
    }
    return this.prisma;
  }

  private validateBaseUrl(value: string | null | undefined): string | null {
    if (value === undefined || value === null || value.trim() === '') {
      return null;
    }
    const trimmed = value.trim();
    if (trimmed.length > 2048) {
      throw new BadRequestException('Base URL is too long.');
    }
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new BadRequestException('Base URL is not a valid URL.');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BadRequestException('Base URL must use http or https.');
    }
    if (url.username || url.password) {
      throw new BadRequestException(
        'Base URL must not embed credentials; use the API Key field.',
      );
    }
    try {
      assertOutboundUrlAllowed(trimmed);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Base URL is not allowed.',
      );
    }
    if (url.search || url.hash) {
      throw new BadRequestException(
        'Base URL must not contain a query string or fragment.',
      );
    }
    return trimmed.replace(/\/+$/, '');
  }

  private validateModel(value: string | null | undefined): string | null {
    if (value === undefined || value === null || value.trim() === '') {
      return null;
    }
    const models = value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (
      models.length === 0 ||
      models.length > 32 ||
      models.some((entry) => entry.length > 200 || /[\s]/.test(entry))
    ) {
      throw new BadRequestException(
        'Model list must be comma-separated model ids without spaces.',
      );
    }
    return models.join(',');
  }

  private environmentView(providerId: ChatProviderId) {
    const baseEnv = ENV_BASE_URL[providerId];
    return {
      baseUrl:
        (baseEnv ? this.config.get<string>(baseEnv) : undefined) ||
        DEFAULT_BASE_URL[providerId] ||
        null,
      model: this.config.get<string>(ENV_MODEL[providerId]) || null,
      hasApiKey: Boolean(
        this.config.get<string>(CHAT_PROVIDER_API_KEY_ENV[providerId]),
      ),
    };
  }

  private toView(
    providerId: ChatProviderId,
    row: StoredRow | undefined,
    redact = false,
  ): ProviderConfigView {
    const env = this.environmentView(providerId);
    if (!row) {
      return {
        providerId,
        source: env.hasApiKey || env.model ? 'environment' : 'unconfigured',
        configured: false,
        enabled: true,
        baseUrl: null,
        model: null,
        effectiveBaseUrl: redact ? null : env.baseUrl,
        effectiveModel: env.model,
        hasApiKey: env.hasApiKey,
        apiKeyHint: null,
        apiKeyError: null,
        updatedAt: null,
      };
    }
    const decryptFailed = Boolean(
      row.apiKeyCiphertext &&
        !this.decrypt(providerId, row.apiKeyCiphertext),
    );
    return {
      providerId,
      source: row.enabled ? 'settings' : env.hasApiKey || env.model ? 'environment' : 'unconfigured',
      configured: true,
      enabled: row.enabled,
      baseUrl: redact ? null : row.baseUrl,
      model: row.model,
      effectiveBaseUrl: redact
        ? null
        : row.enabled
          ? (row.baseUrl ?? env.baseUrl)
          : env.baseUrl,
      effectiveModel: row.enabled ? (row.model ?? env.model) : env.model,
      hasApiKey: decryptFailed
        ? false
        : Boolean(row.apiKeyCiphertext) || env.hasApiKey,
      apiKeyHint: redact ? null : row.apiKeyHint,
      apiKeyError: decryptFailed
        ? 'Stored API Key cannot be decrypted; check OCEAN_PROVIDER_CONFIG_KEY or re-enter the key.'
        : null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async list(
    options: { redact?: boolean } = {},
  ): Promise<ProviderConfigView[]> {
    const rows = this.prisma
      ? ((await this.prisma.providerConfig.findMany()) as StoredRow[])
      : [];
    const byProvider = new Map(rows.map((row) => [row.providerId, row]));
    return PROVIDER_IDS.map((providerId) =>
      this.toView(providerId, byProvider.get(providerId), options.redact),
    );
  }

  get lastRefreshError(): string | null {
    return this.refreshError;
  }

  async upsert(
    providerIdRaw: string,
    input: ProviderConfigInput,
  ): Promise<ProviderConfigView> {
    const providerId = this.requireProvider(providerIdRaw);
    const prisma = this.requirePrisma();
    if (
      input.enabled !== undefined &&
      typeof input.enabled !== 'boolean'
    ) {
      throw new BadRequestException('enabled must be a boolean.');
    }
    if (
      input.apiKey !== undefined &&
      input.apiKey !== null &&
      typeof input.apiKey !== 'string'
    ) {
      throw new BadRequestException('API Key is not a valid credential.');
    }
    const existing = (await prisma.providerConfig.findUnique({
      where: { providerId },
    })) as StoredRow | null;
    // Partial update: an absent field keeps the stored value, an
    // explicit null/empty clears it back to the environment.
    const baseUrl =
      input.baseUrl === undefined
        ? (existing?.baseUrl ?? null)
        : this.validateBaseUrl(input.baseUrl);
    const model =
      input.model === undefined
        ? (existing?.model ?? null)
        : this.validateModel(input.model);

    let apiKeyCiphertext = existing?.apiKeyCiphertext ?? null;
    let apiKeyHint = existing?.apiKeyHint ?? null;
    if (input.apiKey === null) {
      apiKeyCiphertext = null;
      apiKeyHint = null;
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim() !== '') {
      const apiKey = input.apiKey.trim();
      if (apiKey.length > 8192 || /[\r\n\0]/.test(apiKey)) {
        throw new BadRequestException('API Key is not a valid credential.');
      }
      apiKeyCiphertext = this.encrypt(providerId, apiKey);
      apiKeyHint = apiKey.slice(-4);
    }

    const data = {
      baseUrl,
      model,
      apiKeyCiphertext,
      apiKeyHint,
      enabled: input.enabled ?? existing?.enabled ?? true,
    };
    const row = (await prisma.providerConfig.upsert({
      where: { providerId },
      create: { providerId, ...data },
      update: data,
    })) as StoredRow;
    await this.refresh();
    return this.toView(providerId, row);
  }

  async remove(providerIdRaw: string): Promise<void> {
    const providerId = this.requireProvider(providerIdRaw);
    const prisma = this.requirePrisma();
    const result = await prisma.providerConfig.deleteMany({
      where: { providerId },
    });
    if (result.count === 0) {
      throw new NotFoundException(
        `No settings configuration for provider "${providerId}".`,
      );
    }
    await this.refresh();
  }

  /** Reload the override cache from storage (enabled rows only). */
  async refresh(): Promise<void> {
    if (!this.prisma) return;
    try {
      const rows = (await this.prisma.providerConfig.findMany({
        where: { enabled: true },
      })) as StoredRow[];
      const next: Partial<Record<ChatProviderId, ProviderConfigOverride>> =
        {};
      for (const row of rows) {
        if (!isChatProviderId(row.providerId)) continue;
        const apiKey = row.apiKeyCiphertext
          ? this.decrypt(row.providerId, row.apiKeyCiphertext)
          : null;
        if (row.apiKeyCiphertext && !apiKey) {
          // Decryption failure must be visible and must not mix the
          // environment key with the settings endpoint/model.
          this.logger.warn(
            `Stored API Key for provider "${row.providerId}" cannot be decrypted; that provider is unavailable until the key is re-entered or OCEAN_PROVIDER_CONFIG_KEY is restored.`,
          );
        }
        next[row.providerId] = {
          ...(apiKey ? { apiKey } : {}),
          ...(row.apiKeyCiphertext && !apiKey
            ? { apiKeyUnavailable: true }
            : {}),
          ...(row.baseUrl ? { baseURL: row.baseUrl } : {}),
          ...(row.model ? { model: row.model } : {}),
        };
      }
      setProviderConfigOverrides(next);
      this.refreshError = null;
    } catch (error) {
      this.refreshError =
        error instanceof Error ? error.message : 'Provider settings refresh failed.';
      throw error;
    }
  }

  /**
   * Connectivity probe against the provider's model-list endpoint.
   * Draft values win over stored ones so the form can test before
   * saving; the key is used for the request only and never echoed.
   */
  async testConnectivity(
    providerIdRaw: string,
    draft: ProviderConfigInput = {},
  ): Promise<ProviderConnectivityResult> {
    const providerId = this.requireProvider(providerIdRaw);
    const env = this.environmentView(providerId);
    const row = this.prisma
      ? ((await this.prisma.providerConfig.findUnique({
          where: { providerId },
        })) as StoredRow | null)
      : null;
    const fail = (error: string): ProviderConnectivityResult => ({
      ok: false,
      status: null,
      latencyMs: 0,
      modelCount: null,
      modelPresent: null,
      error,
    });

    // The endpoint the saved configuration would use. A draft URL
    // that differs from it must never receive the stored or
    // environment key: the caller has to type a key for the new
    // endpoint explicitly.
    const savedBaseUrl =
      (row?.enabled ? row.baseUrl : null) ??
      env.baseUrl ??
      DEFAULT_BASE_URL[providerId] ??
      null;
    // undefined = saved endpoint, null/empty = environment/default
    // endpoint, a value = that endpoint.
    const baseUrl =
      draft.baseUrl === undefined
        ? savedBaseUrl
        : (this.validateBaseUrl(draft.baseUrl) ??
          env.baseUrl ??
          DEFAULT_BASE_URL[providerId] ??
          null);
    const urlChanged = baseUrl !== savedBaseUrl;
    const model =
      draft.model === undefined
        ? ((row?.enabled ? row.model : null) ?? env.model)
        : (this.validateModel(draft.model) ?? env.model);

    if (
      draft.apiKey !== undefined &&
      draft.apiKey !== null &&
      typeof draft.apiKey !== 'string'
    ) {
      throw new BadRequestException('API Key is not a valid credential.');
    }
    const draftKey =
      typeof draft.apiKey === 'string' && draft.apiKey.trim() !== ''
        ? draft.apiKey.trim()
        : null;
    if (draftKey && (draftKey.length > 8192 || /[\r\n\0]/.test(draftKey))) {
      throw new BadRequestException('API Key is not a valid credential.');
    }
    let apiKey: string | null = draftKey;
    if (!apiKey && draft.apiKey !== null) {
      if (urlChanged) {
        return fail(
          'Base URL changed: enter an API Key for the new endpoint to test it. The stored or environment key is never sent to a changed URL.',
        );
      }
      if (row?.apiKeyCiphertext) {
        apiKey = this.decrypt(providerId, row.apiKeyCiphertext);
        if (!apiKey) {
          return fail(
            'Stored API Key cannot be decrypted; check OCEAN_PROVIDER_CONFIG_KEY or re-enter the key.',
          );
        }
      } else {
        apiKey =
          this.config.get<string>(CHAT_PROVIDER_API_KEY_ENV[providerId]) ||
          null;
      }
    }

    if (!baseUrl) return fail('No Base URL configured for this provider.');
    if (!apiKey && providerId !== 'local') {
      return fail('No API Key configured for this provider.');
    }

    const headers: Record<string, string> = { accept: 'application/json' };
    if (providerId === 'anthropic') {
      if (apiKey) headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (providerId === 'gemini') {
      if (apiKey) headers['x-goog-api-key'] = apiKey;
    } else if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }

    const started = Date.now();
    let response: Response;
    try {
      // Stored/environment base URLs bypass save-time validation;
      // re-check before credentials ride along. An unsaved draft
      // endpoint may only name a provider default host or
      // loopback; a brand-new custom endpoint (public or LAN) is
      // saved first and tested as the saved endpoint, so a draft
      // can never aim the gateway, with a typed key, at an
      // arbitrary host.
      const requestInit: RequestInit = {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      };
      if (draft.baseUrl !== undefined && urlChanged) {
        const endpoint = await assertOutboundUrlResolvesAllowed(baseUrl);
        switch (endpoint.hostname) {
          case 'api.deepseek.com':
          case 'api.anthropic.com':
          case 'generativelanguage.googleapis.com':
          case 'dashscope.aliyuncs.com':
          case 'api.openai.com':
          case 'localhost':
          case '127.0.0.1':
          case '::1':
            break;
          default:
            return fail(
              'Save this Base URL first, then run the connectivity test against the saved endpoint.',
            );
        }
        response = await fetch(new URL(
          `${endpoint.pathname.replace(/\/+$/, '')}/models`, endpoint,
        ), requestInit);
      } else {
        if (!savedBaseUrl) {
          return fail('No Base URL configured for this provider.');
        }
        const endpoint =
          await assertOutboundUrlResolvesAllowed(savedBaseUrl);
        // By design: this tests the administrator-saved provider
        // endpoint after outbound and DNS-rebinding guards; a
        // custom saved host is the feature, not user input.
        // codeql[js/request-forgery]
        response = await fetch(new URL(
          `${endpoint.pathname.replace(/\/+$/, '')}/models`, endpoint,
        ), requestInit);
      }
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError');
      return {
        ok: false,
        status: null,
        latencyMs: Date.now() - started,
        modelCount: null,
        modelPresent: null,
        error: timedOut
          ? 'Connection timed out after 10 seconds.'
          : 'Provider endpoint is unreachable.',
      };
    }
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: response.status,
        latencyMs,
        modelCount: null,
        modelPresent: null,
        error:
          response.status === 401 || response.status === 403
            ? 'Authentication failed; check the API Key.'
            : `Provider returned HTTP ${response.status}.`,
      };
    }
    // A 2xx alone is not success: the endpoint must return a
    // parseable, non-empty model list, and a requested model must
    // be in it. Anything else is a false-success trap (captive
    // portals, wrong path on a generic web server, empty catalog).
    let ids: string[] | null = null;
    try {
      const payload = (await response.json()) as {
        data?: Array<{ id?: unknown }>;
        models?: Array<{ name?: unknown; id?: unknown }>;
      };
      if (Array.isArray(payload.data) || Array.isArray(payload.models)) {
        ids = [
          ...(payload.data ?? []).map((entry) => entry.id),
          ...(payload.models ?? []).map((entry) =>
            typeof entry.name === 'string'
              ? entry.name.replace(/^models\//, '')
              : entry.id,
          ),
        ].filter((entry): entry is string => typeof entry === 'string');
      }
    } catch {
      ids = null;
    }
    if (!ids || ids.length === 0) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        modelCount: ids?.length ?? null,
        modelPresent: null,
        error:
          'Endpoint responded but did not return a model list; check the Base URL.',
      };
    }
    const wanted = model?.split(',')[0]?.trim();
    const modelPresent = wanted ? ids.includes(wanted) : null;
    if (modelPresent === false) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        modelCount: ids.length,
        modelPresent,
        error: `Model "${wanted}" is not in the endpoint's model list.`,
      };
    }
    return {
      ok: true,
      status: response.status,
      latencyMs,
      modelCount: ids.length,
      modelPresent,
      error: null,
    };
  }

}
