import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync,
  unlinkSync, writeFileSync, chmodSync, type Stats
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * User-facing terminal/file surface for Desktop local sessions (A7).
 *
 * The terminal is a real PTY (see terminal-pty.ts for the native
 * backend): the shell gets a TTY, so prompts, line editing, job
 * control, Ctrl+C/Ctrl+D, resize (SIGWINCH) and full-screen programs
 * behave as in any terminal. Opening it is the user's own action, so
 * no permission tier gates the start — tiers gate agent tool calls,
 * not the user's shell. File saves still require confirmation in
 * `manual` mode. File access is confined to the bound workspace:
 * lexical traversal and symlink escapes are both rejected.
 */

export type PermissionMode = 'manual' | 'auto' | 'bypass'

export const MAX_FILE_BYTES = 512 * 1024
/** Image preview payload cap; larger images report truncated, no dataUrl. */
export const MAX_IMAGE_PREVIEW_BYTES = 8 * 1024 * 1024
export const MAX_DIR_ENTRIES = 500

/**
 * System entries the Files surface never shows (docs/specs/workspace-panels.md):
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
export const MAX_TERMINALS = 8

export class TerminalFileError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'TerminalFileError'
  }
}

/**
 * Protected write paths, same rule as file tools and shell
 * (docs/specs/permissions-and-approval.md): any `.git`/`.ocean` segment blocks the UI file
 * writer too, except the workspace root's `.ocean/launch.json`.
 */
export function isProtectedWorkspaceWritePath(relPath: string): boolean {
  const segments = relPath.split(/[\\/]+/)
    .filter((segment) => segment && segment !== '.')
    .map((segment) => segment.toLowerCase())
  if (!segments.some((segment) => segment === '.git' || segment === '.ocean')) {
    return false
  }
  return segments.join('/') !== '.ocean/launch.json'
}

function assertWorkspaceWriteAllowed(relPath: string): void {
  if (isProtectedWorkspaceWritePath(relPath)) {
    throw new TerminalFileError(
      'PROTECTED_PATH',
      `Protected configuration cannot be written here: ${relPath}`)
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
  assertWorkspaceWriteAllowed(relPath)
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    throw new TerminalFileError('FILE_TOO_LARGE', `Content exceeds ${MAX_FILE_BYTES} bytes.`)
  }
  if (options.create) return createWorkspaceFile(workspace, relPath, content)
  const file = resolveWorkspacePath(workspace, relPath)
  // The lexical path is not the write target when a symlink is in
  // play: re-check the real workspace-relative path, so a link (or a
  // linked directory) into the protected tree denies exactly like
  // naming the protected file directly. A link to the root's own
  // `.ocean/launch.json` stays writable.
  assertWorkspaceWriteAllowed(
    relative(realpathSync(workspace), file).split(sep).join('/'))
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


export type WorkspaceManageAction =
  | 'create-file' | 'create-folder' | 'rename' | 'delete'

export interface WorkspaceManageResult {
  action: WorkspaceManageAction
  path: string
  nextPath?: string
}

function manageSegments(relPath: string): string[] {
  if (typeof relPath !== 'string' || relPath.includes('\0')
      || isAbsolute(relPath) || !relPath) {
    throw new TerminalFileError('INVALID_PATH', `Invalid workspace path: ${relPath}`)
  }
  const segments = relPath.split(/[\\/]+/).filter(
    (segment) => segment && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) {
    throw new TerminalFileError('INVALID_PATH', `Invalid workspace path: ${relPath}`)
  }
  return segments
}

/** Resolve the parent directory of a manage target, rejecting
 *  symlink segments so management cannot escape the workspace. */
function manageParent(workspace: string, segments: string[]): string {
  let root: string
  try {
    root = realpathSync(workspace)
  } catch {
    throw new TerminalFileError('WORKSPACE_NOT_FOUND', `Workspace not found: ${workspace}`)
  }
  if (!statSync(root).isDirectory()) {
    throw new TerminalFileError('WORKSPACE_NOT_FOUND', `Workspace is not a directory: ${workspace}`)
  }
  let dir = root
  for (const segment of segments.slice(0, -1)) {
    dir = join(dir, segment)
    let stat: Stats
    try {
      stat = lstatSync(dir)
    } catch {
      throw new TerminalFileError('PATH_NOT_FOUND', `Parent directory not found: ${segments.join('/')}`)
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new TerminalFileError(
        'PATH_OUTSIDE_WORKSPACE',
        `Path segment is not a workspace directory: ${segments.join('/')}`)
    }
  }
  return dir
}

function assertNoProtectedDescendant(dir: string, relPath: string): void {
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()!
    for (const name of readdirSync(current)) {
      const lower = name.toLowerCase()
      if (lower === '.git' || lower === '.ocean') {
        throw new TerminalFileError(
          'PROTECTED_PATH',
          `Protected configuration cannot be deleted here: ${relPath}`)
      }
      const child = join(current, name)
      try {
        const stat = lstatSync(child)
        if (stat.isDirectory() && !stat.isSymbolicLink()) stack.push(child)
      } catch { /* entry vanished mid-scan */ }
    }
  }
}

