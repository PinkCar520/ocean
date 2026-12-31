import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertUserActionAllowed, isProtectedWorkspaceWritePath,
  resolveWorkspacePath, terminalEnv, type PermissionMode
} from './terminal-file'

/**
 * Local workspace surfaces behind the right-sidebar Browser /
 * iOS Simulator tabs and the activity panel Create PR action.
 *
 * Everything here is a real host probe or process: dev-server
 * detection reads the workspace package.json / framework config and
 * probes localhost ports, start/stop/restart own the spawned process,
 * the simulator surface drives `xcrun simctl`, and Create PR drives
 * the workspace git remote through the user's own `gh` login.
 * Anything the host cannot do comes back as a structured reason,
 * never as a pretend success.
 */

export class SurfaceError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'SurfaceError'
  }
}

interface ExecResult { stdout: string; stderr: string; code: number }

function run(
  command: string, args: string[],
  options: { cwd?: string; timeoutMs?: number } = {}
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(command, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 15_000,
      maxBuffer: 4 * 1024 * 1024,
      env: terminalEnv()
    }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === 'number'
        ? (error as { code: number }).code
        : error ? 1 : 0
      resolve({ stdout: String(stdout), stderr: String(stderr), code })
    })
  })
}

// ── Dev server (Browser tab) ─────────────────────────────────────────
// The manager lives in @ocean/local-tools so the Browser tab server
// menu and the model-facing preview tool drive the same detection,
// launch configuration and owned processes.
export {
  COMMON_DEV_PORTS, DEV_SCRIPT_ORDER, DevServerError, DevServerManager,
  LAUNCH_CONFIG_RELATIVE_PATH, detectDevServerScripts, detectPackageManager,
  extractLocalUrl, parseLaunchConfig, planDevServer, portHintsFromText,
  readNamedLaunchConfigs, saveDetectedDevServer, saveDetectedDevServers,
  type DetectedDevServer, type DevScript, type DevServerCandidate,
  type DevServerFailure, type DevServerInfo, type DevServerPlan,
  type DevServerRunning, type LaunchConfig, type NamedLaunchConfig,
} from '@ocean/local-tools/tools/dev-server.js'

// ── iOS Simulator ────────────────────────────────────────────────────

export interface SimulatorDevice {
  udid: string
  name: string
  state: string
  runtime: string
  isAvailable: boolean
}

export interface SimulatorInfo {
  platform: string
  available: boolean
  /** Machine-readable reason when unavailable. */
  reason?: 'not-macos' | 'xcode-missing' | 'simctl-failed'
  detail?: string
  xcodeVersion?: string
  devices: SimulatorDevice[]
}

/** Parse `xcrun simctl list devices available --json` output. */
export function parseSimctlDevices(json: string): SimulatorDevice[] {
  let parsed: { devices?: Record<string, unknown> }
  try {
    parsed = JSON.parse(json) as { devices?: Record<string, unknown> }
  } catch {
    return []
  }
  const devices: SimulatorDevice[] = []
  for (const [runtime, list] of Object.entries(parsed.devices ?? {})) {
    if (!Array.isArray(list)) continue
    const runtimeName = runtime
      .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '')
      .replace(/-/g, ' ')
    for (const raw of list) {
      const device = raw as {
        udid?: unknown; name?: unknown; state?: unknown
        isAvailable?: unknown
      }
      if (typeof device.udid !== 'string'
          || typeof device.name !== 'string') continue
      devices.push({
        udid: device.udid,
        name: device.name,
        state: typeof device.state === 'string' ? device.state : 'Unknown',
        runtime: runtimeName,
        isAvailable: device.isAvailable !== false
      })
    }
  }
  return devices.sort((a, b) =>
    (a.state === 'Booted' ? 0 : 1) - (b.state === 'Booted' ? 0 : 1)
    || a.name.localeCompare(b.name))
}

const UDID_PATTERN = /^[0-9A-Fa-f-]{8,64}$/

function assertUdid(udid: string): void {
  if (!UDID_PATTERN.test(udid)) {
    throw new SurfaceError('INVALID_UDID', `Invalid simulator id: ${udid}`)
  }
}

export class SimulatorManager {
  private recording: { udid: string; child: ChildProcess; path: string }
    | null = null

