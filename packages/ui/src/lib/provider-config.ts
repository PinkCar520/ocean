import { api } from './api-client';

/**
 * Settings-page provider configuration client
 * (docs/specs/settings-configuration.md §1). API keys are
 * write-only: responses carry only presence and a last-four hint,
 * and an untouched key field is omitted from the payload so the
 * stored secret is kept.
 */
export interface ProviderConfigView {
  providerId: string;
  source: 'settings' | 'environment' | 'unconfigured';
  configured: boolean;
  enabled: boolean;
  /** Settings-row values only; empty inherits the environment. */
  baseUrl: string | null;
  model: string | null;
  effectiveBaseUrl: string | null;
  effectiveModel: string | null;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  apiKeyError: string | null;
  updatedAt: string | null;
}

export interface ProviderConfigList {
  providers: ProviderConfigView[];
  /** Global configuration: only administrators may write. */
  canWrite: boolean;
  refreshError: string | null;
}

export interface ProviderConfigDraft {
  baseUrl: string;
  model: string;
  /** Empty means keep the stored key. */
  apiKey: string;
  clearApiKey: boolean;
  enabled: boolean;
}

export interface ProviderConnectivityResult {
  ok: boolean;
  status: number | null;
  latencyMs: number;
  modelCount: number | null;
  modelPresent: boolean | null;
  error: string | null;
}

export const PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  dashscope: 'DashScope',
  openai: 'OpenAI',
  local: 'Local',
};

export function providerConfigPayload(draft: ProviderConfigDraft): {
  baseUrl: string | null;
  model: string | null;
  apiKey?: string | null;
  enabled: boolean;
} {
  return {
    baseUrl: draft.baseUrl.trim() || null,
    model: draft.model.trim() || null,
    ...(draft.clearApiKey
      ? { apiKey: null }
      : draft.apiKey.trim()
        ? { apiKey: draft.apiKey.trim() }
        : {}),
    enabled: draft.enabled,
  };
}

export async function listProviderConfigs(
  client = api,
): Promise<ProviderConfigList> {
  const data = await client.get<{
    success: boolean;
    canWrite?: boolean;
    refreshError?: string | null;
    data: ProviderConfigView[];
  }>('/api/provider-configs');
  return {
    providers: data.data ?? [],
    canWrite: data.canWrite ?? false,
    refreshError: data.refreshError ?? null,
  };
}

/** Card switch: partial update touching only `enabled`. */
export async function setProviderEnabled(
  providerId: string,
  enabled: boolean,
  client = api,
): Promise<ProviderConfigView> {
  const data = await client.put<{ success: boolean; data: ProviderConfigView }>(
    `/api/provider-configs/${providerId}`,
    { enabled },
  );
  return data.data;
}

export async function saveProviderConfig(
  providerId: string,
  draft: ProviderConfigDraft,
  client = api,
): Promise<ProviderConfigView> {
  const data = await client.put<{ success: boolean; data: ProviderConfigView }>(
    `/api/provider-configs/${providerId}`,
    providerConfigPayload(draft),
  );
  return data.data;
}

export async function deleteProviderConfig(
  providerId: string,
  client = api,
): Promise<void> {
  await client.delete(`/api/provider-configs/${providerId}`);
}

export async function testProviderConfig(
  providerId: string,
  draft: ProviderConfigDraft,
  client = api,
): Promise<ProviderConnectivityResult> {
  const data = await client.post<{
    success: boolean;
    data: ProviderConnectivityResult;
  }>(`/api/provider-configs/${providerId}/test`, providerConfigPayload(draft));
  return data.data;
}
