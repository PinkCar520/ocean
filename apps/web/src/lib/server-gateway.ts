import 'server-only';
import { cookies } from 'next/headers';

/** Internal server transport, never exposed as a generic Server Action. */
export async function oceanServerFetch(path: string, init: RequestInit = {}, authenticated = true): Promise<Response> {
  const gatewayUrl = process.env.OCEAN_GATEWAY_URL ?? 'http://localhost:3000';
  const base = new URL(gatewayUrl);
  const url = new URL(path, base);
  if (!path.startsWith('/api/') || url.origin !== base.origin || !url.pathname.startsWith('/api/')) {
    throw new Error('Invalid internal Gateway API path.');
  }
  const headers = new Headers(init.headers);
  if (authenticated) headers.set('cookie', (await cookies()).toString());
  return fetch(url, { ...init, headers, cache: 'no-store', redirect: 'error' });
}

export async function mutateGateway<T>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): Promise<T> {
  const response = await oceanServerFetch(path, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { message?: string | string[] };
    const message = Array.isArray(payload.message) ? payload.message.join('; ') : payload.message;
    throw new Error(message || `Gateway mutation failed with status ${response.status}.`);
  }

  if (response.status === 204) return {} as T;
  return response.json() as Promise<T>;
}
