import { OutboxService } from './outbox.service';

describe('OutboxService', () => {
  const prisma = {
    $queryRaw: jest.fn(),
    outboxEvent: { updateMany: jest.fn() },
  };
  const service = new OutboxService(prisma as never);

  beforeEach(() => jest.clearAllMocks());

  it('validates jobs claimed with a worker lease', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        id: 'outbox_1',
        topic: 'run.requested',
        payload: { version: 1, runId: 'run_1', userId: 'user_1' },
        attempts: 1,
        lockedAt: new Date('2026-09-14T04:30:00.000Z'),
      },
    ]);

    await expect(service.claimRunRequests('worker_1')).resolves.toEqual([
      {
        id: 'outbox_1',
        topic: 'run.requested',
        payload: { version: 1, runId: 'run_1', userId: 'user_1' },
        attempts: 1,
        lockedAt: '2026-09-14T04:30:00.000Z',
      },
    ]);
  });

  it('keeps valid traceparent separate from the strict business payload and ignores malformed context', async () => {
    const traceparent = '00-11111111111111111111111111111111-2222222222222222-01';
    const base = { id: 'outbox_1', topic: 'run.requested', payload: { version: 1, runId: 'run_1', userId: 'user_1' }, attempts: 1, lockedAt: new Date('2026-09-14T04:30:00.000Z') };
    prisma.$queryRaw.mockResolvedValue([{ ...base, traceparent }, { ...base, id: 'outbox_2', traceparent: 'invalid private context' }]);
    const jobs = await service.claimRunRequests('worker_1');
    expect(jobs[0].traceparent).toBe(traceparent);
    expect(jobs[0].payload).toEqual(base.payload);
    expect(jobs[1].traceparent).toBeUndefined();
    expect(jobs[1].payload).toEqual(base.payload);
  });

  it('only acknowledges a message held by the worker', async () => {
    prisma.outboxEvent.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.markProcessed('outbox_1', 'worker_1', 2)).resolves.toBe(
      true,
    );
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'outbox_1', status: 'pending', lockedBy: 'worker_1', attempts: 2 },
      }),
    );
  });

  it('releases failed messages for a delayed retry', async () => {
    prisma.outboxEvent.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.markFailed('outbox_1', 'worker_1', 'temporary failure', 5_000, 2),
    ).resolves.toBe(true);
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'outbox_1', status: 'pending', lockedBy: 'worker_1', attempts: 2 },
        data: expect.objectContaining({
          lastError: 'temporary failure',
          lockedAt: null,
          lockedBy: null,
        }),
      }),
    );
  });
});
