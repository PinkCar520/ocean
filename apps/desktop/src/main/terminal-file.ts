import { spawn, type ChildProcess } from 'node:child_process'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, statSync,
  unlinkSync, writeFileSync, chmodSync, type Stats
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * User-facing terminal/file surface for Desktop local sessions (A7).
 *
 * No PTY dependency exists in the repo, so the terminal is a real
 * persistent shell process over pipes (child_process streaming stdin/
 * stdout/stderr) — commands, cwd changes and environment persist across
 * lines, but there is no TTY: full-screen TUIs, job control and window
 * resize do not work. That limitation is stated in the UI copy.
 *
 * Permission tiers mirror the agent surface: a user-initiated terminal
 * start or file save is the user's own action (not an agent tool call,
 * so no classifier), but in `manual` mode the main process requires an
 * explicit confirmation flag from the UI before it proceeds; `auto` and
 * `bypass` proceed directly. File access is confined to the bound
 * workspace: lexical traversal and symlink escapes are both rejected.
 */

export type PermissionMode = 'manual' | 'auto' | 'bypass'

export const MAX_FILE_BYTES = 512 * 1024
/** Image preview payload cap; larger images report truncated, no dataUrl. */
export const MAX_IMAGE_PREVIEW_BYTES = 8 * 1024 * 1024
export const MAX_DIR_ENTRIES = 500

/**
 * System entries the Files surface never shows (DESIGN.md Files):
 * OS-generated metadata and VCS internals, not user work. Dot files
 * (.gitignore/.env/.github) are project config and stay visible;
 * the renderer owns that toggle, this filter is the hard floor and
 * matches the cloud bound-workspace reader.
 */
const SYSTEM_ENTRY_NAMES = new Set([
  '.ds_store', 'thumbs.db', 'ehthumbs.db', 'desktop.ini',
  '.spotlight-v100', '.trashes', '.fseventsd', '.appledouble',
  '.apdisk', '.documentrevisions-v100', '.temporaryitems',
  '$recycle.bin', 'system volume information',
  '.git', '.hg', '.svn'
])

export function isSystemWorkspaceEntryName(name: string): boolean {
  const lower = name.toLowerCase()
  return SYSTEM_ENTRY_NAMES.has(lower)
    || lower.startsWith('._')
    || lower.startsWith('.ocean-save-')
}

const IMAGE_MEDIA_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  tif: 'image/tiff', tiff: 'image/tiff'
}

export function imageMediaType(name: string): string | undefined {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return undefined
  return IMAGE_MEDIA_TYPES[name.slice(dot + 1).toLowerCase()]
}
export const MAX_TERMINALS = 4

export class TerminalFileError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'TerminalFileError'
  }
}

