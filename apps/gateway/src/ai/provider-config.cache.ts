import type { ChatProviderId } from '../config/chat-provider.env';

/**
 * In-process snapshot of UI-managed provider configs
 * (docs/specs/settings-configuration.md §1).
 *
 * Model construction is synchronous and env-driven; the settings
 * service decrypts stored rows and publishes them here so the
 * factory can merge them over the environment without an async
 * hop on the chat path. Only enabled rows are published. The
 * snapshot lives in memory only: API keys never reach disk or
 * logs through this module.
 */
export interface ProviderConfigOverride {
  apiKey?: string;
  /** Stored key exists but cannot be decrypted: the environment key
   * must NOT be mixed with the settings endpoint/model. */
  apiKeyUnavailable?: boolean;
  baseURL?: string;
  model?: string;
}

let overrides: Partial<Record<ChatProviderId, ProviderConfigOverride>> = {};

export function setProviderConfigOverrides(
  next: Partial<Record<ChatProviderId, ProviderConfigOverride>>,
): void {
  overrides = { ...next };
}

export function providerConfigOverride(
  provider: string,
): ProviderConfigOverride | undefined {
  return Object.hasOwn(overrides, provider)
    ? overrides[provider as ChatProviderId]
    : undefined;
}

export function clearProviderConfigOverrides(): void {
  overrides = {};
}
