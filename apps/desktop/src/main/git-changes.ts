import { execFile } from 'node:child_process'
import { lstatSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  gitChangesSnapshot, gitRevertCommands, parseGitStatusV2,
  type GitChangeGroup, type GitChangesScope, type GitChangesSnapshot,
  type GitRunnerFn
} from '@ocean/contracts'
import {
  assertUserActionAllowed, TerminalFileError, type PermissionMode
} from './terminal-file'

/**
 * Changes tab live git surface (docs/specs/workspace-panels.md):
 * Working tree / branch snapshots and single-file revert for the
 * bound local workspace. The user's own click drives revert;
 * manual tier requires the UI confirmation flag, same as file
 * saves. Git runs via execFile argument arrays, paths are proven
 * inside the workspace before any write.
 */

function gitRunner(root: string): GitRunnerFn {
  return (args) => new Promise((resolvePromise) => {
    execFile('git', ['-C', root, '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', ...args], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    }, (error, stdout, stderr) => {
      const code = error
        && typeof (error as { code?: unknown }).code === 'number'
        ? (error as { code: number }).code
        : error ? 1 : 0
      resolvePromise({
        code,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? '')
      })
    })
  })
}

function workspaceRoot(workspace: string): string {
  let root: string
  try {
    root = realpathSync(workspace)
  } catch {
    throw new TerminalFileError(
      'WORKSPACE_NOT_FOUND', `Workspace not found: ${workspace}`)
  }
  if (!statSync(root).isDirectory()) {
    throw new TerminalFileError(
      'WORKSPACE_NOT_FOUND', `Workspace is not a directory: ${workspace}`)
  }
  return root
}

export async function localGitChanges(
  workspace: string,
  scope: GitChangesScope
): Promise<GitChangesSnapshot> {
  const root = workspaceRoot(workspace)
  const snapshot = await gitChangesSnapshot(gitRunner(root), {
    scope,
    statUntracked: async (path) => {
      try {
        const stat = lstatSync(join(root, path))
        return { sizeBytes: stat.size, symlink: stat.isSymbolicLink() }
      } catch {
        return null
      }
    }
  })
  // Size/type for every file, not only untracked.
  for (const file of snapshot.files) {
    if (file.sizeBytes !== undefined) continue
    try {
      const stat = lstatSync(join(root, file.path))
      file.sizeBytes = stat.size
      if (stat.isSymbolicLink() && file.kind === 'file') {
        file.kind = 'symlink'
      }
    } catch { /* deleted file: no size to state */ }
  }
  return snapshot
}

function assertSafeRelPath(path: string): void {
  if (!path || path.length > 4096 || path.includes('\0')
    || isAbsolute(path) || path.split(/[\\/]/).includes('..')) {
    throw new TerminalFileError('INVALID_PATH', `Invalid path: ${path}`)
  }
}

/**
 * Revert one file in one group. The current status is re-read and
 * must still contain the file in that group, so a stale UI cannot
 * revert a different change than the one confirmed. Untracked
 * revert deletes exactly that file (never a directory).
 */
export async function revertLocalGitChange(request: {
  workspace: string
  path: string
  previousPath?: string
  group: GitChangeGroup
  permissionMode: PermissionMode
  confirmed?: boolean
}): Promise<{ path: string; group: GitChangeGroup }> {
  assertUserActionAllowed(
    request.permissionMode, request.confirmed, 'Reverting a change')
  assertSafeRelPath(request.path)
  if (request.previousPath) assertSafeRelPath(request.previousPath)
  if (request.group === 'branch' || request.group === 'conflicted') {
    throw new TerminalFileError(
      'REVERT_UNAVAILABLE',
      `Changes in the ${request.group} group cannot be reverted here.`)
  }
  const root = workspaceRoot(request.workspace)
  const run = gitRunner(root)
  const status = await run(
    ['status', '--porcelain=v2', '-z', '--untracked-files=all'])
  if (status.code !== 0) {
    throw new TerminalFileError(
      'GIT_FAILED', `git status failed: ${status.stderr.trim()}`)
  }
  const prefixResult = await run(['rev-parse', '--show-prefix'])
  const prefix = prefixResult.code === 0
    ? prefixResult.stdout.trim() : ''
  const entry = parseGitStatusV2(status.stdout)
    .find((candidate) => candidate.path === prefix + request.path)
  const inGroup = entry && !entry.conflicted && (
    (request.group === 'untracked' && entry.untracked)
    || (request.group === 'staged' && !entry.untracked && entry.x !== '.')
    || (request.group === 'unstaged' && !entry.untracked && entry.y !== '.'))
  if (!inGroup) {
    throw new TerminalFileError(
      'CHANGE_GONE',
      `This change no longer exists in the ${request.group} group: ${request.path}`)
  }
  // previousPath must be the rename source git itself reports;
  // anything else would revert a second, unconfirmed file.
  const reportedPrevious = entry?.previousPath
  if (request.previousPath
    && request.previousPath !== reportedPrevious
    && prefix + request.previousPath !== reportedPrevious) {
    throw new TerminalFileError(
      'CHANGE_GONE',
      `Rename source no longer matches: ${request.path}`)
  }
  if (request.group === 'untracked') {
    const target = resolve(root, request.path)
    const rel = relative(root, target)
    if (!rel || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new TerminalFileError(
        'PATH_OUTSIDE_WORKSPACE', `Path escapes the workspace: ${request.path}`)
    }
    const stat = lstatSync(target)
    if (stat.isDirectory()) {
      throw new TerminalFileError(
        'REVERT_UNAVAILABLE',
        `Refusing to delete a directory: ${request.path}`)
    }
    unlinkSync(target)
    return { path: request.path, group: request.group }
  }
  const head = await run(['rev-parse', '--verify', '--quiet', 'HEAD'])
  if (request.group === 'staged' && head.code !== 0) {
    // Empty repository: no HEAD to restore from; removing the
    // staged new file is the revert.
    const result = await run(['rm', '-f', '--', request.path])
    if (result.code !== 0) {
      throw new TerminalFileError(
        'GIT_FAILED', `git rm failed: ${result.stderr.trim()}`)
    }
    return { path: request.path, group: request.group }
  }
  const previousArg = reportedPrevious
    ? (reportedPrevious.startsWith(prefix)
      ? reportedPrevious.slice(prefix.length)
      : `:(top)${reportedPrevious}`)
    : undefined
  for (const args of gitRevertCommands(
    request.group, request.path, previousArg)) {
    const result = await run(args)
    if (result.code !== 0) {
      throw new TerminalFileError(
        'GIT_FAILED',
        `git ${args[0]} failed: ${result.stderr.trim() || result.stdout.trim()}`)
    }
  }
  return { path: request.path, group: request.group }
}
