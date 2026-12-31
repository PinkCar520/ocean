import { execFile, spawn, type ChildProcess } from 'node:child_process'
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync
} from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import {
  assertUserActionAllowed, resolveWorkspacePath, terminalEnv, readWorkspaceFile, writeWorkspaceFile,
  type PermissionMode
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

export const DEV_SCRIPT_ORDER = ['dev', 'start', 'preview'] as const
export type DevScript = (typeof DEV_SCRIPT_ORDER)[number]

export const COMMON_DEV_PORTS = [
  5173, 3000, 3001, 8080, 4200, 5174, 8000, 8888, 4321, 1420
]

const CONFIG_FILES = [
  'vite.config.ts', 'vite.config.js', 'vite.config.mjs',
  'next.config.ts', 'next.config.js', 'next.config.mjs',
  'nuxt.config.ts', 'nuxt.config.js', 'angular.json',
  'astro.config.mjs', 'astro.config.ts', 'svelte.config.js',
  'webpack.config.js', 'vue.config.js'
]

export interface DevServerCandidate {
  port: number
  url: string
  /** config = port named by the workspace config/script; probe = a
   *  common dev port that answered, owner unknown. */
  source: 'config' | 'probe'
  reachable: boolean
}

export interface DevServerRunning {
  pid: number
  script: string
  command: string
  url: string | null
  startedAt: number
  outputTail: string
  ready?: boolean
}

export interface DevServerFailure {
  exitCode: number | null
  outputTail: string
  portOwner?: { processName: string; pid: number }
}

export interface DetectedDevServer {
  script: string
  command: string
  framework: string | null
  port: number | null
}

function findFilteredPackage(workspace: string, name: string): string | null {
  // Resolve exact package names in the conventional workspace app/package
  // directories without executing package-manager commands.
  const roots = ['apps', 'packages', 'agents']
  for (const parent of roots) {
    let entries: string[]
    try { entries = readdirSync(join(workspace, parent)) } catch { continue }
    for (const entry of entries) {
      const dir = join(workspace, parent, entry)
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
        if (pkg.name === name) return dir
      } catch { /* not a package */ }
    }
  }
  return null
}

function scriptDetails(workspace: string, value: string, depth = 0): { framework: string | null; port: number | null } {
  const framework = /\belectron(?:-vite)?\b/.test(value) ? 'Electron'
    : /\bnext\s+(dev|start)\b/.test(value) ? 'Next.js'
    : /\bvite\b/.test(value) ? 'Vite'
    : /\bastro\b/.test(value) ? 'Astro' : null
  const explicit = portHintsFromText(value)[0]
  if (depth < 2) {
    const filtered = value.match(/^pnpm\s+--filter\s+([\w@/-]+)\s+(?:run\s+)?([\w:-]+)\s*$/)
    if (filtered) {
      const dir = findFilteredPackage(workspace, filtered[1])
      if (dir) {
        try {
          const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
          const command = pkg.scripts?.[filtered[2]]
          if (typeof command === 'string') return scriptDetails(dir, command, depth + 1)
        } catch { /* unreadable package */ }
      }
    }
  }
  const files = framework === 'Electron' ? ['electron.vite.config.ts', 'electron.vite.config.js']
    : CONFIG_FILES.filter(file => framework === 'Next.js' ? file.startsWith('next.config.')
      : framework === 'Vite' ? file.startsWith('vite.config.')
      : framework === 'Astro' ? file.startsWith('astro.config.') : false)
  let configured: number | undefined
  for (const file of files) {
    try { configured ??= portHintsFromText(readFileSync(join(workspace, file), 'utf8'))[0] } catch { /* absent */ }
  }
  // Nest's listen fallback is often declared in its entry point.
  if (!framework && /\bnest\s+start\b/.test(value)) {
    for (const file of ['src/main.ts', 'apps/gateway/src/main.ts']) {
      try {
        const source = readFileSync(join(workspace, file), 'utf8')
        const match = source.match(/\.listen\(\s*(?:process\.env\.PORT\s*\?\?\s*)?(\d{2,5})\s*\)/)
        if (match && Number(match[1]) <= 65535) configured ??= Number(match[1])
      } catch { /* absent */ }
    }
  }
  return { framework, port: explicit ?? configured ?? (framework === 'Next.js' ? 3000 : framework === 'Vite' ? 5173 : null) }
}