/** Manual tier: the UI must have shown an explicit confirmation. */
export function assertUserActionAllowed(
  mode: PermissionMode, confirmed: boolean | undefined, action: string
): void {
  if (mode === 'manual' && confirmed !== true) {
    throw new TerminalFileError(
      'CONFIRMATION_REQUIRED',
      `${action} requires confirmation in manual permission mode.`
    )
  }
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/**
 * Resolve a workspace-relative path to an absolute path proven inside
 * the workspace. Rejects absolute paths, `..` traversal and symlinks
 * whose real target leaves the workspace. The target must exist.
 */
export function resolveWorkspacePath(workspace: string, relPath: string): string {
  if (typeof relPath !== 'string' || relPath.includes('\0') || isAbsolute(relPath)) {
    throw new TerminalFileError('INVALID_PATH', `Invalid workspace path: ${relPath}`)
  }
  let root: string
  try {
    root = realpathSync(workspace)
  } catch {
    throw new TerminalFileError('WORKSPACE_NOT_FOUND', `Workspace not found: ${workspace}`)
  }
  if (!statSync(root).isDirectory()) {
    throw new TerminalFileError('WORKSPACE_NOT_FOUND', `Workspace is not a directory: ${workspace}`)
  }
  const lexical = resolve(root, relPath)
  if (!isWithin(root, lexical)) {
    throw new TerminalFileError('PATH_OUTSIDE_WORKSPACE', `Path escapes the workspace: ${relPath}`)
  }
  let real: string
  try {
    real = realpathSync(lexical)
  } catch {
    throw new TerminalFileError('PATH_NOT_FOUND', `Path not found: ${relPath}`)
  }
  if (!isWithin(root, real)) {
    throw new TerminalFileError('PATH_OUTSIDE_WORKSPACE', `Path escapes the workspace: ${relPath}`)
  }
  return real
}

export interface WorkspaceEntry {
  name: string
  /** Workspace-relative path, forward slashes. */
  path: string
  kind: 'directory' | 'file' | 'symlink' | 'other'
  sizeBytes?: number
  mtimeMs?: number
}

export interface WorkspaceDirListing {
  path: string
  entries: WorkspaceEntry[]
  truncated: boolean
}

export function listWorkspaceDir(workspace: string, relPath: string): WorkspaceDirListing {
  const dir = resolveWorkspacePath(workspace, relPath)
  if (!statSync(dir).isDirectory()) {
    throw new TerminalFileError('NOT_A_DIRECTORY', `Not a directory: ${relPath}`)
  }
  const names = readdirSync(dir)
    .filter((name) => !isSystemWorkspaceEntryName(name))
  const entries: WorkspaceEntry[] = []
  for (const name of names.slice(0, MAX_DIR_ENTRIES)) {
    const childRel = relPath ? `${relPath.replace(/\/$/, '')}/${name}` : name
    try {
      const stat = lstatSync(join(dir, name))
      const kind = stat.isSymbolicLink() ? 'symlink'
        : stat.isDirectory() ? 'directory'
        : stat.isFile() ? 'file' : 'other'
      entries.push({
        name, path: childRel, kind,
        ...(kind === 'file' ? { sizeBytes: stat.size, mtimeMs: stat.mtimeMs } : {})
      })
    } catch {
      entries.push({ name, path: childRel, kind: 'other' })
    }
  }
  entries.sort((a, b) =>
    (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1)
    || a.name.localeCompare(b.name, undefined, {
      numeric: true, sensitivity: 'base'
    })
    || a.name.localeCompare(b.name))
  return { path: relPath, entries, truncated: names.length > MAX_DIR_ENTRIES }
}

export interface WorkspaceFileContent {
  path: string
  content: string
  binary: boolean
  sizeBytes: number
  mtimeMs: number
  truncated: boolean
  /** Image preview payload when previewable within the cap. */
  dataUrl?: string
  mediaType?: string
}

/** Open once and operate on the descriptor, so the checked file is the
 * file read (no stat-then-read race; O_NOFOLLOW where available). */
function openWorkspaceFile(file: string, relPath: string): { fd: number; stat: Stats } {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) {
      throw new TerminalFileError('NOT_A_FILE', `Not a file: ${relPath}`)
    }
    return { fd, stat }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

export function readWorkspaceFile(workspace: string, relPath: string): WorkspaceFileContent {
  const file = resolveWorkspacePath(workspace, relPath)
  const { fd, stat } = openWorkspaceFile(file, relPath)
  let bytes: Buffer
  try {
    bytes = readFileSync(fd)
  } finally {
    closeSync(fd)
  }
  const binary = bytes.subarray(0, 8192).includes(0)
  const mediaType = imageMediaType(relPath)
  const imagePreview = mediaType && bytes.length <= MAX_IMAGE_PREVIEW_BYTES
    ? {
        dataUrl: `data:${mediaType};base64,${bytes.toString('base64')}`,
        mediaType
      }
    : {}
  const truncated = mediaType
    ? bytes.length > MAX_IMAGE_PREVIEW_BYTES
    : bytes.length > MAX_FILE_BYTES
  return {
    path: relPath,
    content: binary ? '' : new TextDecoder().decode(
      bytes.length > MAX_FILE_BYTES
        ? bytes.subarray(0, MAX_FILE_BYTES) : bytes),
    binary,
    sizeBytes: bytes.length,
    mtimeMs: stat.mtimeMs,
    truncated,
    ...imagePreview
  }
}

export interface WorkspaceFileWriteResult {
  path: string
  sizeBytes: number
  mtimeMs: number
}

/**
 * Create a new workspace file (e.g. the Browser tab's
 * .ocean/launch.json template). Every existing path segment is
 * checked: a symlink segment is rejected so creation cannot escape
 * the workspace, missing directories are created, and the file
 * itself is opened with O_EXCL so existing content is never
 * clobbered.
 */
function createWorkspaceFile(
  workspace: string,
  relPath: string,
  content: string
): WorkspaceFileWriteResult {
  if (typeof relPath !== 'string' || relPath.includes('\0')
      || isAbsolute(relPath) || !relPath) {
    throw new TerminalFileError('INVALID_PATH', `Invalid workspace path: ${relPath}`)
  }
  let root: string
  try {
    root = realpathSync(workspace)
  } catch {
    throw new TerminalFileError('WORKSPACE_NOT_FOUND', `Workspace not found: ${workspace}`)
  }
  if (!statSync(root).isDirectory()) {
    throw new TerminalFileError('WORKSPACE_NOT_FOUND', `Workspace is not a directory: ${workspace}`)
  }
  const segments = relPath.split(/[\\/]+/).filter(
    (segment) => segment && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) {
    throw new TerminalFileError('INVALID_PATH', `Invalid workspace path: ${relPath}`)
  }
  let dir = root
  for (const segment of segments.slice(0, -1)) {
    dir = join(dir, segment)
    let stat: Stats | null = null
    try { stat = lstatSync(dir) } catch { /* create below */ }
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new TerminalFileError(
          'PATH_OUTSIDE_WORKSPACE',
          `Path segment is not a workspace directory: ${relPath}`)
      }
    } else {
      mkdirSync(dir)
    }
  }
  const file = join(dir, segments[segments.length - 1])
  let fd: number
  try {
    fd = openSync(file, constants.O_WRONLY | constants.O_CREAT
      | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644)
  } catch (error) {
    if ((error as { code?: string }).code === 'EEXIST') {
      throw new TerminalFileError(
        'FILE_EXISTS', `File already exists: ${relPath}`)
    }
    throw error
  }
  try {
    writeFileSync(fd, content, 'utf8')
  } finally {
    closeSync(fd)
  }
  const stat = statSync(file)
  return { path: relPath, sizeBytes: stat.size, mtimeMs: stat.mtimeMs }
}

