import { execFile, spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, statSync, writeFileSync,
  writeSync,
} from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';

/**
 * Dev-server manager shared by every host: the Browser tab server menu
 * and the model-facing preview tool drive the same detection, launch
 * configuration and owned processes. Detection reads the workspace
 * package.json / framework config and probes localhost ports;
 * start/stop/restart own the spawned process. Anything the host cannot
 * do comes back as a structured reason, never a pretend success.
 */

export type DevServerPermissionMode = 'manual' | 'auto' | 'bypass';

export class DevServerError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DevServerError';
  }
}

function resolveWorkspaceRoot(workspace: string): string {
  let root: string;
  try {
    root = realpathSync(workspace);
  } catch {
    throw new DevServerError('WORKSPACE_NOT_FOUND', `Workspace not found: ${workspace}`);
  }
  if (!statSync(root).isDirectory()) {
    throw new DevServerError('WORKSPACE_NOT_FOUND', `Workspace is not a directory: ${workspace}`);
  }
  return resolve(root);
}

const SENSITIVE_ENV = /(TOKEN|SECRET|PASSWORD|API[_-]?KEY|CREDENTIAL)/i;

/** Spawned servers inherit the OS environment, not app secrets. */
export function devServerEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || SENSITIVE_ENV.test(key) || key.startsWith('OCEAN_')) continue;
    env[key] = value;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  if (!env.LANG || /^(C|POSIX)(\.|$)/.test(env.LANG)) env.LANG = 'en_US.UTF-8';
  return env;
}

function assertStartAllowed(
  mode: DevServerPermissionMode, confirmed: boolean | undefined, action: string,
): void {
  if (mode === 'manual' && confirmed !== true) {
    throw new DevServerError(
      'CONFIRMATION_REQUIRED',
      `${action} requires confirmation in manual permission mode.`);
  }
}

interface ExecResult { stdout: string; stderr: string; code: number }

function run(
  command: string, args: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<ExecResult> {
  return new Promise((resolvePromise) => {
    execFile(command, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 15_000,
      maxBuffer: 4 * 1024 * 1024,
      env: devServerEnv(),
    }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === 'number'
        ? (error as { code: number }).code
        : error ? 1 : 0;
      resolvePromise({ stdout: String(stdout), stderr: String(stderr), code });
    });
  });
}

