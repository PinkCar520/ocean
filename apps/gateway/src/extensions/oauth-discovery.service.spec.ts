import { OAuthDiscoveryService } from './oauth-discovery.service';

function makeService(fetchFn: unknown) {
  const service = new OAuthDiscoveryService();
  service.setFetchFn(fetchFn as any);
  return service;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('OAuthDiscoveryService', () => {
  it('discovers resource and authorization server metadata', async () => {
    const fetchFn = jest.fn(async (url: string) => {
      if (url.includes('oauth-protected-resource')) {
        return jsonResponse({
          resource: 'https://mcp.example.com/mcp',
          authorization_servers: ['https://auth.example.com'],
          scopes_supported: ['read', 'write'],
        });
      }
      return jsonResponse({
        authorization_endpoint: 'https://auth.example.com/authorize',
        token_endpoint: 'https://auth.example.com/token',
        registration_endpoint: 'https://auth.example.com/register',
        client_id_metadata_document_supported: true,
        code_challenge_methods_supported: ['S256'],
      });
    });
    const service = makeService(fetchFn as any);
    const discovered = await service.discover('https://mcp.example.com/mcp');
    expect(discovered.authorizationUrl).toBe('https://auth.example.com/authorize');
    expect(discovered.scopes).toEqual(['read', 'write']);
    expect(discovered.clientIdMetadataDocumentSupported).toBe(true);
  });

  it('prefers CIMD, falls back to DCR, and fails explicitly otherwise', async () => {
    const base = {
      resource: 'https://mcp.example.com/mcp',
      authorizationUrl: 'https://auth.example.com/authorize',
      tokenUrl: 'https://auth.example.com/token',
      scopes: [],
      codeChallengeMethods: ['S256'],
    };
    const cimd = makeService(jest.fn() as any);
    await expect(cimd.registerClient({
      discovered: { ...base, clientIdMetadataDocumentSupported: true },
      redirectUri: 'https://ocean.example.com/api/mcp-oauth/callback',
      clientMetadataUrl: 'https://ocean.example.com/api/extensions/oauth/client-metadata.json',
    })).resolves.toEqual({
      clientId: 'https://ocean.example.com/api/extensions/oauth/client-metadata.json',
      method: 'cimd',
    });

    const fetchFn = jest.fn(async () => jsonResponse({ client_id: 'dyn-1' }, 201));
    const dcr = makeService(fetchFn as any);
    await expect(dcr.registerClient({
      discovered: {
        ...base,
        clientIdMetadataDocumentSupported: false,
        registrationUrl: 'https://auth.example.com/register',
      },
      redirectUri: 'https://ocean.example.com/api/mcp-oauth/callback',
    })).resolves.toEqual({ clientId: 'dyn-1', clientSecret: undefined, method: 'dcr' });

    await expect(dcr.registerClient({
      discovered: { ...base, clientIdMetadataDocumentSupported: false },
      redirectUri: 'https://ocean.example.com/api/mcp-oauth/callback',
    })).rejects.toThrow(/neither/);
  });

  it('rejects unsafe discovery endpoints', async () => {
    const fetchFn = jest.fn(async (url: string) => {
      if (url.includes('oauth-protected-resource')) {
        return jsonResponse({
          resource: 'https://mcp.example.com/mcp',
          authorization_servers: ['http://auth.example.com'],
        });
      }
      return jsonResponse({});
    });
    const service = makeService(fetchFn as any);
    await expect(service.discover('https://mcp.example.com/mcp'))
      .rejects.toThrow(/Unsafe/);
  });
});
