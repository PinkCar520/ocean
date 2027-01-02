import { BadRequestException, Injectable } from '@nestjs/common';

/**
 * Standard authorization discovery for remote protocol services:
 * protected-resource metadata, authorization-server metadata,
 * dynamic client registration, and client ID metadata documents.
 * Discovery failures are explicit; callers fall back to
 * pre-registered or token paths instead of silently degrading.
 */

export interface DiscoveredOAuth {
  resource: string;
  authorizationUrl: string;
  tokenUrl: string;
  registrationUrl?: string;
  scopes: string[];
  clientIdMetadataDocumentSupported: boolean;
  codeChallengeMethods: string[];
}

export interface RegisteredOAuthClient {
  clientId: string;
  clientSecret?: string;
  method: 'cimd' | 'dcr';
}

type FetchFn = typeof fetch;

function assertSafeUrl(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) {
    throw new BadRequestException(`OAuth discovery missing ${field}`);
  }
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username || url.password || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
  ) {
    throw new BadRequestException(`Unsafe OAuth discovery ${field}`);
  }
  return url.href;
}

async function fetchJson(fetchFn: FetchFn, url: string): Promise<any> {
  const response = await fetchFn(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new BadRequestException(
      `OAuth discovery failed (${response.status}) at ${new URL(url).pathname}`,
    );
  }
  const text = await response.text();
  if (text.length > 256 * 1024) {
    throw new BadRequestException('OAuth discovery document too large');
  }
  return JSON.parse(text);
}

@Injectable()
export class OAuthDiscoveryService {
  // No constructor parameters: a function-typed parameter is read by
  // Nest as a provider token (Function) and fails DI resolution at
  // boot, even with a default value. Tests inject via setFetchFn.
  private fetchFn: FetchFn = fetch;

  /** Test seam: replace the fetch implementation. */
  setFetchFn(fetchFn: FetchFn): void {
    this.fetchFn = fetchFn;
  }

  /** Protected-resource metadata URLs, path-aware first. */
  resourceMetadataUrls(serverUrl: string): string[] {
    const url = new URL(serverUrl);
    const path = url.pathname.replace(/\/$/, '');
    const urls = [`${url.origin}/.well-known/oauth-protected-resource`];
    if (path && path !== '/') {
      urls.unshift(`${url.origin}/.well-known/oauth-protected-resource${path}`);
    }
    return urls;
  }

  authorizationMetadataUrls(issuer: string): string[] {
    const url = new URL(issuer);
    const path = url.pathname.replace(/\/$/, '');
    return [
      `${url.origin}/.well-known/oauth-authorization-server${path}`,
      `${url.origin}/.well-known/openid-configuration${path}`,
      `${url.origin}${path}/.well-known/openid-configuration`,
    ];
  }

  async discover(serverUrl: string): Promise<DiscoveredOAuth> {
    assertSafeUrl(serverUrl, 'resource');
    let resourceDoc: any;
    let lastError: unknown;
    for (const url of this.resourceMetadataUrls(serverUrl)) {
      try {
        resourceDoc = await fetchJson(this.fetchFn, url);
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!resourceDoc) {
      throw lastError instanceof Error
        ? lastError
        : new BadRequestException('OAuth protected-resource discovery failed');
    }
    const issuers = resourceDoc.authorization_servers;
    if (!Array.isArray(issuers) || issuers.length === 0) {
      throw new BadRequestException(
        'OAuth discovery returned no authorization server',
      );
    }
    const issuer = assertSafeUrl(issuers[0], 'authorization server');
    let asDoc: any;
    for (const url of this.authorizationMetadataUrls(issuer)) {
      try {
        asDoc = await fetchJson(this.fetchFn, url);
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!asDoc) {
      throw lastError instanceof Error
        ? lastError
        : new BadRequestException('OAuth authorization-server discovery failed');
    }
    return {
      resource: assertSafeUrl(resourceDoc.resource ?? serverUrl, 'resource'),
      authorizationUrl: assertSafeUrl(asDoc.authorization_endpoint, 'authorization endpoint'),
      tokenUrl: assertSafeUrl(asDoc.token_endpoint, 'token endpoint'),
      registrationUrl: asDoc.registration_endpoint
        ? assertSafeUrl(asDoc.registration_endpoint, 'registration endpoint')
        : undefined,
      scopes: Array.isArray(resourceDoc.scopes_supported)
        ? resourceDoc.scopes_supported.filter((s: unknown) => typeof s === 'string')
        : [],
      clientIdMetadataDocumentSupported:
        asDoc.client_id_metadata_document_supported === true,
      codeChallengeMethods: Array.isArray(asDoc.code_challenge_methods_supported)
        ? asDoc.code_challenge_methods_supported
        : [],
    };
  }

  /**
   * Client identity: prefer a client ID metadata document when the
   * authorization server supports it, otherwise dynamic registration.
   */
  async registerClient(input: {
    discovered: DiscoveredOAuth;
    redirectUri: string;
    clientMetadataUrl?: string;
    clientName?: string;
  }): Promise<RegisteredOAuthClient> {
    const { discovered } = input;
    if (
      discovered.clientIdMetadataDocumentSupported
      && input.clientMetadataUrl
    ) {
      return {
        clientId: assertSafeUrl(input.clientMetadataUrl, 'client metadata'),
        method: 'cimd',
      };
    }
    if (!discovered.registrationUrl) {
      throw new BadRequestException(
        'Authorization server supports neither client metadata documents nor dynamic registration; use a pre-registered client or a token.',
      );
    }
    const response = await this.fetchFn(discovered.registrationUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: input.clientName ?? 'Ocean',
        redirect_uris: [input.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        ...(discovered.scopes.length
          ? { scope: discovered.scopes.join(' ') }
          : {}),
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new BadRequestException(
        `Dynamic client registration failed (${response.status})`,
      );
    }
    const data = await response.json() as any;
    if (typeof data.client_id !== 'string' || !data.client_id) {
      throw new BadRequestException('Dynamic registration returned no client_id');
    }
    return {
      clientId: data.client_id,
      clientSecret: typeof data.client_secret === 'string'
        ? data.client_secret
        : undefined,
      method: 'dcr',
    };
  }

  /** Document served at the CIMD client_id URL. */
  clientMetadataDocument(input: {
    clientId: string;
    redirectUri: string;
    clientName?: string;
  }) {
    return {
      client_id: input.clientId,
      client_name: input.clientName ?? 'Ocean',
      redirect_uris: [input.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }
}