/** Read the launch configuration with its mtime for optimistic writes. */
function readLaunchFile(root: string): { content: string; mtimeMs: number } {
  const file = join(root, '.ocean', 'launch.json');
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new DevServerError('INVALID_LAUNCH_CONFIG', 'Invalid launch configuration.');
    return { content: readFileSync(fd, 'utf8'), mtimeMs: stat.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/**
 * Write the launch configuration: create-only when `create` is set,
 * otherwise the file must still carry `expectedMtimeMs`. The target is
 * fixed to the workspace root launch file, the one exempt path.
 */
function writeLaunchFile(
  root: string, content: string,
  options: { create?: boolean; expectedMtimeMs?: number },
): void {
  const dir = join(root, '.ocean');
  const file = join(dir, 'launch.json');
  if (options.create) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, content, { flag: 'wx' });
    return;
  }
  const fd = openSync(file, 'r+');
  try {
    if (options.expectedMtimeMs !== undefined
        && fstatSync(fd).mtimeMs !== options.expectedMtimeMs) {
      throw new DevServerError(
        'LAUNCH_CONFIG_CHANGED', 'Launch configuration changed on disk; reload and retry.');
    }
    ftruncateSync(fd, 0);
    writeSync(fd, content, 0, 'utf8');
  } finally {
    closeSync(fd);
  }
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

/** Named launch entries from .ocean/launch.json configurations. Arguments
 * are passed directly to spawn and never interpolated into a shell command. */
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
  options: { permissionMode: DevServerPermissionMode; confirmed?: boolean }): number {
  assertStartAllowed(options.permissionMode, options.confirmed, 'Saving dev servers')
  const root = resolveWorkspaceRoot(workspace)
  const detected = detectDevServerScripts(root)
  const requested = [...new Set(scripts)]
  if (requested.some(script => !detected.some(candidate => candidate.script === script)))
    throw new Error('Unknown detected dev server.')
  const configPath = LAUNCH_CONFIG_RELATIVE_PATH
  let config: Record<string, unknown> = { version: '0.0.1' }
  let mtime: number | undefined
  try {
    const opened = readLaunchFile(root)
    if (opened.content.includes('\0')) throw new Error('Invalid launch configuration.')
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
  writeLaunchFile(root, JSON.stringify({ ...config, configurations: [...entries, ...additions] }, null, 2) + '\n',
    mtime === undefined ? { create: true } : { expectedMtimeMs: mtime })
  return additions.length
}

export function saveDetectedDevServer(workspace: string, script: string,
  options: { permissionMode: DevServerPermissionMode; confirmed?: boolean }): void {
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


interface DevServerRegistryEntry {
  workspace: string;
  name?: string;
  pid: number;
  script: string;
  command: string;
  url: string | null;
  startedAt: number;
}

/**
 * Cross-process ownership registry: the Browser tab menu and the model
 * preview tool run in different host processes, so a server started by
 * one must be visible to (and stoppable from) the other. Entries are
 * advisory state only; liveness is always re-probed by pid.
 */
function registryPath(): string {
  return process.env.OCEAN_DEV_SERVER_REGISTRY
    ?? join(homedir(), '.ocean', 'dev-servers.json');
}

function readRegistry(): DevServerRegistryEntry[] {
  try {
    const parsed = JSON.parse(readFileSync(registryPath(), 'utf8'));
    return Array.isArray(parsed) ? parsed.filter(entry =>
      entry && typeof entry.workspace === 'string'
      && Number.isInteger(entry.pid)) : [];
  } catch {
    return [];
  }
}

function writeRegistry(entries: DevServerRegistryEntry[]): void {
  try {
    const file = registryPath();
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(entries, null, 2) + '\n');
  } catch { /* registry is advisory; never fail the operation */ }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function registryEntry(
  root: string, name?: string,
): DevServerRegistryEntry | undefined {
  return readRegistry().find(entry =>
    entry.workspace === root && (entry.name ?? undefined) === name
    && pidAlive(entry.pid));
}

function upsertRegistry(entry: DevServerRegistryEntry): void {
  const entries = readRegistry().filter(item =>
    !(item.workspace === entry.workspace
      && (item.name ?? undefined) === (entry.name ?? undefined))
    && pidAlive(item.pid));
  entries.push(entry);
  writeRegistry(entries);
}

function removeRegistry(root: string, name?: string): void {
  writeRegistry(readRegistry().filter(item =>
    !(item.workspace === root && (item.name ?? undefined) === name)
    && pidAlive(item.pid)));
}

export class DevServerManager {
  private readonly sessions = new Map<string, DevServerSession>()

  private sessionKey(root: string, name?: string): string {
    return name ? root + '\0' + name : root
  }

  async info(workspace: string): Promise<DevServerInfo> {
    const root = resolveWorkspaceRoot(workspace)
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
      const registered = !current || current.child.exitCode !== null
        ? registryEntry(root, config.name) : undefined
      const running = current && current.child.exitCode === null ? {
          pid: current.child.pid ?? 0, script: current.script, command: current.command,
          url: current.url, startedAt: current.startedAt, outputTail: current.output.slice(-4000),
          ready: current.url ? await probePort(Number(new URL(current.url).port || 80)) : false
        } : registered ? {
          pid: registered.pid, script: registered.script,
          command: registered.command, url: registered.url,
          startedAt: registered.startedAt, outputTail: '',
          ready: registered.url
            ? await probePort(Number(new URL(registered.url).port || 80)) : false,
        } : null
      return { name: config.name, port, running,
        ...(failure && !running ? { failure } : {})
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
      } : (() => {
        const registered = registryEntry(root);
        return registered ? {
          pid: registered.pid, script: registered.script,
          command: registered.command, url: registered.url,
          startedAt: registered.startedAt, outputTail: '',
        } : null;
      })()
    }
  }

  start(options: {
    workspace: string
    permissionMode: DevServerPermissionMode
    confirmed?: boolean
    name?: string
    /** Test seam; defaults to the detected package-manager command. */
    commandOverride?: { command: string; args: string[] }
  }): Promise<DevServerInfo> {
    assertStartAllowed(
      options.permissionMode, options.confirmed, 'Starting a dev server')
    const root = resolveWorkspaceRoot(options.workspace)
    const key = this.sessionKey(root, options.name)
    const named = options.name ? readNamedLaunchConfigs(root).find(c => c.name === options.name) : undefined
    if (options.name && !named) throw new Error('Unknown launch configuration.')
    const existing = this.sessions.get(key)
    if (existing && existing.child.exitCode === null) {
      return this.info(root)
    }
    const plan = planDevServer(root)
    if (plan.configError) {
      throw new DevServerError(
        'INVALID_LAUNCH_CONFIG',
        `Invalid ${LAUNCH_CONFIG_RELATIVE_PATH}: ${plan.configError}`)
    }
    if (!plan.script && !options.commandOverride && !named) {
      throw new DevServerError(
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
      env: devServerEnv(),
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
    const register = () => {
      if (child.pid) {
        upsertRegistry({
          workspace: root, name: options.name, pid: child.pid,
          script: session.script, command: session.command,
          url: session.url, startedAt: session.startedAt,
        });
      }
    };
    register();
    const forward = (chunk: Buffer) => {
      session.output = (session.output + chunk.toString('utf8'))
        .slice(-16_000)
      if (!session.url) {
        session.url = extractLocalUrl(session.output)
        if (session.url) register();
      }
    }
    child.stdout?.on('data', forward)
    child.stderr?.on('data', forward)
    child.on('error', (error) => {
      session.output += `\n${error.message}\n`
    })
    child.on('exit', (code) => {
      removeRegistry(root, options.name);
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
    const root = resolveWorkspaceRoot(workspace)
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
    const registered = registryEntry(root, name)
    if (registered) {
      try {
        if (process.platform !== 'win32') process.kill(-registered.pid, 'SIGTERM')
        else process.kill(registered.pid, 'SIGTERM')
      } catch { /* already gone */ }
      removeRegistry(root, name)
    }
    return this.info(root)
  }

  async restart(options: {
    workspace: string
    permissionMode: DevServerPermissionMode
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