/**
 * Save an existing workspace file (edit surface; new files go
 * through the create-only path above). Atomic via same-directory temp + rename,
 * mode preserved, optional mtime conflict check so a file changed on
 * disk since it was opened is not silently overwritten.
 */
export function writeWorkspaceFile(
  workspace: string,
  relPath: string,
  content: string,
  options: {
    permissionMode: PermissionMode
    confirmed?: boolean
    expectedMtimeMs?: number
    /** Create-only: parent directories are created inside the
     *  workspace and an existing file is an error, never clobbered. */
    create?: boolean
  }
): WorkspaceFileWriteResult {
  assertUserActionAllowed(options.permissionMode, options.confirmed, 'Saving a file')
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    throw new TerminalFileError('FILE_TOO_LARGE', `Content exceeds ${MAX_FILE_BYTES} bytes.`)
  }
  if (options.create) return createWorkspaceFile(workspace, relPath, content)
  const file = resolveWorkspacePath(workspace, relPath)
  const opened = openWorkspaceFile(file, relPath)
  const stat = opened.stat
  closeSync(opened.fd)
  if (options.expectedMtimeMs !== undefined
      && Math.abs(stat.mtimeMs - options.expectedMtimeMs) > 1) {
    throw new TerminalFileError(
      'FILE_CHANGED', 'File changed on disk since it was opened; reopen before saving.')
  }
  const tmp = join(dirname(file), `.ocean-save-${randomUUID()}-${basename(file)}`)
  try {
    writeFileSync(tmp, content, 'utf8')
    chmodSync(tmp, stat.mode)
    renameSync(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* temp may not exist */ }
    throw error
  }
  const next = statSync(file)
  return { path: relPath, sizeBytes: next.size, mtimeMs: next.mtimeMs }
}

