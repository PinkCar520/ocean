import { deriveWorkspaceSnapshot, snapshotFromSession } from './workspace-snapshot';

describe('workspace snapshot derivation', () => {
  const workspace = {
    id: '00000000-0000-4000-8000-000000000001',
    userId: 'db-a',
    name: 'Test workspace',
    hostId: '00000000-0000-4000-8000-000000000002',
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
    revision: 3,
    status: 'active',
  };

  it('builds the snapshot shape from the Workspace record', () => {
    expect(deriveWorkspaceSnapshot(workspace)).toEqual({
      schemaVersion: 1,
      workspaceId: workspace.id,
      workspaceRevision: 3,
      name: workspace.name,
      hostId: workspace.hostId,
      platform: 'darwin',
      roots: workspace.roots,
      cwd: workspace.cwd,
      worktree: workspace.worktree,
    });
  });

  it('fails closed for archived, foreign, unbound or inconsistent bindings', () => {
    expect(deriveWorkspaceSnapshot({ ...workspace, status: 'archived' })).toBeNull();
    expect(deriveWorkspaceSnapshot({ ...workspace, roots: [] })).toBeNull();
    expect(snapshotFromSession({ workspaceId: workspace.id, workspace }, 'db-a')).not.toBeNull();
    expect(snapshotFromSession({ workspaceId: workspace.id, workspace }, 'db-b')).toBeNull();
    expect(snapshotFromSession({ workspaceId: null, workspace: null }, 'db-a')).toBeNull();
    expect(snapshotFromSession({ workspaceId: 'other', workspace }, 'db-a')).toBeNull();
    expect(snapshotFromSession(null, 'db-a')).toBeNull();
  });
});
