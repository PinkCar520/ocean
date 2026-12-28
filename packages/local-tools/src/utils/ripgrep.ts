// Reference module: restored-src/src/utils/ripgrep.ts.
// Complete source file is the migration input. Node Host adaptation removes
// Bun embedding and vendor telemetry/signing. Native binary is a locked
// package dependency, never a workspace/PATH executable or JS fallback.
import type { ChildProcess, ExecFileException } from 'node:child_process'
import { execFile, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { StringDecoder } from 'node:string_decoder'
import { recordDiagnosticEvent } from '../host.js'

type RipgrepConfig = { mode: 'builtin'; command: string; args: string[]; argv0?: string }
function memoize<A extends unknown[], R>(fn: (...args: A) => R, key?: (...args: A) => unknown): (...args: A) => R {
  const cache = new Map<unknown, R>()
  return (...args) => {
    const id = key ? key(...args) : args[0]
    if (cache.has(id)) return cache.get(id)!
    const value = fn(...args)
    cache.set(id, value)
    return value
  }
}
/**
 * Resolve @vscode/ripgrep from this package's own tree. import-meta is
 * empty when Desktop bundles the workspace host to CommonJS, which made
 * createRequire(import-meta.url) throw and broke grep/glob in local
 * runs. Anchor instead at this module (stack frame in ESM hosts,
 * __filename in CommonJS hosts), then walk ancestors of the entry/cwd
 * for the workspace and packaged node_modules layouts — the same
 * pattern as @ocean/core's tokenizer. Anchoring at the real package
 * location is what makes the pnpm virtual store resolvable.
 */
function ripgrepRequire(): NodeRequire {
  const anchors: string[] = []
  const stack = new Error().stack ?? ''
  for (const line of stack.split('\n').slice(1)) {
    const url = line.match(/file:\/\/[^\s)]+/)
    if (url) { anchors.push(url[0].replace(/:\d+:\d+$/, '')); break }
    const plain = line.match(/\((\/[^\s)]+|[A-Za-z]:\\[^\s)]+)\)/)
    if (plain) { anchors.push(pathToFileURL(plain[1].replace(/:\d+:\d+$/, '')).href); break }
  }
  if (typeof __filename !== 'undefined') anchors.push(pathToFileURL(__filename).href)
  const suffixes = [
    path.join('packages', 'local-tools', 'dist', 'utils', 'ripgrep.js'),
    path.join('node_modules', '@ocean', 'local-tools', 'dist', 'utils', 'ripgrep.js'),
  ]
  const starts = [process.cwd(), process.argv[1] ? path.dirname(process.argv[1]) : undefined]
  for (const start of starts) {
    if (!start) continue
    let dir = start
    for (;;) {
      for (const suffix of suffixes) anchors.push(pathToFileURL(path.join(dir, suffix)).href)
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  let lastError: unknown
  for (const anchor of anchors) {
    try {
      const require = createRequire(anchor)
      require.resolve('@vscode/ripgrep')
      return require
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}
const getRipgrepConfig = memoize((): RipgrepConfig => {
  const require = ripgrepRequire()
  const packageEntry = require.resolve('@vscode/ripgrep')
  const resolveBinary = createRequire(packageEntry).resolve
  const platform = '@vscode/ripgrep-' + process.platform + '-' + process.arch
  const command = resolveBinary(platform + '/bin/' + (process.platform === 'win32' ? 'rg.exe' : 'rg'))
  if (!path.isAbsolute(command)) throw new Error('Ripgrep package did not resolve an absolute executable.')
  return { mode: 'builtin', command, args: ['--no-config', '--color=never'] }
})
function getPlatform(): string {
  return process.platform === 'linux' && process.env.WSL_DISTRO_NAME ? 'wsl' : process.platform
}
function targets(target: string | readonly string[]): readonly string[] {
  const values = typeof target === 'string' ? [target] : target
  if (!values.length) throw new Error('Ripgrep requires an explicit search target.')
  return values
}
function searchTimeoutMs(): number {
  const configured = Number(process.env.OCEAN_GLOB_TIMEOUT_SECONDS)
  return Number.isFinite(configured) && configured > 0
    ? Math.min(300_000, Math.max(1000, configured * 1000))
    : getPlatform() === 'wsl' ? 60_000 : 20_000
}

export function ripgrepCommand(): {
  rgPath: string
  rgArgs: string[]
  argv0?: string
} {
  const config = getRipgrepConfig()
  return {
    rgPath: config.command,
    rgArgs: config.args,
    argv0: config.argv0,
  }
}

const MAX_BUFFER_SIZE = 20_000_000 // 20MB; large monorepos can have 200k+ files

/**
 * Check if an error is EAGAIN (resource temporarily unavailable).
 * This happens in resource-constrained environments (Docker, CI) when
 * ripgrep tries to spawn too many threads.
 */
function isEagainError(stderr: string): boolean {
  return (
    stderr.includes('os error 11') ||
    stderr.includes('Resource temporarily unavailable')
  )
}

/**
 * Custom error class for ripgrep timeouts.
 * This allows callers to distinguish between "no matches" and "timed out".
 */
export class RipgrepTimeoutError extends Error {
  constructor(
    message: string,
    public readonly partialResults: string[],
  ) {
    super(message)
    this.name = 'RipgrepTimeoutError'
  }
}

function ripGrepRaw(
  args: string[],
  target: string | readonly string[],
  abortSignal: AbortSignal,
  callback: (
    error: ExecFileException | null,
    stdout: string,
    stderr: string,
  ) => void,
  singleThread = false,
  cwd?: string,
): ChildProcess {
  const { rgPath, rgArgs } = ripgrepCommand()
  abortSignal.throwIfAborted()
  const threadArgs = singleThread ? ['-j', '1'] : []
  const fullArgs = [...rgArgs, ...threadArgs, ...args, '--', ...targets(target)]
  const child = execFile(rgPath, fullArgs, {
    cwd, maxBuffer: MAX_BUFFER_SIZE, signal: abortSignal,
    timeout: searchTimeoutMs(), windowsHide: true,
    killSignal: process.platform === 'win32' ? undefined : 'SIGKILL',
  }, callback)
  // No interactive stdin or implicit terminal input. The explicit '-' target
  // therefore validates an expression against an empty stream safely.
  child.stdin?.end()
  return child
}

/**
 * Stream-count lines from `rg --files` without buffering stdout.
 *
 * On large repos (e.g. 247k files, 16MB of paths), calling `ripGrep()` just
 * to read `.length` materializes the full stdout string plus a 247k-element
 * array. This counts newline bytes per chunk instead; peak memory is one
 * stream chunk (~64KB).
 *
 * Intentionally minimal: the only caller is telemetry (countFilesRoundedRg),
 * which swallows all errors. No EAGAIN retry, no stderr capture, no internal
 * timeout (callers pass AbortSignal.timeout; spawn's signal option kills rg).
 */
async function ripGrepFileCount(
  args: string[],
  target: string | readonly string[],
  abortSignal: AbortSignal,
): Promise<number> {
  const { rgPath, rgArgs, argv0 } = ripgrepCommand()

  return new Promise<number>((resolve, reject) => {
    const child = spawn(rgPath, [...rgArgs, ...args, '--', ...targets(target)], {
      argv0,
      signal: abortSignal,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    let lines = 0
    child.stdout?.on('data', (chunk: Buffer) => {
      for (const byte of chunk) if (byte === 10) lines++
    })

    // On Windows, both 'close' and 'error' can fire for the same process.
    let settled = false
    child.on('close', code => {
      if (settled) return
      settled = true
      if (code === 0 || code === 1) resolve(lines)
      else reject(new Error(`rg --files exited ${code}`))
    })
    child.on('error', err => {
      if (settled) return
      settled = true
      reject(err)
    })
  })
}

/**
 * Stream lines from ripgrep as they arrive, calling `onLines` per stdout chunk.
 *
 * Unlike `ripGrep()` which buffers the entire stdout, this flushes complete
 * lines as soon as each chunk arrives — first results paint while rg is still
 * walking the tree (the fzf `change:reload` pattern). Partial trailing lines
 * are carried across chunk boundaries.
 *
 * Callers that want to stop early (e.g. after N matches) should abort the
 * signal — spawn's signal option kills rg. No EAGAIN retry, no internal
 * timeout, stderr is ignored; interactive callers own recovery.
 */
export async function ripGrepStream(
  args: string[],
  target: string | readonly string[],
  abortSignal: AbortSignal,
  onLines: (lines: string[]) => void,
): Promise<void> {
  const { rgPath, rgArgs, argv0 } = ripgrepCommand()

  return new Promise<void>((resolve, reject) => {
    const child = spawn(rgPath, [...rgArgs, ...args, '--', ...targets(target)], {
      argv0,
      signal: abortSignal,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    const stripCR = (l: string) => (l.endsWith('\r') ? l.slice(0, -1) : l)
    let remainder = ''
    const decoder = new StringDecoder('utf8')
    child.stdout?.on('data', (chunk: Buffer) => {
      const data = remainder + decoder.write(chunk)
      const lines = data.split('\n')
      remainder = lines.pop() ?? ''
      if (lines.length) onLines(lines.map(stripCR))
    })

    // On Windows, both 'close' and 'error' can fire for the same process.
    let settled = false
    child.on('close', code => {
      if (settled) return
      // Abort races close — don't flush a torn tail from a killed process.
      // Promise still settles: spawn's signal option fires 'error' with
      // AbortError → reject below.
      settled = true
      if (abortSignal.aborted) { reject(abortSignal.reason ?? new Error('Ripgrep cancelled')); return }
      if (code === 0 || code === 1) {
        remainder += decoder.end()
        if (remainder) onLines([stripCR(remainder)])
        resolve()
      } else {
        reject(new Error(`ripgrep exited with code ${code}`))
      }
    })
    child.on('error', err => {
      if (settled) return
      settled = true
      reject(err)
    })
  })
}

export async function ripGrep(
  args: string[],
  target: string | readonly string[],
  abortSignal: AbortSignal,
  options: { cwd?: string; delimiter?: '\n' | '\0' } = {},
): Promise<string[]> {
  abortSignal.throwIfAborted()
  // Resolve the locked native executable before starting the request.
  ripgrepCommand()
  void testRipgrepOnFirstUse().catch(() => {})
  const split = (stdout: string) => stdout.split(options.delimiter ?? '\n')
    .map(line => options.delimiter === '\0' ? line : line.replace(/\r$/, ''))
    .filter(Boolean)
  return new Promise((resolve, reject) => {
    const handleResult = (
      error: ExecFileException | null,
      stdout: string,
      stderr: string,
      isRetry: boolean,
    ): void => {
      if (abortSignal.aborted) {
        reject(abortSignal.reason ?? new Error('Ripgrep cancelled'))
        return
      }
      if (!error || error.code === 1) {
        resolve(split(stdout))
        return
      }
      if (!isRetry && isEagainError(stderr)) {
        recordDiagnosticEvent('ripgrep.retry', { reason: 'EAGAIN' })
        ripGrepRaw(args, target, abortSignal, (e, out, err) => handleResult(e, out, err, true), true, options.cwd)
        return
      }
      const isTimeout = error.killed === true && (error.signal === 'SIGTERM' || error.signal === 'SIGKILL')
      const overflow = error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      recordDiagnosticEvent('ripgrep.failure', {
        code: typeof error.code === 'number' ? String(error.code) : String(error.code ?? 'unknown'),
        timeout: isTimeout, overflow,
      })
      // Do not turn invalid patterns, IO failures, timeouts, or incomplete
      // output into a successful empty/partial result.
      if (isTimeout) {
        reject(new RipgrepTimeoutError('Ripgrep search timed out. Narrow the path or pattern.', split(stdout).slice(0, -1)))
      } else if (overflow) {
        reject(new Error('Ripgrep output exceeded the 20 MB limit. Narrow the search.'))
      } else {
        reject(new Error('Ripgrep failed (' + String(error.code ?? error.signal ?? 'unknown') + '): ' + stderr.slice(0, 1000)))
      }
    }
    ripGrepRaw(args, target, abortSignal, (error, stdout, stderr) => handleResult(error, stdout, stderr, false), false, options.cwd)
  })
}

/**
 * Count files in a directory recursively using ripgrep and round to the nearest power of 10 for privacy
 *
 * This is much more efficient than using native Node.js methods for counting files
 * in large directories since it uses ripgrep's highly optimized file traversal.
 *
 * @param path Directory path to count files in
 * @param abortSignal AbortSignal to cancel the operation
 * @param ignorePatterns Optional additional patterns to ignore (beyond .gitignore)
 * @returns Approximate file count rounded to the nearest power of 10
 */
export const countFilesRoundedRg = memoize(
  async (
    dirPath: string,
    abortSignal: AbortSignal,
    ignorePatterns: string[] = [],
  ): Promise<number | undefined> => {
    // Skip file counting if we're in the home directory to avoid triggering
    // macOS TCC permission dialogs for Desktop, Downloads, Documents, etc.
    if (path.resolve(dirPath) === path.resolve(homedir())) {
      return undefined
    }

    try {
      // Build ripgrep arguments:
      // --files: List files that would be searched (rather than searching them)
      // --count: Only print a count of matching lines for each file
      // --no-ignore-parent: Don't respect ignore files in parent directories
      // --hidden: Search hidden files and directories
      const args = ['--files', '--hidden']

      // Add ignore patterns if provided
      ignorePatterns.forEach(pattern => {
        args.push('--glob', `!${pattern}`)
      })

      const count = await ripGrepFileCount(args, dirPath, abortSignal)

      // Round to nearest power of 10 for privacy
      if (count === 0) return 0

      const magnitude = Math.floor(Math.log10(count))
      const power = Math.pow(10, magnitude)

      // Round to nearest power of 10
      // e.g., 8 -> 10, 42 -> 100, 350 -> 100, 750 -> 1000
      return Math.round(count / power) * power
    } catch (error) {
      // AbortSignal.timeout firing is expected on large/slow repos, not an error.
      if ((error as Error)?.name !== 'AbortError') recordDiagnosticEvent('ripgrep.count.failure', {})
    }
  },
  // lodash memoize's default resolver only uses the first argument.
  // ignorePatterns affect the result, so include them in the cache key.
  // abortSignal is intentionally excluded — it doesn't affect the count.
  (dirPath, _abortSignal, ignorePatterns = []) =>
    `${dirPath}|${ignorePatterns.join(',')}`,
)

// Singleton to store ripgrep availability status
let ripgrepStatus: {
  working: boolean
  lastTested: number
  config: RipgrepConfig
} | null = null

/**
 * Get ripgrep status and configuration info
 * Returns current configuration immediately, with working status if available
 */
export function getRipgrepStatus(): {
  mode: 'system' | 'builtin' | 'embedded'
  path: string
  working: boolean | null // null if not yet tested
} {
  const config = getRipgrepConfig()
  return {
    mode: config.mode,
    path: config.command,
    working: ripgrepStatus?.working ?? null,
  }
}

/**
 * Test ripgrep availability on first use and cache the result
 */
const testRipgrepOnFirstUse = memoize(async (): Promise<void> => {
  if (ripgrepStatus !== null) return
  const config = getRipgrepConfig()
  const working = await new Promise<boolean>(resolve => {
    execFile(config.command, [...config.args, '--version'], { timeout: 5000, windowsHide: true }, (error, stdout) =>
      resolve(!error && stdout.startsWith('ripgrep ')))
  })
  ripgrepStatus = { working, lastTested: Date.now(), config }
  recordDiagnosticEvent('ripgrep.availability', { working })
})
