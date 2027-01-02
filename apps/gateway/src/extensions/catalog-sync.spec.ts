import {
  candidateEntity, classifyCategory, probeEndpoint, screenEntries,
  selectByQuota, type CatalogCandidate, type RegistryEntry,
} from './catalog-sync';

function entry(partial: Partial<RegistryEntry['server']>): RegistryEntry {
  return {
    server: {
      name: 'io.github.example/server',
      title: 'Example',
      description: 'Example database tools',
      version: '1.0.0',
      remotes: [{ type: 'streamable-http', url: 'https://example.com/mcp' }],
      ...partial,
    },
    _meta: {
      'io.modelcontextprotocol.registry/official': {
        status: 'active', isLatest: true,
        updatedAt: '2027-01-01T00:00:00Z',
      },
    },
  };
}

function candidate(partial: Partial<CatalogCandidate>): CatalogCandidate {
  return {
    registryName: 'io.github.example/server',
    title: 'Example',
    description: 'Example tools',
    version: '1.0.0',
    endpoint: 'https://example.com/mcp',
    transport: 'streamable-http',
    category: 'work',
    updatedAt: '2027-01-01T00:00:00Z',
    requiresHeaders: false,
    ...partial,
  };
}

describe('catalog screening', () => {
  it('rejects non-remote, non-https and stale entries with reasons', () => {
    const report = screenEntries([
      entry({ remotes: [] }),
      entry({
        name: 'io.github.example/http',
        remotes: [{ type: 'streamable-http', url: 'http://example.com/mcp' }],
      }),
      entry({ name: 'io.github.example/ok' }),
    ], new Set(), new Set());
    expect(report.candidates).toHaveLength(1);
    expect(report.rejected['no-remote-endpoint']).toBe(1);
    expect(report.rejected['non-https-endpoint']).toBe(1);
  });

  it('dedupes by service and endpoint and excludes official duplicates', () => {
    const report = screenEntries([
      entry({}),
      entry({ version: '1.1.0' }),
      entry({
        name: 'io.github.other/server',
        remotes: [{ type: 'streamable-http', url: 'https://official.example/mcp' }],
      }),
    ], new Set(['https://official.example/mcp']), new Set());
    expect(report.candidates).toHaveLength(1);
    expect(report.duplicates).toBe(1);
    expect(report.rejected['official-duplicate']).toBe(1);
  });

  it('same-endpoint replacement leaves no stale alias behind', () => {
    const newer = entry({ name: 'io.github.new/server' });
    newer._meta!['io.modelcontextprotocol.registry/official']!.updatedAt
      = '2027-01-02T00:00:00Z';
    const report = screenEntries([
      entry({}),
      newer,
      entry({}),
    ], new Set(), new Set());
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0].registryName).toBe('io.github.new/server');
    expect(report.duplicates).toBe(2);
  });

  it('classifies categories from metadata', () => {
    expect(classifyCategory('postgres database sql tools')).toBe('data');
    expect(classifyCategory('weather forecast travel')).toBe('life');
  });
});

describe('quota selection', () => {
  it('keeps every candidate past the floor, quotas are minimums', () => {
    const pool = Array.from({ length: 600 }, (_, i) => candidate({
      registryName: `io.github.example/s${i}`,
      endpoint: `https://example.com/mcp/${i}`,
      category: ['code', 'work', 'data', 'finance'][i % 4],
    }));
    const { selected, byCategory } = selectByQuota(
      pool, { code: 20, work: 9 }, 500,
    );
    expect(selected).toHaveLength(600);
    expect(Object.values(byCategory).reduce((a, b) => a + b, 0)).toBe(629);
  });
});

describe('community entity', () => {
  it('never carries the verified badge and keeps health visible', () => {
    const entity = candidateEntity(
      candidate({}), 'online', '2027-01-02T00:00:00.000Z',
    );
    expect(entity.verified).toBe(false);
    expect(entity.catalogTier).toBe('community');
    expect(entity.health).toBe('online');
    expect(entity.forms.distribution?.source).toBe('catalog');
    expect(entity.forms.connection?.authMethods)
      .toEqual(['oauth-discovery', 'token']);
  });
});

describe('endpoint probe', () => {
  it('treats auth challenges as alive and failures as offline', async () => {
    const unauthorized = async () => new Response('', { status: 401 });
    await expect(probeEndpoint('https://example.com/mcp', unauthorized as never))
      .resolves.toBe('online');
    const ok = async () => new Response(
      JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }),
      { status: 200 },
    );
    await expect(probeEndpoint('https://example.com/mcp', ok as never))
      .resolves.toBe('online');
    const down = async () => { throw new Error('ECONNREFUSED'); };
    await expect(probeEndpoint('https://example.com/mcp', down as never))
      .resolves.toBe('offline');
    const missing = async () => new Response('', { status: 404 });
    await expect(probeEndpoint('https://example.com/mcp', missing as never))
      .resolves.toBe('offline');
  });
});