  async info(): Promise<SimulatorInfo> {
    if (process.platform !== 'darwin') {
      return {
        platform: process.platform, available: false,
        reason: 'not-macos', devices: []
      }
    }
    const [list, version] = await Promise.all([
      run('xcrun', ['simctl', 'list', 'devices', 'available', '--json']),
      run('xcodebuild', ['-version'])
    ])
    if (list.code !== 0) {
      const missing = /unable to find utility|not a developer tool/i
        .test(list.stderr)
      return {
        platform: process.platform, available: false,
        reason: missing ? 'xcode-missing' : 'simctl-failed',
        detail: (list.stderr || list.stdout).trim().slice(0, 500),
        devices: []
      }
    }
    return {
      platform: process.platform,
      available: true,
      xcodeVersion: version.stdout.split('\n')[0]?.trim() || undefined,
      devices: parseSimctlDevices(list.stdout)
    }
  }

  async boot(udid: string): Promise<SimulatorInfo> {
    assertUdid(udid)
    const result = await run('xcrun', ['simctl', 'boot', udid])
    if (result.code !== 0 && !/already booted|current state: Booted/i
        .test(result.stderr)) {
      throw new SurfaceError(
        'SIMCTL_BOOT_FAILED',
        (result.stderr || 'simctl boot failed').trim().slice(0, 500))
    }
    return this.info()
  }

  async shutdown(udid: string): Promise<SimulatorInfo> {
    assertUdid(udid)
    const result = await run('xcrun', ['simctl', 'shutdown', udid])
    if (result.code !== 0 && !/not booted|current state: Shutdown/i
        .test(result.stderr)) {
      throw new SurfaceError(
        'SIMCTL_SHUTDOWN_FAILED',
        (result.stderr || 'simctl shutdown failed').trim().slice(0, 500))
    }
    return this.info()
  }

  /** Bring up Simulator.app so the user sees and drives the device. */
  async erase(udid: string): Promise<SimulatorInfo> {
    assertUdid(udid)
    await this.shutdown(udid).catch(() => undefined)
    const result = await run('xcrun', ['simctl', 'erase', udid])
    if (result.code !== 0) {
      throw new SurfaceError(
        'SIMCTL_ERASE_FAILED',
        (result.stderr || 'simctl erase failed').trim().slice(0, 500))
    }
    return this.info()
  }

  async pasteboardGet(udid: string): Promise<{ text: string }> {
    assertUdid(udid)
    const result = await run('xcrun', ['simctl', 'pbpaste', udid])
    if (result.code !== 0) {
      throw new SurfaceError(
        'SIMCTL_PBPASTE_FAILED',
        (result.stderr || 'simctl pbpaste failed').trim().slice(0, 500))
    }
    return { text: result.stdout }
  }

  async pasteboardSet(udid: string, text: string): Promise<void> {
    assertUdid(udid)
    await new Promise<void>((resolve, reject) => {
      const child = spawn('xcrun', ['simctl', 'pbcopy', udid], {
        env: terminalEnv(), stdio: ['pipe', 'pipe', 'pipe']
      })
      child.on('error', reject)
      child.on('exit', (code) => code === 0
        ? resolve()
        : reject(new SurfaceError(
            'SIMCTL_PBCOPY_FAILED', `simctl pbcopy exited ${code}`)))
      child.stdin.end(text)
    })
  }

  async openApp(): Promise<void> {
    if (process.platform !== 'darwin') {
      throw new SurfaceError('NOT_MACOS', 'Simulator.app requires macOS.')
    }
    const result = await run('open', ['-a', 'Simulator'])
    if (result.code !== 0) {
      throw new SurfaceError(
        'SIMULATOR_APP_FAILED',
        (result.stderr || 'Could not open Simulator.app').trim().slice(0, 500))
    }
  }