/**
 * Files tab management: create file/folder, rename, delete, confined
 * to the bound workspace. Protected paths (.git/.ocean, except the
 * root launch.json write exemption which does not extend to
 * management) are refused; manual tier requires confirmation.
 * Directory deletion is recursive and refused when the tree contains
 * protected configuration.
 */
export function manageWorkspaceEntry(
  workspace: string,
  request: {
    action: WorkspaceManageAction
    path: string
    nextPath?: string
    permissionMode: PermissionMode
    confirmed?: boolean
  }
): WorkspaceManageResult {
  assertUserActionAllowed(
    request.permissionMode, request.confirmed, 'Managing files')
  const segments = manageSegments(request.path)
  const relPath = segments.join('/')
  assertWorkspaceWriteAllowed(relPath)
  if (relPath.toLowerCase() === '.ocean/launch.json') {
    throw new TerminalFileError(
      'PROTECTED_PATH',
      `Protected configuration cannot be managed here: ${relPath}`)
  }
  const parent = manageParent(workspace, segments)
  const target = join(parent, segments[segments.length - 1])

  if (request.action === 'create-file' || request.action === 'create-folder') {
    // Exclusive creation is the existence check: no stat-then-create
    // window for another process to swap the target in between.
    try {
      if (request.action === 'create-folder') {
        mkdirSync(target)
      } else {
        const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT
          | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644)
        closeSync(fd)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new TerminalFileError('FILE_EXISTS', `Already exists: ${relPath}`)
      }
      throw error
    }
    return { action: request.action, path: relPath }
  }

  let existing: Stats | null = null
  try { existing = lstatSync(target) } catch { /* absent */ }

  if (!existing) {
    throw new TerminalFileError('PATH_NOT_FOUND', `Path not found: ${relPath}`)
  }
  if (existing.isSymbolicLink()) {
    throw new TerminalFileError(
      'PATH_OUTSIDE_WORKSPACE',
      `Symbolic links cannot be managed here: ${relPath}`)
  }

  if (request.action === 'delete') {
    if (existing.isDirectory()) {
      assertNoProtectedDescendant(target, relPath)
      rmSync(target, { recursive: true, force: false })
    } else {
      unlinkSync(target)
    }
    return { action: request.action, path: relPath }
  }

  // rename
  if (!request.nextPath) {
    throw new TerminalFileError('INVALID_PATH', 'Rename target is required.')
  }
  const nextSegments = manageSegments(request.nextPath)
  const nextRelPath = nextSegments.join('/')
  assertWorkspaceWriteAllowed(nextRelPath)
  if (nextRelPath.toLowerCase() === '.ocean/launch.json') {
    throw new TerminalFileError(
      'PROTECTED_PATH',
      `Protected configuration cannot be managed here: ${nextRelPath}`)
  }
  if (nextRelPath === relPath) {
    return { action: request.action, path: relPath, nextPath: nextRelPath }
  }
  if (existing.isDirectory()
      && nextRelPath.startsWith(`${relPath}/`)) {
    throw new TerminalFileError(
      'INVALID_PATH', `Cannot move a folder into itself: ${relPath}`)
  }
  const nextParent = manageParent(workspace, nextSegments)
  const nextTarget = join(nextParent, nextSegments[nextSegments.length - 1])
  let nextExisting: Stats | null = null
  try { nextExisting = lstatSync(nextTarget) } catch { /* absent */ }
  if (nextExisting) {
    throw new TerminalFileError('FILE_EXISTS', `Already exists: ${nextRelPath}`)
  }
  renameSync(target, nextTarget)
  return { action: request.action, path: relPath, nextPath: nextRelPath }
}

