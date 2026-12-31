import { describe, expect, it } from 'vitest';
import {
  LOCAL_TOOL_NAMES,
  createBashTool,
  createCheckpointTool,
  createFileEditTool,
  createFilePatchTool,
  createFileReadTool,
  createFileWriteTool,
  createGitAgentTool,
  createGlobTool,
  createGrepTool,
  createNotebookEditTool,
  createNotebookReadTool,
  createPowerShellTool,
  createPreviewTool,
  createWorktreeTools,
  NotebookSnapshots,
} from './index.js';

/**
 * Import-level contract for hosts: the shared local tool surface is
 * enumerable and every factory constructs a tool definition without
 * executing it. Hosts add their own tools on top of this list.
 */
describe('local tool surface', () => {
  it('lists the shared local tools', () => {
    expect([...LOCAL_TOOL_NAMES]).toEqual([
      'checkpoint',
      'preview',
      'bash',
      'powershell',
      'file_read',
      'NotebookRead',
      'file_write',
      'file_edit',
      'file_patch',
      'NotebookEdit',
      'grep',
      'glob',
      'local_git',
      'EnterWorktree',
      'ExitWorktree',
    ]);
  });

  it('constructs every tool definition without executing', () => {
    const snapshots = new NotebookSnapshots();
    const tools: Record<string, any> = {
      checkpoint: createCheckpointTool(),
      preview: createPreviewTool(),
      bash: createBashTool(),
      powershell: createPowerShellTool(),
      file_read: createFileReadTool(snapshots),
      NotebookRead: createNotebookReadTool(snapshots),
      file_write: createFileWriteTool(),
      file_edit: createFileEditTool(),
      file_patch: createFilePatchTool(),
      NotebookEdit: createNotebookEditTool(snapshots),
      grep: createGrepTool(),
      glob: createGlobTool(),
      local_git: createGitAgentTool(process.cwd()),
      ...createWorktreeTools(process.cwd(), {
        load: async () => ({}),
        saveWorktree: async () => {},
      }),
    };
    expect(Object.keys(tools).sort()).toEqual([...LOCAL_TOOL_NAMES].sort());
    for (const name of LOCAL_TOOL_NAMES) {
      expect(typeof tools[name].execute, name).toBe('function');
      expect(tools[name].inputSchema, name).toBeDefined();
    }
  });
});
