import { describe, expect, it } from 'vitest';

import {
  workspaceBindingBranchSchema,
  workspaceBindingRequestSchema,
  workspaceBindingSchema,
  workspaceConfigurationSchema,
  workspaceHostMethodSchema,
  workspaceRecordSchema,
  workspaceSnapshotSchema,
} from './workspace.js';

const snapshot = {
  name: 'Ocean Workspace',
  schemaVersion: 1 as const,
  workspaceId: '00000000-0000-4000-8000-000000000001',
  workspaceRevision: 1,
  hostId: '00000000-0000-4000-8000-000000000002',
  platform: 'darwin' as const,
  roots: [
    {
      id: '00000000-0000-4000-8000-000000000003',
      label: 'Ocean',
      path: '/Users/example/Ocean',
      role: 'primary' as const,
      access: 'read_write' as const,
    },
    {
      id: '00000000-0000-4000-8000-000000000004',
      label: 'Shared docs',
      path: '/Users/example/Documents',
      role: 'additional' as const,
      access: 'read_only' as const,
    },
  ],
  cwd: {
    rootId: '00000000-0000-4000-8000-000000000003',
    relativePath: 'packages/contracts',
  },
  worktree: { enabled: false },
};

describe('workspace snapshot contract', () => {
  it('accepts a reusable Workspace configuration', () => {
    const { name, hostId, platform, roots, cwd, worktree } = snapshot;

    expect(
      workspaceConfigurationSchema.parse({
        name,
        hostId,
        platform,
        roots,
        cwd,
        worktree,
      }),
    ).toEqual({ name, hostId, platform, roots, cwd, worktree });
  });

  it('accepts persisted Workspace records and ignores server timestamps', () => {
    const { workspaceId, workspaceRevision, schemaVersion, ...configuration } =
      snapshot;
    const record = {
      ...configuration,
      id: workspaceId,
      revision: workspaceRevision,
      status: 'active',
      createdAt: '2026-11-19T00:00:00.000Z',
      updatedAt: '2026-11-19T00:00:00.000Z',
    };

    expect(workspaceRecordSchema.parse(record)).toEqual({
      ...configuration,
      id: workspaceId,
      revision: workspaceRevision,
      status: 'active',
    });
  });

  it('accepts a multi-root Session snapshot with an in-root CWD', () => {
    expect(workspaceSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it('accepts Windows roots and a Windows-relative CWD', () => {
    const windowsSnapshot = {
      ...snapshot,
      platform: 'win32' as const,
      roots: snapshot.roots.map((root, index) => ({
        ...root,
        path: index === 0 ? 'C:\\Users\\example\\Ocean' : 'D:\\Shared',
      })),
      cwd: { ...snapshot.cwd, relativePath: 'packages\\contracts' },
    };

    expect(workspaceSnapshotSchema.parse(windowsSnapshot)).toEqual(
      windowsSnapshot,
    );
  });

  it('rejects a CWD outside all authorized roots', () => {
    const result = workspaceSnapshotSchema.safeParse({
      ...snapshot,
      cwd: { ...snapshot.cwd, rootId: '00000000-0000-4000-8000-000000000099' },
    });

    expect(result.success).toBe(false);
  });

  it('rejects traversal in a relative CWD', () => {
    const result = workspaceSnapshotSchema.safeParse({
      ...snapshot,
      cwd: { ...snapshot.cwd, relativePath: '../secrets' },
    });

    expect(result.success).toBe(false);
  });

  it('rejects an absolute path as a relative CWD', () => {
    const result = workspaceSnapshotSchema.safeParse({
      ...snapshot,
      cwd: { ...snapshot.cwd, relativePath: '/private/data' },
    });

    expect(result.success).toBe(false);
  });

  it('only allows a Worktree for the primary root', () => {
    const result = workspaceSnapshotSchema.safeParse({
      ...snapshot,
      worktree: {
        enabled: true,
        rootId: '00000000-0000-4000-8000-000000000004',
      },
    });

    expect(result.success).toBe(false);
  });

  it('requires write access on the primary root for a Worktree', () => {
    const result = workspaceSnapshotSchema.safeParse({
      ...snapshot,
      roots: snapshot.roots.map((root) =>
        root.role === 'primary' ? { ...root, access: 'read_only' } : root,
      ),
      worktree: {
        enabled: true,
        rootId: '00000000-0000-4000-8000-000000000003',
      },
    });

    expect(result.success).toBe(false);
  });
});

describe('restricted Workspace Host method profile', () => {
  it('keeps the existing file, notebook and language tooling methods', () => {
    for (const method of ['NotebookRead', 'NotebookEdit', 'file_read', 'file_write', 'file_edit', 'file_patch', 'lsp', 'preview']) {
      expect(workspaceHostMethodSchema.parse(method)).toBe(method);
    }
  });

  it('does not include legacy daemon commands or coerce invalid values', () => {
    for (const method of ['bash', 'powershell', 'local_file_edit', 'ls', 'create_local_project', ['file_read'], null]) {
      expect(workspaceHostMethodSchema.safeParse(method).success).toBe(false);
    }
  });
});

it('rejects retired notebook RPC methods rather than routing them through aliases', () => {
  for (const method of ['notebook_read', 'notebook_edit', 'local_notebook_read', 'local_notebook_edit']) {
    expect(workspaceHostMethodSchema.safeParse(method).success).toBe(false);
  }
});

describe('workspace binding contract (2.1)', () => {
  const boundAt = '2026-12-18T07:00:00.000Z';

  it('accepts a cloud binding with repository id, label and branch', () => {
    const binding = {
      environment: 'cloud',
      repositoryId: 'repo-1',
      label: 'ocean',
      branch: 'feat/workspace-binding-2-1',
      boundAt,
      branchVerified: true,
    };
    expect(workspaceBindingSchema.parse(binding)).toEqual(binding);
  });

  it('accepts a local binding marked branchVerified false', () => {
    const binding = {
      environment: 'local',
      workspaceId: 'ws-1',
      label: 'Ocean Workspace',
      branch: 'main',
      boundAt,
      branchVerified: false,
    };
    expect(workspaceBindingSchema.parse(binding)).toEqual(binding);
  });

  it('accepts a stale binding without target id or label', () => {
    const stale = {
      environment: 'cloud',
      branch: 'main',
      boundAt,
      stale: true,
    };
    expect(workspaceBindingSchema.parse(stale)).toEqual(stale);
  });

  it('rejects a non-stale binding without its target id', () => {
    expect(
      workspaceBindingSchema.safeParse({
        environment: 'cloud',
        label: 'ocean',
        branch: 'main',
        boundAt,
      }).success,
    ).toBe(false);
  });

  it('rejects a stale binding that still carries a target id', () => {
    expect(
      workspaceBindingSchema.safeParse({
        environment: 'local',
        workspaceId: 'ws-1',
        branch: 'main',
        boundAt,
        stale: true,
      }).success,
    ).toBe(false);
  });

  it('rejects environment/target mismatches and unknown keys (strict)', () => {
    expect(
      workspaceBindingSchema.safeParse({
        environment: 'cloud',
        workspaceId: 'ws-1',
        label: 'ocean',
        branch: 'main',
        boundAt,
      }).success,
    ).toBe(false);
    expect(
      workspaceBindingRequestSchema.safeParse({
        environment: 'local',
        repositoryId: 'repo-1',
      }).success,
    ).toBe(false);
    expect(
      workspaceBindingRequestSchema.safeParse({
        environment: 'cloud',
        repositoryId: 'repo-1',
        path: '/etc',
      }).success,
    ).toBe(false);
  });

  it('accepts binding requests with and without an explicit branch', () => {
    expect(
      workspaceBindingRequestSchema.parse({
        environment: 'cloud',
        repositoryId: 'repo-1',
      }),
    ).toEqual({ environment: 'cloud', repositoryId: 'repo-1' });
    expect(
      workspaceBindingRequestSchema.parse({
        environment: 'local',
        workspaceId: 'ws-1',
        branch: 'release/1.2',
      }),
    ).toEqual({
      environment: 'local',
      workspaceId: 'ws-1',
      branch: 'release/1.2',
    });
  });

  it('accepts host-reported branchVerified on local requests only', () => {
    expect(
      workspaceBindingRequestSchema.parse({
        environment: 'local',
        workspaceId: 'ws-1',
        branch: 'feat/x',
        branchVerified: true,
      }),
    ).toEqual({
      environment: 'local',
      workspaceId: 'ws-1',
      branch: 'feat/x',
      branchVerified: true,
    });
    expect(
      workspaceBindingRequestSchema.safeParse({
        environment: 'local',
        workspaceId: 'ws-1',
        branchVerified: 'yes',
      }).success,
    ).toBe(false);
    expect(
      workspaceBindingRequestSchema.safeParse({
        environment: 'cloud',
        repositoryId: 'repo-1',
        branchVerified: true,
      }).success,
    ).toBe(false);
  });

  it('validates branch names: charset, length, .. and leading / or -', () => {
    for (const branch of [
      'main',
      'feat/a-b_c.d',
      'release/1.2.3',
      'a'.repeat(255),
    ]) {
      expect(workspaceBindingBranchSchema.safeParse(branch).success).toBe(
        true,
      );
    }
    for (const branch of [
      '',
      'a'.repeat(256),
      'feat..x',
      '../main',
      '/main',
      '-main',
      'feat branch',
      'feat:main',
      'feat~1',
      '--upload-pack=touch',
    ]) {
      expect(workspaceBindingBranchSchema.safeParse(branch).success).toBe(
        false,
      );
    }
  });
});
