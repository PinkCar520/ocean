import { z } from 'zod';
import { Checkpoints, changeWithCheckpoint } from '../utils/checkpoints.js';
import { SecurityEngine } from '../utils/security.js';
import { PermissionPolicy } from '../utils/permission-policy.js';
import type { ToolContext } from '../host.js';
export function createCheckpointTool() {
  return {
    description: 'List tracked file checkpoints, inspect before/current content, or safely roll back a checkpoint. Shell and remote effects are not tracked.',
    inputSchema: z.object({ action: z.enum(['list', 'diff', 'rollback', 'delete']), id: z.string().optional(), path: z.string().optional() }),
    async execute(input: { action: string; id?: string; path?: string }, context: ToolContext) {
      const store = new Checkpoints(context);
      const policy = new PermissionPolicy(context.cwd, undefined, {
        sessionId: context.sessionId, mode: context.getPermissionMode ?? context.permissionMode, autoPolicies: context.getAutoPolicies ?? context.autoPolicies,
        settings: context.commandPermissionSettings, sources: context.permissionSources,
        additionalDirectories: context.commandAdditionalDirectories,
      });
      const security = new SecurityEngine(context.cwd, context.getAdditionalWorkingRoots?.() ?? context.additionalWorkingRoots);
      const action = (tool: 'file_read' | 'file_write', target: string) =>
        context.evaluateCheckpointPath?.(tool, target) ?? policy.evaluate(tool, { path: target });
      if (input.action === 'list') return { data: (await store.list()).filter(record => record.files.every(file => action('file_read', file.path) === 'allow')).map(({ id, status, runId, toolCallId, files }) => ({ id, status, runId, toolCallId, files: files.map((file) => file.path) })) };
      if (input.action === 'delete' && input.path) {
        const target = await security.resolveWorkspacePath(input.path);
        if ([input.path, target].some(file => action('file_write', file) === 'deny')) throw new Error('Permission policy denied file deletion');
        return { data: { checkpointId: await changeWithCheckpoint(context, [{ path: target, content: null }]) } };
      }
      if (!input.id) throw new Error('Checkpoint id required');
      const checkpoint = await store.get(input.id);
      for (const file of checkpoint.files) {
        if (input.action === 'diff') {
          await security.resolveReadablePath(file.path);
          if (action('file_read', file.path) !== 'allow') throw new Error('Permission policy denied checkpoint content access');
        } else if (action('file_write', file.path) === 'deny') throw new Error('Permission policy denied checkpoint access');
      }
      if (input.action === 'diff') return { data: await store.diff(input.id) };
      if (input.action !== 'rollback') throw new Error('Invalid checkpoint action');
      await store.rollback(input.id);
      return { data: { id: input.id, status: 'rolled_back' } };
    },
  };
}