export interface DevServerInfo {
  detected: DetectedDevServer[]
  workspace: string
  script: string | null
  command: string | null
  /** .ocean/launch.json problem; stated, never silently ignored. */
  configError: string | null
  candidates: DevServerCandidate[]
  running: DevServerRunning | null
  servers?: Array<{
    name: string
    port?: number
    running: DevServerRunning | null
    failure?: DevServerFailure
  }>
}

/** Ports named by a dev script or framework config text. */
export function portHintsFromText(text: string): number[] {
  const ports = new Set<number>()
  const patterns = [
    /--port[= ](\d{2,5})/g,
    /(?:^|\s)-p[= ](\d{2,5})/g,
    /\bport\s*:\s*(\d{2,5})/g,
    /"port"\s*:\s*(\d{2,5})/g,
    /localhost:(\d{2,5})/g,
    /127\.0\.0\.1:(\d{2,5})/g,
    /\bPORT[= ](\d{2,5})/g
  ]
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const port = Number(match[1])
      if (port >= 1 && port <= 65_535) ports.add(port)
    }
  }
  return [...ports]
}

export function detectPackageManager(workspace: string): string {
  if (existsSync(join(workspace, 'pnpm-lock.yaml'))) return 'pnpm'
  if (existsSync(join(workspace, 'yarn.lock'))) return 'yarn'
  if (existsSync(join(workspace, 'bun.lockb'))
      || existsSync(join(workspace, 'bun.lock'))) return 'bun'
  return 'npm'
}

export interface DevServerPlan {
  script: string | null
  command: string | null
  hintedPorts: number[]
  configError: string | null
  /** Explicit preview URL from .ocean/launch.json, when valid. */
  configUrl: string | null
}

export const LAUNCH_CONFIG_RELATIVE_PATH = '.ocean/launch.json'
const LAUNCH_CONFIG_KEYS = ['script', 'port', 'url', 'version', 'configurations'] as const
const SCRIPT_NAME_PATTERN = /^[A-Za-z0-9:_-]+$/

export interface NamedLaunchConfig {
  name: string
  runtimeExecutable: string
  runtimeArgs: string[]
  port?: number
}

/** Named launch entries follow the Claude launch.json format. Arguments are
 * passed directly to spawn and never interpolated into a shell command. */
export function readNamedLaunchConfigs(workspace: string): NamedLaunchConfig[] {
  let raw: unknown
  try { raw = JSON.parse(readFileSync(join(workspace, LAUNCH_CONFIG_RELATIVE_PATH), 'utf8')) }
  catch { return [] }
  if (!raw || typeof raw !== 'object' || !('configurations' in raw)) return []
  const entries = (raw as { configurations: unknown }).configurations
  if (!Array.isArray(entries) || entries.length > 32) throw new Error('Invalid launch configurations.')
  const names = new Set<string>()
  return entries.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid launch configuration.')
    const c = entry as Record<string, unknown>
    if (typeof c.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(c.name)
      || names.has(c.name) || typeof c.runtimeExecutable !== 'string'
      || c.runtimeExecutable.includes('\0')
      || !(isAbsolute(c.runtimeExecutable) || /^[a-zA-Z0-9_.-]+$/.test(c.runtimeExecutable))
      || !Array.isArray(c.runtimeArgs) || c.runtimeArgs.length > 128
      || !c.runtimeArgs.every(arg => typeof arg === 'string' && !arg.includes('\0'))
      || (c.port !== undefined && (!Number.isInteger(c.port) || Number(c.port) < 1 || Number(c.port) > 65535))) {
      throw new Error('Invalid launch configuration.')
    }
    names.add(c.name)
    return { name: c.name, runtimeExecutable: c.runtimeExecutable,
      runtimeArgs: c.runtimeArgs as string[], port: c.port as number | undefined }
  })
}

export interface LaunchConfig {
  script?: string
  /** The file exists but is invalid in any way; starting fails
   *  closed and no value from the file is trusted. */
  invalid: boolean
  port?: number
  url?: string
  error: string | null
}

/**
 * The file behind the Browser tab's Edit configuration menu:
 * `.ocean/launch.json` with optional `script` (a package.json script
 * name overriding dev/start/preview detection), `port` (preview port
 * hint) and `url` (explicit preview URL candidate). Anything invalid
 * — unreadable file, bad JSON, a non-object document, unknown keys,
 * a script that does not exist, a bad port or url — comes back as a
 * stated error and fails closed: no script is planned and starting
 * is refused, rather than silently launching a different server
 * than the user configured. Only a genuinely absent file is not an
 * error.
 */