export type TerminalEvent =
  | { type: 'data'; data: string; generation: number }
  | { type: 'exit'; exitCode: number | null; signal: string | null; generation: number }
  | { type: 'error'; message: string; generation: number }

export interface TerminalSnapshot {
  id: string
  status: 'running' | 'exited'
  shell: string
  cwd: string
  cols: number
  rows: number
  buffer: string
  exitCode: number | null
  signal: string | null
  generation: number
}

/** One PTY process. The native backend (terminal-pty.ts) adapts the
 *  platform PTY to this shape; tests inject a fake. */
export interface PtyProcess {
  readonly pid: number
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
  onData(listener: (data: string) => void): { dispose(): void }
  onExit(
    listener: (event: { exitCode: number; signal?: number }) => void
  ): { dispose(): void }
}

export interface PtySpawnOptions {
  shell: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  cols: number
  rows: number
}

export type PtyFactory = (
  options: PtySpawnOptions
) => PtyProcess | Promise<PtyProcess>

export interface TerminalStartOptions {
  id: string
  workspace: string
  cols?: number
  rows?: number
  /** Test seam; defaults to the user's shell. */
  shell?: string
  shellArgs?: string[]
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
  env.COLORTERM = 'truecolor'
  // A GUI-launched app often inherits no LANG (or C), which makes
  // shells mangle non-ASCII file names; default to UTF-8.
  if (!env.LANG || /^(C|POSIX)(\.|$)/.test(env.LANG)) env.LANG = 'en_US.UTF-8'
  return env
}

function onPath(command: string, env: NodeJS.ProcessEnv): boolean {
  const dirs = (env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  return dirs.some((dir) => dir && exts.some((ext) => {
    try {
      return statSync(join(dir, command + ext)).isFile()
    } catch {
      return false
    }
  }))
}

/** The user's shell, as a login shell where that is the platform
 *  convention, so PATH and rc files match a standalone terminal.
 *  Windows prefers PowerShell (pwsh, then Windows PowerShell) over
 *  cmd; ConPTY hosts whichever is chosen. */
export function defaultShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): { command: string; args: string[] } {
  if (platform === 'win32') {
    if (onPath('pwsh', env)) return { command: 'pwsh.exe', args: ['-NoLogo'] }
    if (onPath('powershell', env)) {
      return { command: 'powershell.exe', args: ['-NoLogo'] }
    }
    return { command: env.COMSPEC || 'cmd.exe', args: [] }
  }
  const shell = env.SHELL
    || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
  const name = basename(shell)
  // A PTY makes the shell interactive on its own; -l adds the login
  // profile (PATH setup) for the shells that support it.
  const args = ['zsh', 'bash', 'fish'].includes(name) ? ['-l'] : []
  return { command: shell, args }
}

const SIGNAL_NAMES: Record<number, string> = {
  1: 'SIGHUP', 2: 'SIGINT', 3: 'SIGQUIT', 6: 'SIGABRT', 9: 'SIGKILL',
  11: 'SIGSEGV', 13: 'SIGPIPE', 15: 'SIGTERM'
}

