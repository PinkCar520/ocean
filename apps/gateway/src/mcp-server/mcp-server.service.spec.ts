import {
  MCP_SECRET_MASK,
  MCPServerService,
} from './mcp-server.service';

function fakePrisma() {
  const rows = new Map<string, any>();
  let seq = 0;
  return {
    rows,
    mCPServer: {
      findMany: jest.fn(async (args?: any) =>
        [...rows.values()].filter((row) => {
          const where = args?.where ?? {};
          if (where.name && row.name !== where.name) return false;
          if (where.spaceId && row.spaceId !== where.spaceId) return false;
          if ('ownerId' in where && (row.ownerId ?? null) !== where.ownerId) {
            return false;
          }
          if (where.OR && !where.OR.some(
            (clause: any) => (row.ownerId ?? null) === clause.ownerId,
          )) return false;
          return true;
        }),
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.id) return rows.get(where.id) ?? null;
        return [...rows.values()].find(
          (row) => row.name === where.name
            && (!('ownerId' in where)
              || (row.ownerId ?? null) === where.ownerId),
        ) ?? null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `srv-${++seq}`, status: 'unknown', ...data };
        rows.set(row.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = { ...rows.get(where.id), ...data };
        rows.set(where.id, row);
        return row;
      }),
      deleteMany: jest.fn(async ({ where }: any) => ({
        count: rows.delete(where.id) ? 1 : 0,
      })),
    },
  };
}

function service(prisma: any) {
  return new MCPServerService(
    prisma,
    { get: (_key: string, fallback?: string) => fallback } as any,
    {} as any,
  );
}

describe('MCPServerService remote connectors', () => {
  afterEach(() => jest.restoreAllMocks());

  it('creates an http connector with url and headers, masking values on read', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma);
    const created: any = await svc.createServer({
      name: 'Remote',
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer secret-token' },
    });
    expect(created.url).toBe('https://mcp.example.com/mcp');
    expect(created.headers.Authorization).toBe(MCP_SECRET_MASK);
    expect(prisma.rows.get(created.id).headers.Authorization).toBe(
      'Bearer secret-token',
    );
    const listed: any[] = await svc.getServers();
    expect(JSON.stringify(listed)).not.toContain('secret-token');
  });

  it('masked header values keep the stored secret on update; new values replace', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma);
    const created: any = await svc.createServer({
      name: 'Remote',
      transport: 'sse',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer first' },
    });
    await svc.updateServer(created.id, {
      transport: 'sse',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: MCP_SECRET_MASK },
    });
    expect(prisma.rows.get(created.id).headers.Authorization).toBe(
      'Bearer first',
    );
    await svc.updateServer(created.id, {
      transport: 'sse',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer second' },
    });
    expect(prisma.rows.get(created.id).headers.Authorization).toBe(
      'Bearer second',
    );
  });

  it('rejects remote connectors without a URL and stdio without a command', async () => {
    const svc = service(fakePrisma());
    await expect(
      svc.createServer({ name: 'Bad', transport: 'http' }),
    ).rejects.toThrow(/requires a URL/);
    await expect(
      svc.createServer({ name: 'Bad', transport: 'stdio' }),
    ).rejects.toThrow(/requires a command/);
    await expect(
      svc.createServer({
        name: 'Bad',
        transport: 'http',
        url: 'https://user:pass@mcp.example.com/mcp',
      }),
    ).rejects.toThrow(/credentials/);
  });

  it('switching transport clears the other transport fields; toggle keeps them', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma);
    const created: any = await svc.createServer({
      name: 'Local',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: 'x' },
    });
    await svc.updateServer(created.id, { enabled: false });
    expect(prisma.rows.get(created.id).command).toBe('node');
    await svc.updateServer(created.id, {
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: {},
    });
    const row = prisma.rows.get(created.id);
    expect(row.command).toBeNull();
    expect(row.url).toBe('https://mcp.example.com/mcp');
  });

  it('health check probes remote endpoints and writes the result back', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma);
    const created: any = await svc.createServer({
      name: 'Remote',
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer ${OCEAN_CONNECTOR_TOKEN}' },
    });
    global.fetch = jest.fn(async (_url: any, init: any) => {
      expect(JSON.parse(init.body).method).toBe('initialize');
      return {
        status: 401,
        body: { cancel: async () => undefined },
      } as any;
    }) as any;
    const result = await svc.checkHealth(created.id);
    expect(result.status).toBe('degraded');
    expect(prisma.rows.get(created.id).status).toBe('degraded');
    expect(prisma.rows.get(created.id).lastCheck).toBeInstanceOf(Date);

    global.fetch = jest.fn(async () => {
      throw new Error('unreachable');
    }) as any;
    expect((await svc.checkHealth(created.id)).status).toBe('offline');
  });
});