export function parseLaunchConfig(
  workspace: string,
  scripts: Record<string, string>
): LaunchConfig {
  let raw: string
  try {
    raw = readFileSync(join(workspace, LAUNCH_CONFIG_RELATIVE_PATH), 'utf8')
  } catch (error) {
    // Absent is the normal no-config case; anything else (a
    // directory in its place, no permission, …) is a stated error.
    if ((error as { code?: unknown }).code === 'ENOENT') {
      return { invalid: false, error: null }
    }
    return {
      invalid: true,
      error: `could not be read (${error instanceof Error ? error.message : String(error)})`
    }
  }
  if (!raw.trim()) return { invalid: false, error: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      invalid: true,
      error: `not valid JSON (${error instanceof Error ? error.message : String(error)})`
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { invalid: true, error: 'must contain a JSON object' }
  }
  const record = parsed as Record<string, unknown>
  const errors: string[] = []
  const unknownKeys = Object.keys(record).filter(
    (key) => !(LAUNCH_CONFIG_KEYS as readonly string[]).includes(key))
  if (unknownKeys.length > 0) {
    errors.push(
      `unknown key(s) ${unknownKeys.join(', ')}; supported keys are script, port, url`)
  }
  if (record.configurations !== undefined) {
    try { readNamedLaunchConfigs(workspace) }
    catch (error) { errors.push(error instanceof Error ? error.message : String(error)) }
  }
  const config: LaunchConfig = { invalid: false, error: null }
  if (record.script !== undefined) {
    if (typeof record.script !== 'string' || !record.script) {
      errors.push('script must be a non-empty string')
    } else if (!SCRIPT_NAME_PATTERN.test(record.script)) {
      errors.push(`script "${record.script}" is not a valid script name`)
    } else if (!scripts[record.script]) {
      errors.push(
        `script "${record.script}" does not exist in package.json scripts`)
    } else {
      config.script = record.script
    }
  }
  if (record.port !== undefined) {
    if (typeof record.port !== 'number' || !Number.isInteger(record.port)
        || record.port < 1 || record.port > 65_535) {
      errors.push('port must be an integer between 1 and 65535')
    } else {
      config.port = record.port
    }
  }
  if (record.url !== undefined) {
    let valid = false
    if (typeof record.url === 'string') {
      try {
        const url = new URL(record.url)
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          config.url = record.url.replace(/\/$/, '')
          valid = true
        }
      } catch { /* stated below */ }
    }
    if (!valid) errors.push('url must be an http(s) URL')
  }
  config.error = errors.length > 0 ? errors.join('; ') : null
  config.invalid = config.error !== null
  if (config.invalid) {
    // No partial trust: a file with any problem contributes no
    // script, port or url, even the fields that parsed cleanly.
    delete config.script
    delete config.port
    delete config.url
  }
  return config
}

/** Discover common workspace entry scripts without executing project code. */
export function detectDevServerScripts(workspace: string): DetectedDevServer[] {
  let scripts: Record<string, unknown> = {}
  try {
    const pkg = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'))
    if (pkg.scripts && typeof pkg.scripts === 'object') scripts = pkg.scripts
  } catch { return [] }
  const manager = detectPackageManager(workspace)
  let savedPorts = new Map<string, number>()
  let defaultScript: string | undefined
  let defaultPort: number | undefined
  try {
    const config = JSON.parse(readFileSync(join(workspace, LAUNCH_CONFIG_RELATIVE_PATH), 'utf8'))
    savedPorts = new Map(readNamedLaunchConfigs(workspace)
      .filter(entry => entry.port !== undefined).map(entry => [entry.name, entry.port!]))
    if (typeof config.script === 'string' && Number.isInteger(config.port) && config.port > 0 && config.port <= 65535) {
      defaultScript = config.script
      defaultPort = config.port
    }
  } catch { /* absent, empty or invalid config is reported separately */ }
  return Object.entries(scripts).flatMap(([script, value]) => {
    if (!/^(dev|start|preview|web|gateway|desktop)$/.test(script)
        || !/^[a-zA-Z0-9_-]{1,64}$/.test(script) || typeof value !== 'string' || !value.trim()) return []
    const details = scriptDetails(workspace, value)
    const port = savedPorts.get(script) ?? (defaultScript === script ? defaultPort : undefined)
      ?? details.port
    return [{ script, command: `${manager} run ${script}`, framework: details.framework, port }]
  })
}

