import assert from 'node:assert/strict'
import { test } from 'node:test'

// Import-only proof that Desktop can load the shared local tool layer and
// enumerate its surface. No tool is constructed or executed here; hosting
// lands in later batches. Requires the package build (workspace build
// order builds dependencies first).
test('desktop can import the shared local tool list without executing tools', async () => {
  const { LOCAL_TOOL_NAMES } = await import('@ocean/local-tools')
  assert.deepEqual([...LOCAL_TOOL_NAMES], [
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
    'ExitWorktree'
  ])
})
