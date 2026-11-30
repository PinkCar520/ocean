'use client';

import { useLayoutEffect, useMemo } from 'react';
import { createApiTransport, type ApiTransportPolicy } from './api-client';
import { createBrowserChatHost } from './chat-host';

export function selectIdentityBootstrap<T>(identity: unknown, bootstrapIdentity: unknown, value: T): T | undefined {
  return identity === bootstrapIdentity ? value : undefined;
}

export function useIdentityChatHost(
  identity: unknown,
  token: string | null,
  resolveInput: ApiTransportPolicy['resolveInput'],
  onUnauthorized: ApiTransportPolicy['onUnauthorized'],
  isCurrent?: (token: string | null) => boolean,
  fetch?: ApiTransportPolicy['fetch'],
) {
  const lifetime = useMemo(() => {
    let active = false;
    const host = createBrowserChatHost(undefined, createApiTransport({
      getToken: () => token,
      resolveInput,
      onUnauthorized: () => {
        if (active && (!isCurrent || isCurrent(token))) onUnauthorized();
      },
      fetch,
    }));
    return { host, activate: () => { active = true; }, deactivate: () => { active = false; } };
  }, [identity, token, resolveInput, onUnauthorized, isCurrent, fetch]);
  useLayoutEffect(() => {
    lifetime.activate();
    return lifetime.deactivate;
  }, [lifetime]);
  return lifetime.host;
}