/** Save discovered scripts in one write. Existing named entries are preserved. */
export function saveDetectedDevServers(workspace: string, scripts: readonly string[],
  options: { permissionMode: PermissionMode; confirmed?: boolean }): number {
  assertUserActionAllowed(options.permissionMode, options.confirmed, 'Saving dev servers')
  const root = resolveWorkspacePath(workspace, '')
  const detected = detectDevServerScripts(root)
  const requested = [...new Set(scripts)]
  if (requested.some(script => !detected.some(candidate => candidate.script === script)))
    throw new Error('Unknown detected dev server.')
  const configPath = LAUNCH_CONFIG_RELATIVE_PATH
  let config: Record<string, unknown> = { version: '0.0.1' }
  let mtime: number | undefined
  try {
    const opened = readWorkspaceFile(root, configPath)
    if (opened.binary || opened.truncated) throw new Error('Invalid launch configuration.')
    const parsed: unknown = opened.content.trim() ? JSON.parse(opened.content) : { version: '0.0.1' }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid launch configuration.')
    config = parsed as Record<string, unknown>
    mtime = opened.mtimeMs
  } catch (error) {
    if (!['ENOENT', 'PATH_NOT_FOUND'].includes((error as { code?: string }).code ?? '') || existsSync(join(root, configPath))) throw error
  }
  if (config.configurations !== undefined && !Array.isArray(config.configurations))
    throw new Error('Invalid launch configurations.')
  // Validate existing entries before modifying the file.
  if (config.configurations !== undefined) readNamedLaunchConfigs(root)
  const entries = (config.configurations ?? []) as Array<Record<string, unknown>>
  const additions = requested.filter(script => !entries.some(entry => entry.name === script)).map(script => {
    const candidate = detected.find(item => item.script === script)!
    return { name: script, runtimeExecutable: detectPackageManager(root),
      runtimeArgs: ['run', script], ...(candidate.port ? { port: candidate.port } : {}) }
  })
  if (!additions.length) return 0
  if (entries.length + additions.length > 32) throw new Error('Too many launch configurations.')
  writeWorkspaceFile(root, configPath, JSON.stringify({ ...config, configurations: [...entries, ...additions] }, null, 2) + '\n',
    { ...options, ...(mtime === undefined ? { create: true } : { expectedMtimeMs: mtime }) })
  return additions.length
}

export function saveDetectedDevServer(workspace: string, script: string,
  options: { permissionMode: PermissionMode; confirmed?: boolean }): void {
  if (!saveDetectedDevServers(workspace, [script], options))
    throw new Error('A launch configuration with this name already exists.')
}

export function planDevServer(workspace: string): DevServerPlan {
  let scripts: Record<string, string> = {}
  try {
    const pkg = JSON.parse(
      readFileSync(join(workspace, 'package.json'), 'utf8')) as {
        scripts?: Record<string, unknown>
      }
    for (const [name, value] of Object.entries(pkg.scripts ?? {})) {
      if (typeof value === 'string') scripts[name] = value
    }
  } catch { scripts = {} }
  const launch = parseLaunchConfig(workspace, scripts)
  // Any launch.json problem fails closed: no script, no start,
  // with the reason stated — never a silently different server
  // than the user configured, and never a fallback to detection.
  const script = launch.invalid
    ? null
    : launch.script
      ?? DEV_SCRIPT_ORDER.find((name) => scripts[name]) ?? null
  const hinted = new Set<number>()
  if (launch.port) hinted.add(launch.port)
  if (script && scripts[script]) {
    for (const port of portHintsFromText(scripts[script])) hinted.add(port)
  }
  for (const file of CONFIG_FILES) {
    try {
      const text = readFileSync(join(workspace, file), 'utf8')
      for (const port of portHintsFromText(text)) hinted.add(port)
    } catch { /* absent config is normal */ }
  }
  return {
    script,
    command: script
      ? `${detectPackageManager(workspace)} run ${script}` : null,
    hintedPorts: [...hinted],
    configError: launch.error,
    configUrl: launch.url ?? null
  }
}