describe('MCPServerService verification fixes', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rejects non-whitelisted placeholders, duplicate names and orphan masks', async () => {
    const svc = service(fakePrisma());
    await expect(
      svc.createServer({
        name: 'Leak',
        transport: 'http',
        url: 'https://mcp.example.com/mcp',
        headers: { Authorization: 'Bearer ${DEEPSEEK_API_KEY}' },
      }),
    ).rejects.toThrow(/OCEAN_CONNECTOR_/);
    const created: any = await svc.createServer({
      name: 'Remote',
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: {},
    });
    await expect(
      svc.createServer({
        name: 'Remote',
        transport: 'http',
        url: 'https://other.example.com/mcp',
      }),
    ).rejects.toThrow(/already exists/);
    await expect(
      svc.updateServer(created.id, {
        headers: { Authorization: MCP_SECRET_MASK },
      }),
    ).rejects.toThrow(/no stored value/);
    // Partial update keeps the URL it does not mention.
    const renamed: any = await svc.updateServer(created.id, {
      name: 'Renamed',
    });
    expect(renamed.url).toBe('https://mcp.example.com/mcp');
    const redacted: any = await svc.getServerById(created.id, {
      redact: true,
    });
    expect(redacted.url).toBeNull();
    await expect(svc.getServerById('missing')).rejects.toThrow(/not found/);
  });

  it('health requires a JSON-RPC initialize result and carries the OAuth token', async () => {
    const prisma = fakePrisma();
    const oauth = {
      isRegistered: jest.fn(() => true),
      accessToken: jest.fn(async () => 'oauth-token'),
    };
    const svc = new MCPServerService(
      prisma as any,
      { get: (_k: string, fallback?: string) => fallback } as any,
      {} as any,
      oauth as any,
    );
    const created: any = await svc.createServer({
      name: 'Remote',
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: {},
    });
    const seen: any[] = [];
    global.fetch = jest.fn(async (_url: any, init: any) => {
      seen.push(init.headers);
      return {
        status: 200,
        headers: { get: () => 'application/json' },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: 1,
                  result: { protocolVersion: '2025-03-26' },
                }),
              ),
            );
            controller.close();
          },
        }),
      } as any;
    }) as any;
    expect((await svc.checkHealth(created.id, 'user-1')).status).toBe(
      'online',
    );
    expect(seen[0].authorization).toBe('Bearer oauth-token');

    global.fetch = jest.fn(async () => ({
      status: 200,
      headers: { get: () => 'text/html' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('<html>hi</html>'));
          controller.close();
        },
      }),
    })) as any;
    const fake = await svc.checkHealth(created.id, 'user-1');
    expect(fake.status).toBe('offline');
    expect(fake.error).toMatch(/did not return an MCP initialize result/);
  });

  it('stdio health requires an initialize answer, not just a started process', async () => {
    const svc = service(fakePrisma());
    const answering: any = await svc.createServer({
      name: 'Local',
      transport: 'stdio',
      command: process.execPath,
      args: [
        '-e',
        "process.stdin.on('data',d=>{const m=JSON.parse(d);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{}})+'\\n')})",
      ],
      env: {},
    });
    expect((await svc.checkHealth(answering.id)).status).toBe('online');
    const silent: any = await svc.createServer({
      name: 'Silent',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', 'setTimeout(()=>{},10000)'],
      env: {},
    });
    const result = await svc.checkHealth(silent.id);
    expect(result.status).toBe('offline');
  }, 15000);
});

