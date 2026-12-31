import { executeTool } from '@ocean/local-tools/tools/base.js';
import * as path from 'node:path';
import { createFileReadTool, createNotebookReadTool, createFileWriteTool, createFileEditTool, createFilePatchTool } from '@ocean/local-tools/tools/core-tools.js';
import { createLspTool } from './lsp.js';
import { createNotebookEditTool } from '@ocean/local-tools/tools/notebook-edit.js';
import { createPreviewTool } from '@ocean/local-tools/tools/preview.js';
import { NotebookSnapshots } from '@ocean/local-tools/utils/notebook-snapshots.js';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { workspaceHostMethodSchema, workspaceSnapshotSchema, type WorkspaceHostMethod } from '@ocean/contracts';

function isWithinRoot(rootPath: string, targetPath: string): boolean {
  const relative = path.relative(path.resolve(rootPath), path.resolve(targetPath));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

/** Notebook state shared by RPC calls and scoped to the remote conversation. */
export function createNotebookRpc(workspace?: string, hostId?: string) {
  const snapshots = new NotebookSnapshots();
  const read = createFileReadTool(snapshots);
  const notebookRead = createNotebookReadTool(snapshots);
  const edit = createNotebookEditTool(snapshots);
  const write = createFileWriteTool();
  const fileEdit = createFileEditTool();
  const patch = createFilePatchTool();
  const lsp = createLspTool();
  const preview = createPreviewTool();
  return async (method: WorkspaceHostMethod, params: Record<string, unknown>, userId: string, toolCallId?: string) => {
    if (!workspaceHostMethodSchema.safeParse(method).success) throw new Error('Method is unavailable on Workspace Host.');
    if (typeof params.sessionId !== 'string' || !params.sessionId) throw new Error('Device RPC requires a session.');
    if (method !== 'preview' && typeof params.path !== 'string') throw new Error('File path is required.');
    if ((method === 'NotebookRead' || method === 'NotebookEdit') && path.extname(params.path as string).toLowerCase() !== '.ipynb') throw new Error('Notebook path must end in .ipynb.');
    const { sessionId, ...input } = params;
    const isRead = method === 'file_read' || method === 'NotebookRead' || method === 'lsp'
      || (method === 'preview' && params.action === 'status');
    let activeWorkspace: string;
    if (hostId) {
      const parsed = workspaceSnapshotSchema.safeParse(params.workspaceSnapshot);
      if (!parsed.success) throw new Error('Device RPC requires a valid Session Workspace snapshot.');
      const snapshot = parsed.data;
      if (snapshot.hostId !== hostId) throw new Error('Session Workspace is assigned to a different Host.');
      if (snapshot.platform !== process.platform) throw new Error('Session Workspace platform does not match this Host.');
      const cwdRoot = snapshot.roots.find(root => root.id === snapshot.cwd.rootId);
      if (!cwdRoot) throw new Error('Session Workspace CWD root is unavailable.');
      const cwd = path.resolve(cwdRoot.path, snapshot.cwd.relativePath);
      if (method === 'preview') {
        if (!isRead && cwdRoot.access !== 'read_write') throw new Error('Session Workspace root is read-only.');
        activeWorkspace = cwd;
        delete input.workspaceSnapshot;
      } else {
      const requestedPath = path.isAbsolute(params.path as string) ? path.resolve(params.path as string) : path.resolve(cwd, params.path as string);
      const root = snapshot.roots
        .filter(candidate => isWithinRoot(candidate.path, requestedPath))
        .sort((left, right) =>
          path.resolve(right.path).length - path.resolve(left.path).length ||
          Number(left.access !== 'read_only') - Number(right.access !== 'read_only'),
        )[0];
      if (!root) throw new Error('File path is outside the Session Workspace roots.');
      if (!isRead && root.access !== 'read_write') throw new Error('Session Workspace root is read-only.');
      activeWorkspace = root.path;
      input.path = path.relative(root.path, requestedPath) || '.';
      delete input.workspaceSnapshot;
      }
    } else {
      if (!workspace) throw new Error('Device RPC requires an authenticated Workspace Host.');
      activeWorkspace = workspace;
      delete input.workspaceSnapshot;
    }
    const { action, source } = new PermissionPolicy(activeWorkspace).evaluateDecision(method, input);
    if (source === 'invalid') throw new Error('Local permission settings are invalid or unsafe; check the workspace and user settings.');
    if (action === 'deny' || (isRead && action !== 'allow')) throw new Error('Local permission policy denied this device operation.');
    const context = { cwd: activeWorkspace, userId, sessionId, toolCallId };
    const registry = { file_read: read, NotebookRead: notebookRead, file_write: write, file_edit: fileEdit, file_patch: patch, NotebookEdit: edit, lsp, preview };
    const result = await executeTool(registry[method], input, context);
    if (result.errorCode === 'validation') throw new Error(`Invalid ${method.replace('_', ' ')}: ${result.error}`);
    if (result.error) throw new Error(result.error);
    return result.data;
  };
}
