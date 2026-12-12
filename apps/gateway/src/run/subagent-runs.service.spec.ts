import { SubagentRunsService } from './subagent-runs.service';
describe('Subagent input boundary', () => {
  it('rejects malformed inherited tool selection before child creation', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      agentRun: {
        findUnique: jest.fn().mockResolvedValueOnce({ id: 'parent', userId: 'user', status: 'queued', metadata: { toolNames: 'echo' } }).mockResolvedValueOnce(null),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(),
      },
    };
    const service = new SubagentRunsService({} as never, {} as never);
    await expect(service.createInTransaction(tx as never, 'parent', 'user', {
      toolCallId: 'call', agent: 'fixture', prompt: 'test',
    })).rejects.toThrow('Invalid parent Run tool scope');
    expect(tx.agentRun.create).not.toHaveBeenCalled();
  });

  it('rejects unbounded or missing child identities before touching persistence', async () => {
    const service = new SubagentRunsService({} as any, {} as any);
    await expect(
      service.create('parent', 'user', {
        toolCallId: '',
        agent: 'a',
        prompt: 'p',
      }),
    ).rejects.toThrow();
    await expect(
      service.create('parent', 'user', {
        toolCallId: 'c',
        agent: 'a',
        prompt: 'x'.repeat(100001),
      }),
    ).rejects.toThrow();
  });
});