export type TerminalEvent =
  | { type: 'data'; data: string }
  | { type: 'exit'; exitCode: number | null; signal: string | null }
  | { type: 'error'; message: string }

export interface TerminalStartOptions {
  id: string
  workspace: string
  permissionMode: PermissionMode
  confirmed?: boolean
  /** Test seam; defaults to the user's shell. */
  shell?: string
}

const SENSITIVE_ENV = /(TOKEN|SECRET|PASSWORD|API[_-]?KEY|CREDENTIAL)/i

/** The user's shell inherits the OS environment, not app secrets that
 * happen to sit in the Electron main process environment. */
export function terminalEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || SENSITIVE_ENV.test(key) || key.startsWith('OCEAN_')) continue
    env[key] = value
  }
  env.TERM = 'xterm-256color'
  return env
}

export function defaultShell(): { command: string; args: string[] } {
  if (process.platform === 'win32') {
    return { command: process.env.COMSPEC || 'cmd.exe', args: [] }
  }
  const shell = process.env.SHELL || '/bin/sh'
  // Interactive flag so the shell reads its rc files and prints a
  // prompt; without a TTY there is still no job control.
  return { command: shell, args: ['-i'] }
}

interface TerminalSession {
  child: ChildProcess
  workspace: string
}

export class TerminalManager {
  private readonly sessions = new Map<string, TerminalSession>()

  constructor(private readonly emit: (id: string, event: TerminalEvent) => void) {}

  get size(): number {
    return this.sessions.size
  }

  start(options: TerminalStartOptions): { id: string; shell: string; cwd: string } {
    assertUserActionAllowed(options.permissionMode, options.confirmed, 'Starting a terminal')
    if (this.sessions.has(options.id)) {
      throw new TerminalFileError('TERMINAL_EXISTS', `Terminal already running: ${options.id}`)
    }
    if (this.sessions.size >= MAX_TERMINALS) {
      throw new TerminalFileError('TOO_MANY_TERMINALS', `At most ${MAX_TERMINALS} terminals.`)
    }
    const cwd = resolveWorkspacePath(options.workspace, '')
    const fallback = defaultShell()
    const command = options.shell ?? fallback.command
    const args = options.shell ? [] : fallback.args
    const child = spawn(command, args, {
      cwd,
      env: terminalEnv(),
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.sessions.set(options.id, { child, workspace: cwd })
    const forward = (chunk: Buffer) =>
      this.emit(options.id, { type: 'data', data: chunk.toString('utf8') })
    child.stdout?.on('data', forward)
    child.stderr?.on('data', forward)
    child.on('error', (error) => {
      this.sessions.delete(options.id)
      this.emit(options.id, { type: 'error', message: error.message })
    })
    child.on('exit', (exitCode, signal) => {
      this.sessions.delete(options.id)
      this.emit(options.id, { type: 'exit', exitCode, signal })
    })
    return { id: options.id, shell: command, cwd }
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id)
    if (!session) throw new TerminalFileError('TERMINAL_NOT_FOUND', `No such terminal: ${id}`)
    session.child.stdin?.write(data)
  }

  /** Ctrl-C without a TTY: signal the process group, not the byte. */
  interrupt(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    const pid = session.child.pid
    if (process.platform !== 'win32' && pid) {
      try { process.kill(-pid, 'SIGINT'); return } catch { /* fall through */ }
    }
    session.child.kill('SIGINT')
  }

  kill(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    const pid = session.child.pid
    if (process.platform !== 'win32' && pid) {
      try { process.kill(-pid, 'SIGTERM') } catch { session.child.kill('SIGTERM') }
    } else {
      session.child.kill('SIGTERM')
    }
    const timer = setTimeout(() => {
      if (this.sessions.has(id)) session.child.kill('SIGKILL')
    }, 3000)
    timer.unref?.()
  }

  disposeAll(): void {
    for (const id of [...this.sessions.keys()]) this.kill(id)
  }
}