/** First localhost URL a dev server prints, normalized. */
export function extractLocalUrl(output: string): string | null {
  const match = output.match(
    /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[^\s'")\]]*)?/)
  if (!match) return null
  return match[0].replace(/\/$/, '')
}

function probePort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (value: boolean) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(300)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

interface DevServerSession {
  child: ChildProcess
  script: string
  command: string
  startedAt: number
  output: string
  url: string | null
  failure?: DevServerFailure
}

async function findPortOwner(port: number): Promise<{ processName: string; pid: number } | undefined> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
  if (process.platform === 'win32') {
    const netstat = await run('netstat', ['-ano', '-p', 'tcp'], { timeoutMs: 2_000 })
    const listener = netstat.stdout.split(/\r?\n/).find(line => {
      const match = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i)
      return match && Number(match[1]) === port
    })
    const match = listener?.match(/^\s*TCP\s+\S+:\d+\s+\S+\s+LISTENING\s+(\d+)\s*$/i)
    if (!match) return undefined
    const pid = Number(match[1])
    const task = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeoutMs: 2_000 })
    return { processName: task.stdout.match(/^"([^"]+)"/)?.[1] ?? 'unknown', pid }
  }

  const listeners = await run(
    'lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { timeoutMs: 2_000 }
  )
  const pid = Number(listeners.stdout.trim().split(/\s+/)[0])
  if (!Number.isInteger(pid) || pid < 1) return undefined
  const processInfo = await run('ps', ['-p', String(pid), '-o', 'comm='], { timeoutMs: 2_000 })
  const processName = basename(processInfo.stdout.trim())
  return { processName: processName || 'unknown', pid }
}

export class DevServerManager {
  private readonly sessions = new Map<string, DevServerSession>()

  private sessionKey(root: string, name?: string): string {
    return name ? root + '\0' + name : root
  }

  async info(workspace: string): Promise<DevServerInfo> {
    const root = resolveWorkspacePath(workspace, '')
    const plan = planDevServer(root)
    const ports = [...new Set([...plan.hintedPorts, ...COMMON_DEV_PORTS])]
    const reachable = await Promise.all(ports.map(probePort))
    const candidates: DevServerCandidate[] = ports
      .map((port, index) => ({
        port,
        url: `http://localhost:${port}`,
        source: plan.hintedPorts.includes(port)
          ? 'config' as const : 'probe' as const,
        reachable: reachable[index]
      }))
      .filter((candidate) =>
        candidate.reachable || candidate.source === 'config')
    if (plan.configUrl
        && !candidates.some((candidate) => candidate.url === plan.configUrl)) {
      let port = 0
      try {
        const parsed = new URL(plan.configUrl)
        port = parsed.port
          ? Number(parsed.port)
          : parsed.protocol === 'https:' ? 443 : 80
      } catch { /* validated in parseLaunchConfig */ }
      candidates.unshift({
        port, url: plan.configUrl, source: 'config', reachable: true
      })
    }
    const session = this.sessions.get(root)
    let named: NamedLaunchConfig[] = []
    try { named = readNamedLaunchConfigs(root) } catch { /* reported by configError */ }
    const detected = detectDevServerScripts(root)
    const servers = await Promise.all(named.map(async config => {
      const current = this.sessions.get(this.sessionKey(root, config.name))
      const port = config.port ?? detected.find(item =>
        item.script === config.name && config.runtimeArgs?.[0] === 'run' && config.runtimeArgs?.[1] === item.script
      )?.port ?? undefined
      let failure = current?.failure
      if (current) {
        const outputTail = current.output.slice(-4000)
        const portConflict = port
          && /EADDRINUSE|port\s+\d+\s+is\s+(?:already\s+)?in use/i.test(outputTail)
        // Failure is final only once the process exited; a port
        // conflict line can arrive before the exit code settles.
        if (current.child.exitCode !== null) {
          failure = {
            exitCode: current.child.exitCode,
            outputTail,
            ...(portConflict && port ? {
              portOwner: current.failure?.portOwner ?? await findPortOwner(port)
            } : {})
          }
          current.failure = failure
        }
      }
      return { name: config.name, port,
        running: current && current.child.exitCode === null ? {
          pid: current.child.pid ?? 0, script: current.script, command: current.command,
          url: current.url, startedAt: current.startedAt, outputTail: current.output.slice(-4000),
          ready: current.url ? await probePort(Number(new URL(current.url).port || 80)) : false
        } : null,
        ...(failure ? { failure } : {})
      }
    }))
    return {
      detected,
      servers,
      workspace: root,
      script: plan.script,
      command: plan.command,
      configError: plan.configError,
      candidates,
      running: session && session.child.exitCode === null ? {
        pid: session.child.pid ?? 0,
        script: session.script,
        command: session.command,
        url: session.url,
        startedAt: session.startedAt,
        outputTail: session.output.slice(-4000)
      } : null
    }
  }