describe('MCPServerService sync de-duplication', () => {
  it('syncs repeated names once, collapses duplicate rows and keeps omitted fields', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-mcp-sync-'));
    const previousCwd = process.cwd();
    const prisma = fakePrisma();
    const svc = service(prisma);
    const kept: any = await svc.createServer({
      name: 'Dup',
      transport: 'http',
      url: 'https://old.example.com/mcp',
      headers: { Authorization: 'Bearer kept' },
    });
    prisma.rows.set('dup-2', { ...prisma.rows.get(kept.id), id: 'dup-2' });
    fs.writeFileSync(
      path.join(dir, 'mcp.config.json'),
      JSON.stringify({
        mcpServers: [
          { name: 'Dup', transport: 'http', url: 'https://a.example.com/mcp' },
          { name: 'Dup', transport: 'http', url: 'https://b.example.com/mcp' },
          { name: 'New', transport: 'stdio', command: 'node', args: [] },
        ],
      }),
    );
    try {
      process.chdir(dir);
      const result = await svc.syncFromConfig(path.join(dir, 'mcp.config.json'));
      expect(result.synced).toBe(2);
      expect(result.deduplicated).toBe(1);
      const rows = [...prisma.rows.values()];
      expect(rows.filter((row) => row.name === 'Dup')).toHaveLength(1);
      expect(prisma.rows.get(kept.id).url).toBe('https://b.example.com/mcp');
      // Headers omitted by the file keep their stored value.
      expect(prisma.rows.get(kept.id).headers.Authorization).toBe(
        'Bearer kept',
      );
    } finally {
      process.chdir(previousCwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});


describe('MCPServerService per-user ownership', () => {
  it('ordinary users manage their own; others cannot see or touch them', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma);
    const alice = { userId: 'alice', isAdmin: false };
    const bob = { userId: 'bob', isAdmin: false };
    const created: any = await svc.createServer({
      name: 'Alice Tracker', transport: 'http',
      url: 'https://tracker.example.com/mcp',
    }, 'alice');
    expect(created.ownerId).toBe('alice');

    // Bob sees neither the entry nor its existence.
    expect(await svc.getServers(undefined, { actor: bob })).toHaveLength(0);
    await expect(svc.getServerById(created.id, { actor: bob }))
      .rejects.toThrow(/not found/);
    await expect(svc.updateServer(created.id, { enabled: false }, bob))
      .rejects.toThrow(/not found/);
    await expect(svc.deleteServer(created.id, bob))
      .rejects.toThrow(/not found/);
    await expect(svc.checkHealth(created.id, 'bob', bob))
      .rejects.toThrow(/not found/);

    // Alice toggles, edits and deletes her own.
    const toggled: any = await svc.updateServer(
      created.id, { enabled: false }, alice,
    );
    expect(toggled.enabled).toBe(false);
    expect(await svc.getServers(undefined, { actor: alice }))
      .toHaveLength(1);
    await svc.deleteServer(created.id, alice);
    expect(await svc.getServers(undefined, { actor: alice }))
      .toHaveLength(0);
  });

  it('deployment-global rows are read-only for ordinary users', async () => {
    const prisma = fakePrisma();
    const svc = service(prisma);
    const global: any = await svc.createServer({
      name: 'Global', transport: 'http',
      url: 'https://global.example.com/mcp',
      headers: { Authorization: 'Bearer x' },
    });
    const bob = { userId: 'bob', isAdmin: false };
    const seen: any[] = await svc.getServers(undefined, { actor: bob });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBeNull();
    await expect(svc.updateServer(global.id, { enabled: false }, bob))
      .rejects.toThrow(/not found/);
    await expect(svc.deleteServer(global.id, bob))
      .rejects.toThrow(/not found/);
    const admin = { userId: 'root', isAdmin: true };
    const toggled: any = await svc.updateServer(
      global.id, { enabled: false }, admin,
    );
    expect(toggled.enabled).toBe(false);
  });
});