  async screenshot(udid: string): Promise<{ dataUrl: string }> {
    assertUdid(udid)
    const dir = mkdtempSync(join(tmpdir(), 'ocean-sim-'))
    const path = join(dir, 'screenshot.png')
    try {
      const result = await run(
        'xcrun', ['simctl', 'io', udid, 'screenshot', path])
      if (result.code !== 0) {
        throw new SurfaceError(
          'SIMCTL_SCREENSHOT_FAILED',
          (result.stderr || 'simctl screenshot failed')
            .trim().slice(0, 500))
      }
      const bytes = readFileSync(path)
      return { dataUrl: `data:image/png;base64,${bytes.toString('base64')}` }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  startRecording(udid: string): { path: string } {
    assertUdid(udid)
    if (this.recording) {
      throw new SurfaceError(
        'RECORDING_ACTIVE', 'A simulator recording is already running.')
    }
    const dir = mkdtempSync(join(tmpdir(), 'ocean-sim-rec-'))
    const path = join(dir, `simulator-${Date.now()}.mp4`)
    const child = spawn(
      'xcrun',
      ['simctl', 'io', udid, 'recordVideo', '--codec=h264', path],
      { env: terminalEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
    this.recording = { udid, child, path }
    child.on('exit', () => {
      if (this.recording?.child === child) this.recording = null
    })
    return { path }
  }

  async stopRecording(): Promise<{ path: string }> {
    const recording = this.recording
    if (!recording) {
      throw new SurfaceError('NO_RECORDING', 'No simulator recording.')
    }
    this.recording = null
    // simctl finalizes the file on SIGINT.
    recording.child.kill('SIGINT')
    await Promise.race([
      new Promise<void>((resolve) =>
        recording.child.once('exit', () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 10_000))
    ])
    return { path: recording.path }
  }

  disposeAll(): void {
    this.recording?.child.kill('SIGINT')
    this.recording = null
  }
}

// ── Create PR (activity panel) ───────────────────────────────────────

export interface PrStatus {
  /** True only when every link in the chain is present. */
  available: boolean
  reason?:
    | 'not-git' | 'no-remote' | 'detached-head' | 'gh-missing'
    | 'gh-unauthenticated' | 'dirty' | 'default-branch'
  branch: string | null
  defaultBranch: string | null
  remote: string | null
  dirtyCount: number
  ghAvailable: boolean
  ghAuthenticated: boolean
  existingPrUrl: string | null
}

export function parseRemoteSlug(remote: string): string | null {
  const match = remote.match(
    /(?:github\.com[:/])([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/)
  return match ? `${match[1]}/${match[2]}` : null
}

export async function prStatus(workspace: string): Promise<PrStatus> {
  const root = resolveWorkspacePath(workspace, '')
  const base: PrStatus = {
    available: false, branch: null, defaultBranch: null, remote: null,
    dirtyCount: 0, ghAvailable: false, ghAuthenticated: false,
    existingPrUrl: null
  }
  const inside = await run(
    'git', ['rev-parse', '--is-inside-work-tree'], { cwd: root })
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
    return { ...base, reason: 'not-git' }
  }
  const [branch, remote, status, ghVersion] = await Promise.all([
    run('git', ['branch', '--show-current'], { cwd: root }),
    run('git', ['remote', 'get-url', 'origin'], { cwd: root }),
    run('git', ['status', '--porcelain'], { cwd: root }),
    run('gh', ['--version'])
  ])
  const result: PrStatus = {
    ...base,
    branch: branch.stdout.trim() || null,
    remote: remote.code === 0 ? remote.stdout.trim() : null,
    dirtyCount: status.stdout.split('\n').filter(Boolean).length,
    ghAvailable: ghVersion.code === 0
  }
  if (!result.remote) return { ...result, reason: 'no-remote' }
  if (!result.branch) return { ...result, reason: 'detached-head' }
  if (!result.ghAvailable) return { ...result, reason: 'gh-missing' }
  const auth = await run('gh', ['auth', 'status'], { cwd: root })
  result.ghAuthenticated = auth.code === 0
  if (!result.ghAuthenticated) {
    return { ...result, reason: 'gh-unauthenticated' }
  }
  const [repo, existing] = await Promise.all([
    run('gh', ['repo', 'view', '--json', 'defaultBranchRef',
      '-q', '.defaultBranchRef.name'], { cwd: root }),
    run('gh', ['pr', 'view', '--json', 'url', '-q', '.url'], { cwd: root })
  ])
  result.defaultBranch = repo.code === 0
    ? repo.stdout.trim() || null : null
  result.existingPrUrl = existing.code === 0
    ? existing.stdout.trim() || null : null
  if (result.dirtyCount > 0) return { ...result, reason: 'dirty' }
  if (result.defaultBranch && result.branch === result.defaultBranch) {
    return { ...result, reason: 'default-branch' }
  }
  return { ...result, available: true }
}

export async function createPr(options: {
  workspace: string
  title: string
  body?: string
  draft?: boolean
  permissionMode: PermissionMode
  confirmed?: boolean
}): Promise<{ url: string; existing: boolean }> {
  assertUserActionAllowed(
    options.permissionMode, options.confirmed, 'Creating a pull request')
  const title = options.title.trim()
  if (!title || title.length > 300) {
    throw new SurfaceError('INVALID_TITLE', 'A PR title is required.')
  }
  const root = resolveWorkspacePath(options.workspace, '')
  const status = await prStatus(root)
  if (status.existingPrUrl) {
    return { url: status.existingPrUrl, existing: true }
  }
  if (!status.available) {
    throw new SurfaceError(
      'PR_UNAVAILABLE',
      `Create PR is unavailable here: ${status.reason ?? 'unknown'}.`)
  }
  const push = await run(
    'git', ['push', '-u', 'origin', 'HEAD'],
    { cwd: root, timeoutMs: 120_000 })
  if (push.code !== 0) {
    throw new SurfaceError(
      'GIT_PUSH_FAILED',
      (push.stderr || 'git push failed').trim().slice(0, 800))
  }
  const args = ['pr', 'create', '--title', title,
    '--body', options.body?.trim() ?? '']
  if (options.draft) args.push('--draft')
  if (status.defaultBranch) args.push('--base', status.defaultBranch)
  const created = await run('gh', args, { cwd: root, timeoutMs: 60_000 })
  if (created.code !== 0) {
    throw new SurfaceError(
      'GH_PR_CREATE_FAILED',
      (created.stderr || created.stdout || 'gh pr create failed')
        .trim().slice(0, 800))
  }
  const url = created.stdout.trim().split('\n').filter(Boolean).at(-1)
  if (!url) {
    throw new SurfaceError('GH_PR_CREATE_FAILED', 'gh returned no PR URL.')
  }
  return { url, existing: false }
}

// ── Changes tab git actions ──────────────────────────────────────────

export type GitFileAction = 'stage' | 'unstage' | 'discard'

export interface GitFileActionResult {
  action: GitFileAction
  path: string
  /** Porcelain status for the path after the action ('' = clean). */
  status: string
}

/**
 * Stage / unstage / discard one workspace-relative path in the bound
 * local git workspace. Discard restores the working tree from the
 * index; an untracked path is removed. Manual tier requires the UI
 * confirmation; protected paths are refused.
 */
export async function gitFileAction(options: {
  workspace: string
  action: GitFileAction
  path: string
  permissionMode: PermissionMode
  confirmed?: boolean
}): Promise<GitFileActionResult> {
  assertUserActionAllowed(
    options.permissionMode, options.confirmed, 'Git file action')
  const path = options.path
  if (typeof path !== 'string' || !path || path.includes('\0')
      || path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
      || path.split(/[\\/]+/).includes('..')) {
    throw new SurfaceError('INVALID_PATH', `Invalid workspace path: ${path}`)
  }
  if (isProtectedWorkspaceWritePath(path)) {
    throw new SurfaceError(
      'PROTECTED_PATH', `Protected configuration cannot be changed here: ${path}`)
  }
  const root = resolveWorkspacePath(options.workspace, '')
  const inside = await run(
    'git', ['rev-parse', '--is-inside-work-tree'], { cwd: root })
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
    throw new SurfaceError(
      'NOT_GIT', 'This workspace is not a git repository.')
  }
  const statusOf = async (): Promise<string> => {
    const status = await run(
      'git', ['status', '--porcelain', '--', path], { cwd: root })
    // Porcelain XY columns: keep the leading space, drop the newline.
    return status.stdout.replace(/\r?\n$/, '')
  }
  let result: ExecResult
  if (options.action === 'stage') {
    result = await run('git', ['add', '--', path], { cwd: root })
  } else if (options.action === 'unstage') {
    result = await run(
      'git', ['restore', '--staged', '--', path], { cwd: root })
    if (result.code !== 0) {
      result = await run('git', ['reset', '-q', '--', path], { cwd: root })
    }
  } else {
    const before = await statusOf()
    if (before.startsWith('??')) {
      rmSync(resolveWorkspacePath(root, path), { recursive: true, force: false })
      return { action: options.action, path, status: await statusOf() }
    }
    result = await run(
      'git', ['restore', '--worktree', '--', path], { cwd: root })
  }
  if (result.code !== 0) {
    throw new SurfaceError(
      'GIT_ACTION_FAILED',
      (result.stderr || result.stdout || 'git action failed')
        .trim().slice(0, 800))
  }
  return { action: options.action, path, status: await statusOf() }
}
