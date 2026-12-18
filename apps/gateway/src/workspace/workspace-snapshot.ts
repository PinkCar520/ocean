import { workspaceSnapshotSchema, type WorkspaceSnapshot } from '@ocean/contracts';

/**
 * Device RPC authorization/routing snapshot, derived on demand from the
 * Workspace record bound via Session.workspaceId. Sessions no longer store
 * a snapshot copy: the Workspace row is the single source of truth, and its
 * revision is what dispatch-time staleness checks compare against.
 */
export interface WorkspaceRecordLike {
  id: string;
  userId: string;
  name: string;
  hostId: string;
  platform: string;
  roots: unknown;
  cwd: unknown;
  worktree: unknown;
  revision: number;
  status: string;
}

/** Prisma select fragment: load a session together with its bound Workspace. */
export const sessionWorkspaceSelect = {
  workspaceId: true,
  workspace: {
    select: {
      id: true,
      userId: true,
      name: true,
      hostId: true,
      platform: true,
      roots: true,
      cwd: true,
      worktree: true,
      revision: true,
      status: true,
    },
  },
} as const;

/** Build the wire snapshot shape from a Workspace record; null if invalid/archived. */
export function deriveWorkspaceSnapshot(
  workspace: WorkspaceRecordLike | null | undefined,
): WorkspaceSnapshot | null {
  if (!workspace || workspace.status !== 'active') return null;
  const parsed = workspaceSnapshotSchema.safeParse({
    schemaVersion: 1,
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
    name: workspace.name,
    hostId: workspace.hostId,
    platform: workspace.platform,
    roots: workspace.roots,
    cwd: workspace.cwd,
    worktree: workspace.worktree,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Snapshot for a session's bound Workspace. Fails closed (null) when the
 * session is unbound, the FK and relation disagree, the Workspace belongs
 * to someone other than `ownerId`, or the record is archived/invalid.
 */
export function snapshotFromSession(
  session: { workspaceId?: string | null; workspace?: WorkspaceRecordLike | null } | null | undefined,
  ownerId: string,
): WorkspaceSnapshot | null {
  if (!session?.workspaceId || !session.workspace) return null;
  if (session.workspace.id !== session.workspaceId) return null;
  if (session.workspace.userId !== ownerId) return null;
  return deriveWorkspaceSnapshot(session.workspace);
}
