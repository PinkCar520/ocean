import { RpcGateway } from './rpc.gateway';

describe('RpcGateway authentication and response binding', () => {
  const orchestrator = { syncPlan: jest.fn(), updateTaskProgress: jest.fn() };
  const apiKeys = { findUserByApiKey: jest.fn() };
  const workspaceHosts = {
    authenticate: jest.fn(), isActive: jest.fn(),
    markOnline: jest.fn(), markOffline: jest.fn(),
  };
  const jwt = { verify: jest.fn() };
  const prisma = { user: { findFirst: jest.fn() }, session: { findFirst: jest.fn() } };
  const socket = (id: string, query: any, token?: string) => ({
    id, connected: true, handshake: { query, auth: { token }, headers: {} }, data: {}, disconnect: jest.fn(), emit: jest.fn(),
  });
  let gateway: RpcGateway;
  beforeEach(() => {
    jest.resetAllMocks();
    gateway = new RpcGateway(orchestrator as never, apiKeys as never, jwt as never, prisma as never, workspaceHosts as never);
  });

  it('rejects anonymous, mismatched and foreign-session clients', async () => {
    jwt.verify.mockImplementation(() => { throw new Error('bad token'); });
    const anonymous = socket('anonymous', { userId: 'alice' });
    await gateway.handleConnection(anonymous as never);
    expect(anonymous.disconnect).toHaveBeenCalled();
    apiKeys.findUserByApiKey.mockResolvedValue({ userId: 'db-a', workId: 'alice' });
    const impostor = socket('impostor', { userId: 'bob' }, 'ocean_sk_valid');
    await gateway.handleConnection(impostor as never);
    expect(impostor.disconnect).toHaveBeenCalled();
    prisma.session.findFirst.mockResolvedValue(null);
    const foreign = socket('web', { sessionId: 's-b' }, 'ocean_sk_valid');
    await gateway.handleConnection(foreign as never);
    expect(prisma.session.findFirst).toHaveBeenCalledWith({ where: { id: 's-b', userId: 'db-a' }, select: { id: true } });
    expect(foreign.disconnect).toHaveBeenCalled();
    expect(gateway.getOnlineUsers()).toEqual([]);
  });

  it('accepts valid JWT/cookie web sessions only after ownership verification', async () => {
    jwt.verify.mockReturnValue({ sub: 'db-a', workId: 'alice' });
    prisma.user.findFirst.mockResolvedValue({ id: 'db-a', workId: 'alice' });
    prisma.session.findFirst.mockResolvedValue({ id: 's-a' });
    const web = socket('web', { sessionId: 's-a' });
    (web.handshake.headers as any).cookie = 'ocean_session=signed.jwt.token';
    await gateway.handleConnection(web as never);
    expect(jwt.verify).toHaveBeenCalledWith('signed.jwt.token');
    expect(web.disconnect).not.toHaveBeenCalled();
  });

  it('derives the CLI identity from the API key without trusting a local username', async () => {
    apiKeys.findUserByApiKey.mockResolvedValue({ userId: 'db-a', workId: 'alice' });
    const cli = socket('cli-a', { clientType: 'cli' }, 'ocean_sk_valid');
    await gateway.handleConnection(cli as never);
    expect(gateway.getOnlineUsers()).toEqual(['alice']);
    expect(cli.emit).toHaveBeenCalledWith('rpc_identity', { workId: 'alice' });
  });

  it('authenticates registered Workspace Hosts using their per-host credential', async () => {
    workspaceHosts.authenticate.mockResolvedValue({
      userId: 'db-a',
      workId: 'alice',
      hostId: 'host-a',
      platform: 'darwin',
      credentialHash: 'a'.repeat(64),
    });
    const host = {
      ...socket('host-a-socket', { clientType: 'cli' }),
      handshake: {
        query: { clientType: 'cli' },
        auth: { hostId: 'host-a', hostCredential: 'ocean_wh_secret' },
        headers: {},
      },
    };

    await gateway.handleConnection(host as never);

    expect(workspaceHosts.authenticate).toHaveBeenCalledWith('host-a', 'ocean_wh_secret');
    expect(host.disconnect).not.toHaveBeenCalled();
    expect(host.emit).toHaveBeenCalledWith('rpc_identity', { workId: 'alice', hostId: 'host-a' });
    expect(gateway.getOnlineHosts()).toEqual(['host-a']);
  });

  it('dispatches only to an active Host bound to the snapshot derived from the Session Workspace', async () => {
    const hostId = '00000000-0000-4000-8000-000000000002';
    const snapshot = {
      schemaVersion: 1,
      workspaceId: '00000000-0000-4000-8000-000000000001',
      workspaceRevision: 1,
      name: 'Workspace',
      hostId,
      platform: 'darwin',
      roots: [{
        id: '00000000-0000-4000-8000-000000000003',
        label: 'Root',
        path: '/workspace',
        role: 'primary',
        access: 'read_write',
      }],
      cwd: { rootId: '00000000-0000-4000-8000-000000000003', relativePath: '.' },
      worktree: { enabled: false },
    };
    const hostCredentialHash = 'a'.repeat(64);
    workspaceHosts.authenticate.mockResolvedValue({
      userId: 'db-a',
      workId: 'alice',
      hostId,
      platform: 'darwin',
      credentialHash: hostCredentialHash,
    });
    workspaceHosts.isActive.mockResolvedValue(true);
    const workspaceRecord = {
      id: snapshot.workspaceId, userId: 'db-a', name: snapshot.name, hostId: snapshot.hostId,
      platform: snapshot.platform, roots: snapshot.roots, cwd: snapshot.cwd,
      worktree: snapshot.worktree, revision: snapshot.workspaceRevision, status: 'active',
    };
    const boundSession = { userId: 'db-a', workspaceId: snapshot.workspaceId, workspace: workspaceRecord };
    prisma.session.findFirst.mockResolvedValue(boundSession);
    const host = {
      ...socket('host-a-socket', { clientType: 'cli' }),
      handshake: {
        query: { clientType: 'cli' },
        auth: { hostId, hostCredential: 'ocean_wh_secret' },
        headers: {},
      },
    };
    await gateway.handleConnection(host as never);
    const emit = jest.fn();
    (gateway as any).server = { to: jest.fn().mockReturnValue({ emit }) };

    // Reject legacy methods at the actual Gateway dispatch boundary, not
    // merely after the request reaches the Desktop utility process.
    for (const method of ['bash', 'powershell', 'local_file_edit', 'read_file', ['file_read']]) {
      await expect(gateway.sendToHost(hostId, method as string, {
        sessionId: 'session-a', workspaceSnapshot: snapshot,
      })).rejects.toThrow('Method is unavailable');
    }
    expect(emit).not.toHaveBeenCalled();

    const pending = gateway.sendWorkspaceTool('alice', 'session-a', 'file_read', { path: 'README.md' });
    await new Promise(resolve => setImmediate(resolve));
    const request = emit.mock.calls[0][1];
    expect(prisma.session.findFirst).toHaveBeenCalledWith({
      where: { id: 'session-a', user: { workId: 'alice' } },
      select: {
        userId: true,
        workspaceId: true,
        workspace: {
          select: {
            id: true, userId: true, name: true, hostId: true, platform: true,
            roots: true, cwd: true, worktree: true, revision: true, status: true,
          },
        },
      },
    });
    expect(request).toMatchObject({
      method: 'file_read',
      params: { path: 'README.md', sessionId: 'session-a', workspaceSnapshot: snapshot },
    });
    gateway.handleRpcResponse(host as never, { id: request.id, result: 'contents' } as never);
    await expect(pending).resolves.toBe('contents');

    prisma.session.findFirst.mockResolvedValue({
      ...boundSession,
      workspace: { ...workspaceRecord, hostId: '00000000-0000-4000-8000-000000000005' },
    });
    await expect(gateway.sendToHost(hostId, 'file_read', {
      path: 'src/index.ts',
      sessionId: 'session-a',
      workspaceSnapshot: snapshot,
    })).rejects.toThrow('does not match');
    expect(emit).toHaveBeenCalledTimes(1);

    workspaceHosts.isActive.mockResolvedValue(false);
    await expect(gateway.sendToHost(hostId, 'file_read', {
      path: 'src/index.ts',
      sessionId: 'session-a',
      workspaceSnapshot: snapshot,
    })).rejects.toThrow('no longer authorized');
  });

  it('accepts an RPC response only from the socket that received its request', async () => {
    apiKeys.findUserByApiKey.mockResolvedValue({ userId: 'db-a', workId: 'alice' });
    const cli = socket('cli-a', { userId: 'alice' }, 'ocean_sk_valid');
    await gateway.handleConnection(cli as never);
    const emit = jest.fn();
    (gateway as any).server = { to: jest.fn().mockReturnValue({ emit }) };
    const pending = gateway.sendToCli('alice', 'read_file', { path: 'a' });
    const request = emit.mock.calls[0][1];
    const attacker = socket('other', {}, 'ocean_sk_valid');
    (attacker.data as any).rpcPrincipal = { role: 'cli' };
    gateway.handleRpcResponse(attacker as never, { id: request.id, result: 'forged' } as never);
    gateway.handleRpcResponse(cli as never, { id: request.id, result: 'real' } as never);
    await expect(pending).resolves.toBe('real');
  });

  it('checks ownership of notebook sessions before dispatching to a CLI', async () => {
    apiKeys.findUserByApiKey.mockResolvedValue({ userId: 'db-a', workId: 'alice' });
    const cli = socket('cli-a', { clientType: 'cli' }, 'ocean_sk_valid');
    await gateway.handleConnection(cli as never);
    const emit = jest.fn();
    (gateway as any).server = { to: jest.fn().mockReturnValue({ emit }) };
    prisma.session.findFirst.mockResolvedValue(null);
    await expect(gateway.sendToCli('alice', 'NotebookEdit', { sessionId: 'foreign' })).rejects.toThrow('session access denied');
    expect(emit).not.toHaveBeenCalled();
  });

  it('rejects pending requests on disconnect and blocks updates to foreign sessions', async () => {
    apiKeys.findUserByApiKey.mockResolvedValue({ userId: 'db-a', workId: 'alice' });
    const cli = socket('cli-a', { userId: 'alice' }, 'ocean_sk_valid');
    await gateway.handleConnection(cli as never);
    prisma.session.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 's-a' });
    await gateway.handlePlanSync(cli as never, { sessionId: 's-b', mode: 'manual', tasks: [] });
    expect(orchestrator.syncPlan).not.toHaveBeenCalled();
    await gateway.handlePlanSync(cli as never, { sessionId: 's-a', mode: 'manual', tasks: [] });
    expect(orchestrator.syncPlan).toHaveBeenCalledWith('s-a', []);
    (gateway as any).server = { to: jest.fn().mockReturnValue({ emit: jest.fn() }) };
    const pending = gateway.sendToCli('alice', 'read_file', {});
    gateway.handleDisconnect(cli as never);
    await expect(pending).rejects.toThrow('CLI disconnected');
  });
});