const MAX_BUFFER_CHARS = 2_000_000
const COALESCE_MS = 8
const COALESCE_MAX_CHARS = 65_536

function clampCols(cols: number | undefined): number {
  return Math.max(2, Math.min(500, Math.floor(cols ?? 80) || 80))
}
function clampRows(rows: number | undefined): number {
  return Math.max(1, Math.min(300, Math.floor(rows ?? 24) || 24))
}

interface TerminalSession {
  pty: PtyProcess
  shell: string
  cwd: string
  cols: number
  rows: number
  buffer: string
  status: 'running' | 'exited'
  exitCode: number | null
  signal: string | null
  generation: number
  pendingData: string
  flushTimer: NodeJS.Timeout | null
  killTimers: NodeJS.Timeout[]
  exitWaiters: Array<() => void>
}

/**
 * PTY sessions keyed by the renderer's deterministic id. Start is
 * idempotent: the same id in the same workspace reattaches the
 * running shell (StrictMode remounts and renderer reloads must not
 * spawn duplicates or kill the shell), an exited id is replaced by
 * a fresh shell, and a different workspace replaces the shell.
 * Every spawn bumps `generation`; events carry it so the renderer
 * can drop late events from a replaced shell.
 */
export class TerminalManager {
  private readonly sessions = new Map<string, TerminalSession>()
  private generationCounter = 0

  constructor(
    private readonly emit: (id: string, event: TerminalEvent) => void,
    private readonly factory?: PtyFactory
  ) {}

  get size(): number {
    return [...this.sessions.values()]
      .filter((session) => session.status === 'running').length
  }

  async start(
    options: TerminalStartOptions
  ): Promise<{ id: string; shell: string; cwd: string; buffer: string; generation: number }> {
    const cwd = resolveWorkspacePath(options.workspace, '')
    const existing = this.sessions.get(options.id)
    if (existing && existing.status === 'running' && existing.cwd === cwd) {
      const cols = clampCols(options.cols)
      const rows = clampRows(options.rows)
      if (cols !== existing.cols || rows !== existing.rows) {
        existing.cols = cols
        existing.rows = rows
        try { existing.pty.resize(cols, rows) } catch { /* dying PTY */ }
      }
      return {
        id: options.id, shell: existing.shell, cwd,
        buffer: existing.buffer, generation: existing.generation
      }
    }
    if (existing && existing.status === 'running') {
      this.kill(options.id)
      await this.waitForExit(existing)
    }
    if (this.size >= MAX_TERMINALS) {
      throw new TerminalFileError(
        'TOO_MANY_TERMINALS',
        `At most ${MAX_TERMINALS} terminals can run at once; `
        + 'close a terminal tab in another session first.')
    }
    if (!this.factory) {
      throw new TerminalFileError(
        'PTY_UNAVAILABLE',
        'Terminal unavailable: the native PTY backend is not loaded.')
    }
    const fallback = defaultShell()
    const command = options.shell ?? fallback.command
    const args = options.shell ? (options.shellArgs ?? []) : fallback.args
    const cols = clampCols(options.cols)
    const rows = clampRows(options.rows)
    let pty: PtyProcess
    try {
      pty = await this.factory({
        shell: command, args, cwd, env: terminalEnv(), cols, rows
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new TerminalFileError(
        'PTY_SPAWN_FAILED', `Could not start shell ${command}: ${detail}`)
    }
    const generation = ++this.generationCounter
    const session: TerminalSession = {
      pty, shell: command, cwd, cols, rows, buffer: '',
      status: 'running', exitCode: null, signal: null, generation,
      pendingData: '', flushTimer: null, killTimers: [], exitWaiters: []
    }
    this.sessions.set(options.id, session)
    this.pruneExited()
    pty.onData((data) => {
      session.buffer = trimBuffer(session.buffer + data)
      session.pendingData += data
      if (session.pendingData.length >= COALESCE_MAX_CHARS) {
        this.flush(options.id, session)
      } else if (!session.flushTimer) {
        session.flushTimer = setTimeout(
          () => this.flush(options.id, session), COALESCE_MS)
        session.flushTimer.unref?.()
      }
    })
    pty.onExit(({ exitCode, signal }) => {
      this.flush(options.id, session)
      session.status = 'exited'
      session.exitCode = exitCode
      session.signal = signal ? (SIGNAL_NAMES[signal] ?? `signal ${signal}`) : null
      for (const timer of session.killTimers) clearTimeout(timer)
      session.killTimers = []
      for (const waiter of session.exitWaiters.splice(0)) waiter()
      this.emit(options.id, {
        type: 'exit', exitCode, signal: session.signal, generation
      })
    })
    return { id: options.id, shell: command, cwd, buffer: '', generation }
  }

  snapshot(id: string): TerminalSnapshot | null {
    const session = this.sessions.get(id)
    if (!session) return null
    return {
      id, status: session.status, shell: session.shell, cwd: session.cwd,
      cols: session.cols, rows: session.rows, buffer: session.buffer,
      exitCode: session.exitCode, signal: session.signal,
      generation: session.generation
    }
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id)
    if (!session || session.status !== 'running') {
      throw new TerminalFileError('TERMINAL_NOT_FOUND', `No such terminal: ${id}`)
    }
    session.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id)
    if (!session || session.status !== 'running') return
    session.cols = clampCols(cols)
    session.rows = clampRows(rows)
    try { session.pty.resize(session.cols, session.rows) } catch { /* dying PTY */ }
  }

