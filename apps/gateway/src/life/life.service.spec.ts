import { NotFoundException, ForbiddenException } from '@nestjs/common';
import { LifeService } from './life.service';

describe('LifeService (Phase 6 6e Life 投影)', () => {
  const space = {
    ensureLifeSpace: jest
      .fn()
      .mockResolvedValue({ id: 'life-u1', type: 'life' }),
    requireAccessibleSpace: jest
      .fn()
      .mockResolvedValue({ id: 'life-u1', type: 'life' }),
  };
  const spaceDeny = {
    ensureLifeSpace: jest
      .fn()
      .mockResolvedValue({ id: 'life-u1', type: 'life' }),
    requireAccessibleSpace: jest
      .fn()
      .mockRejectedValue(new ForbiddenException('denied')),
  };

  function create(overrides: any = {}) {
    const prisma = {
      lifeMemory: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'm1', content: 'note', tags: ['a'], spaceId: 'life-u1' },
          ]),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'm1', content: 'note', spaceId: 'life-u1' }),
        findFirst:
          overrides.memoryFindFirst ??
          jest.fn().mockResolvedValue({ id: 'm1' }),
        delete: jest.fn().mockResolvedValue({ id: 'm1' }),
        count: jest.fn().mockResolvedValue(0),
        update: jest.fn().mockResolvedValue({ id: 'm1', content: 'edited' }),
        deleteMany: jest.fn().mockResolvedValue({ count: 3 }),
      },
      space: {
        findUnique: jest.fn().mockResolvedValue({ id: 'life-u1', type: 'life' }),
      },
      membership: {
        findUnique: jest.fn().mockResolvedValue({ id: 'membership-1', status: 'active' }),
      },
      userPreference: {
        findUnique: jest.fn().mockResolvedValue({
          memoryEnabled: true,
          memorySensitiveTopicsEnabled: false,
        }),
        upsert: jest.fn().mockImplementation(
          async ({ create, update }: any) => ({ ...create, ...update }),
        ),
      },
      contextGrant: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'g1', toSpaceId: 'work' }]),
      },
      policySet: {
        findMany: jest.fn().mockResolvedValue([{ key: 'memory', rules: {} }]),
      },
      ...(overrides.prisma || {}),
    };
    const spaceSvc = overrides.space ?? space;
    return new LifeService(prisma as never, spaceSvc as never);
  }

  it('listMemories：限定本人 Life Space', async () => {
    const svc = create();
    const memories = await svc.listMemories('u1');
    expect(memories).toHaveLength(1);
    expect((svc as any).prisma.lifeMemory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: 'life-u1' } }),
    );
  });

  it('createMemory：落本人 Life Space + 默认 note', async () => {
    const svc = create({ memoryFindFirst: jest.fn().mockResolvedValue(null) });
    const memory = await svc.createMemory('u1', { content: '记住这个' });
    expect((svc as any).prisma.lifeMemory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ spaceId: 'life-u1', type: 'note' }),
      }),
    );
  });

  it('deleteMemory：跨 Space 记忆不可见（他人记忆删除 NotFound）', async () => {
    const svc = create({ memoryFindFirst: jest.fn().mockResolvedValue(null) });
    await expect(svc.deleteMemory('u1', 'other-mem')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('createMemory：敏感内容拒绝（400）', async () => {
    const svc = create({ memoryFindFirst: jest.fn().mockResolvedValue(null) });
    await expect(
      svc.createMemory('u1', { content: 'password: hunter2' }),
    ).rejects.toThrow(/sensitive|Refused/);
  });

  it('updateMemory/resetMemories/memorySettings：管理面', async () => {
    const svc = create();
    await expect(svc.updateMemory('u1', 'm1', { content: 'edited' }))
      .resolves.toMatchObject({ content: 'edited' });
    await expect(svc.resetMemories('u1')).resolves.toEqual({ deleted: 3 });
    await expect(svc.memorySettings('u1')).resolves.toEqual({
      memoryEnabled: true,
      memorySensitiveTopicsEnabled: false,
    });
    await expect(svc.setMemorySettings('u1', { memoryEnabled: false }))
      .resolves.toEqual({
        memoryEnabled: false,
        memorySensitiveTopicsEnabled: false,
      });
    await expect(svc.setMemorySettings('u1', {
      memorySensitiveTopicsEnabled: true,
    })).resolves.toEqual({
      memoryEnabled: true,
      memorySensitiveTopicsEnabled: true,
    });
  });

  it('paused：管理面列表/删除/重置可用，新建/编辑/批准拒绝', async () => {
    const svc = create({
      prisma: {
        userPreference: {
          findUnique: jest.fn().mockResolvedValue({
            memoryEnabled: false,
            memorySensitiveTopicsEnabled: false,
          }),
          upsert: jest.fn(),
        },
      },
    });
    await expect(svc.listMemories('u1')).resolves.toHaveLength(1);
    await expect(svc.deleteMemory('u1', 'm1')).resolves.toEqual({ deleted: true });
    await expect(svc.resetMemories('u1')).resolves.toEqual({ deleted: 3 });
    await expect(svc.createMemory('u1', { content: '新事实' }))
      .rejects.toThrow(/paused|turned off/);
    await expect(svc.updateMemory('u1', 'm1', { content: 'edited' }))
      .rejects.toThrow(/paused/);
    await expect(svc.approveMemory('u1', 'm1')).rejects.toThrow(/paused/);
  });

  it('privacyOverview：返回本空间授权与策略', async () => {
    const svc = create();
    const ov = await svc.privacyOverview('u1');
    expect(ov.grants).toHaveLength(1);
    expect(ov.policies).toHaveLength(1);
  });

  it('他人无法访问本人 Life Space（requireAccessibleSpace 拒绝）', async () => {
    const svc = create({ space: spaceDeny });
    await expect(svc.listMemories('u1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
