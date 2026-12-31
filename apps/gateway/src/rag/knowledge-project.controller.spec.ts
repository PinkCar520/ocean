import { KnowledgeProjectController } from './knowledge-project.controller';

function controller() {
  const row: any = {
    id: 'p1',
    name: 'Ocean',
    pinned: false,
    archivedAt: null,
    worktreePath: null,
    worktreeBranch: null,
  };
  const prisma = {
    knowledgeProject: {
      findMany: jest.fn(async () => [row]),
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === row.id ? row : null,
      ),
      update: jest.fn(async ({ data }: any) => Object.assign(row, data)),
    },
  };
  return {
    row,
    prisma,
    ctrl: new KnowledgeProjectController(prisma as any, {} as any),
  };
}

describe('KnowledgeProjectController organisation', () => {
  it('renames, pins, archives, restores and records a permanent worktree', async () => {
    const { ctrl, row } = controller();
    await ctrl.update('p1', { name: ' Ocean Core ' });
    expect(row.name).toBe('Ocean Core');
    await ctrl.update('p1', { pinned: true });
    expect(row.pinned).toBe(true);
    await ctrl.update('p1', { archived: true });
    expect(row.archivedAt).toBeInstanceOf(Date);
    await ctrl.update('p1', { archived: false });
    expect(row.archivedAt).toBeNull();
    await ctrl.update('p1', {
      worktreePath: '/repo/.ocean/worktrees/ocean',
      worktreeBranch: 'ocean/ocean',
    });
    expect(row.worktreeBranch).toBe('ocean/ocean');
  });

  it('lists pinned projects first', async () => {
    const { ctrl, prisma } = controller();
    await ctrl.findAll();
    expect(prisma.knowledgeProject.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      }),
    );
  });

  it('rejects empty names, unknown projects and empty patches', async () => {
    const { ctrl } = controller();
    await expect(ctrl.update('p1', { name: '  ' })).rejects.toThrow(
      /must not be empty/,
    );
    await expect(ctrl.update('missing', { pinned: true })).rejects.toThrow(
      /not found/,
    );
    await expect(ctrl.update('p1', {})).rejects.toThrow(/No project fields/);
  });
});