  start(options: {
    workspace: string
    permissionMode: PermissionMode
    confirmed?: boolean
    name?: string
    /** Test seam; defaults to the detected package-manager command. */
    commandOverride?: { command: string; args: string[] }
  }): Promise<DevServerInfo> {
    assertUserActionAllowed(
      options.permissionMode, options.confirmed, 'Starting a dev server')
    const root = resolveWorkspacePath(options.workspace, '')
    const key = this.sessionKey(root, options.name)
    const named = options.name ? readNamedLaunchConfigs(root).find(c => c.name === options.name) : undefined
    if (options.name && !named) throw new Error('Unknown launch configuration.')
    const existing = this.sessions.get(key)
    if (existing && existing.child.exitCode === null) {
      return this.info(root)
    }
    const plan = planDevServer(root)
    if (plan.configError) {
      throw new SurfaceError(
        'INVALID_LAUNCH_CONFIG',
        `Invalid ${LAUNCH_CONFIG_RELATIVE_PATH}: ${plan.configError}`)
    }
    if (!plan.script && !options.commandOverride && !named) {
      throw new SurfaceError(
        'NO_DEV_SCRIPT',
        'No dev/start/preview script in the workspace package.json.')
    }
    const pm = detectPackageManager(root)
    const command = options.commandOverride?.command ?? named?.runtimeExecutable ?? pm
    const args = options.commandOverride?.args ?? named?.runtimeArgs
      ?? ['run', plan.script as string]
    const windowsShim = process.platform === 'win32' && Boolean(named)
      && /^(npm|pnpm|yarn|bun)(\.cmd)?$/i.test(command)
    if (windowsShim && args.some(arg => !/^[a-zA-Z0-9_./:@=-]+$/.test(arg))) {
      throw new Error('Unsupported shell characters in Windows package-manager arguments.')
    }
    const child = spawn(command, args, {
      cwd: root,
      env: terminalEnv(),
      detached: process.platform !== 'win32',
      // npm/pnpm/yarn are .cmd shims on Windows and need a shell;
      // command and script both come from fixed allowlists.
      shell: windowsShim || (process.platform === 'win32' && !options.commandOverride && !named),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const session: DevServerSession = {
      child,
      script: named?.name ?? plan.script ?? 'custom',
      command: named || options.commandOverride
        ? `${command} ${args.join(' ')}` : (plan.command as string),
      startedAt: Date.now(),
      output: '',
      url: named?.port ? `http://localhost:${named.port}` : null
    }
    this.sessions.set(key, session)
    const forward = (chunk: Buffer) => {
      session.output = (session.output + chunk.toString('utf8'))
        .slice(-16_000)
      session.url ??= extractLocalUrl(session.output)
    }
    child.stdout?.on('data', forward)
    child.stderr?.on('data', forward)
    child.on('error', (error) => {
      session.output += `\n${error.message}\n`
    })
    child.on('exit', (code) => {
      session.output += `\n[dev server exited: ${code ?? '?'}]\n`
      if (this.sessions.get(key) === session) {
        // Keep the tail readable until the next start replaces it.
        setTimeout(() => {
          if (this.sessions.get(key) === session
              && session.child.exitCode !== null) {
            this.sessions.delete(key)
          }
        }, 30_000).unref?.()
      }
    })
    return this.info(root)
  }

  async stop(workspace: string, name?: string): Promise<DevServerInfo> {
    const root = resolveWorkspacePath(workspace, '')
    const key = this.sessionKey(root, name)
    const session = this.sessions.get(key)
    if (session && session.child.exitCode === null) {
      const pid = session.child.pid
      if (process.platform !== 'win32' && pid) {
        try { process.kill(-pid, 'SIGTERM') } catch {
          session.child.kill('SIGTERM')
        }
      } else {
        session.child.kill('SIGTERM')
      }
      await Promise.race([
        new Promise<void>((resolve) =>
          session.child.once('exit', () => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 3000))
      ])
      if (session.child.exitCode === null) session.child.kill('SIGKILL')
    }
    this.sessions.delete(key)
    return this.info(root)
  }

  async restart(options: {
    workspace: string
    permissionMode: PermissionMode
    confirmed?: boolean
    name?: string
  }): Promise<DevServerInfo> {
    await this.stop(options.workspace, options.name)
    return this.start(options)
  }

  disposeAll(): void {
    for (const key of [...this.sessions.keys()]) {
      const [workspace, name] = key.split('\0')
      void this.stop(workspace, name)
    }
  }
}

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