  /** Ctrl+C through the PTY line discipline: the foreground process
   *  group gets SIGINT, exactly as a typed ^C. */
  interrupt(id: string): void {
    const session = this.sessions.get(id)
    if (session?.status === 'running') session.pty.write('\x03')
  }

  /** End the shell and forget the session, so reopening the tab
   *  starts fresh. SIGHUP first (terminal hangup), then SIGTERM,
   *  then SIGKILL for processes that ignore both. */
  kill(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    this.sessions.delete(id)
    if (session.status !== 'running') return
    const pid = session.pty.pid
    try { session.pty.kill() } catch { /* already gone */ }
    if (process.platform === 'win32') return
    const escalate = (signal: NodeJS.Signals, delay: number) => {
      const timer = setTimeout(() => {
        if (session.status === 'running' && pid) {
          try { process.kill(pid, signal) } catch { /* already gone */ }
        }
      }, delay)
      timer.unref?.()
      session.killTimers.push(timer)
    }
    escalate('SIGTERM', 3_000)
    escalate('SIGKILL', 5_000)
  }

  disposeAll(): void {
    for (const id of [...this.sessions.keys()]) this.kill(id)
  }

  private flush(id: string, session: TerminalSession): void {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer)
      session.flushTimer = null
    }
    if (!session.pendingData) return
    const data = session.pendingData
    session.pendingData = ''
    this.emit(id, { type: 'data', data, generation: session.generation })
  }

  private waitForExit(session: TerminalSession): Promise<void> {
    if (session.status !== 'running') return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 5_500)
      timer.unref?.()
      session.exitWaiters.push(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private pruneExited(): void {
    const exited = [...this.sessions.entries()]
      .filter(([, session]) => session.status === 'exited')
    for (const [id] of exited.slice(0, Math.max(0, exited.length - MAX_TERMINALS))) {
      this.sessions.delete(id)
    }
  }
}

function trimBuffer(buffer: string): string {
  if (buffer.length <= MAX_BUFFER_CHARS) return buffer
  const cut = buffer.length - MAX_BUFFER_CHARS
  const newline = buffer.indexOf('\n', cut)
  return newline === -1 ? buffer.slice(cut) : buffer.slice(newline + 1)
}
