import { execFile, type ChildProcess } from 'node:child_process';
import { access, lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { sandboxEnvPassthrough, type SandboxConfig } from './config.js';
import { buildSandboxEnv } from './env.js';
import { getSandboxPlatform, getSandboxUnavailableReason } from './platform.js';

/**
 * Directory holding this package's built files (worker.js,
 * native/ocean-sandbox-helper). import-meta is empty when Desktop
 * bundles the workspace host to CommonJS, so resolving these paths
 * from import-meta.url threw and sandboxed commands could not start.
 * Anchor at this module (stack frame in ESM hosts, __filename in
 * CommonJS hosts), then walk ancestors of the entry/cwd for the
 * workspace and packaged node_modules layouts; the first candidate
 * that actually contains worker.js wins.
 */
export function sandboxPackageFile(relative: string): string {
  const dirs: string[] = [];
  const stack = new Error().stack ?? '';
  for (const line of stack.split('\n').slice(1)) {
    const url = line.match(/file:\/\/[^\s)]+/);
    if (url) { dirs.push(path.dirname(fileURLToPath(url[0].replace(/:\d+:\d+$/, '')))); break; }
    const plain = line.match(/\((\/[^\s)]+|[A-Za-z]:\\[^\s)]+)\)/);
    if (plain) { dirs.push(path.dirname(plain[1].replace(/:\d+:\d+$/, ''))); break; }
  }
  if (typeof __filename !== 'undefined') dirs.push(path.dirname(__filename));
  const suffixes = [
    path.join('packages', 'sandbox', 'dist'),
    path.join('node_modules', '@ocean', 'sandbox', 'dist'),
    path.join('node_modules', '@ocean', 'local-tools', 'node_modules', '@ocean', 'sandbox', 'dist'),
  ];
  const starts = [process.cwd(), process.argv[1] ? path.dirname(process.argv[1]) : undefined];
  for (const start of starts) {
    if (!start) continue;
    let dir = start;
    for (;;) {
      for (const suffix of suffixes) dirs.push(path.join(dir, suffix));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const dist = dirs.find(dir => existsSync(path.join(dir, 'worker.js'))) ?? dirs[0] ?? process.cwd();
  return path.join(dist, relative);
}

const inside = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

/** Resolve the native Linux sandbox helper. It ships with this package
 * (dist/native/ocean-sandbox-helper, compiled from
 * native/ocean-sandbox-helper.c at build time); OCEAN_SANDBOX_HELPER
 * may point at an explicit trusted build for development and CI. The
 * helper is the security boundary, so it must not be writable by
 * group/other or live inside a writable root. On macOS the backend is
 * /usr/bin/sandbox-exec and no helper is needed, but an explicitly
 * configured helper is still validated so a broken configuration fails
 * closed instead of being silently ignored. */
export async function resolveSandboxHelper(writable: readonly string[]): Promise<string | undefined> {
  const platform = getSandboxPlatform();
  const unavailable = getSandboxUnavailableReason(platform);
  if (unavailable) throw new Error('Sandbox unavailable: ' + unavailable);
  const configured = process.env.OCEAN_SANDBOX_HELPER;
  if (platform.platform === 'macos' && !configured) return undefined;
  const candidate = configured
    ? (path.isAbsolute(configured) ? configured : undefined)
    : sandboxPackageFile(path.join('native', 'ocean-sandbox-helper'));
  if (!candidate)
    throw new Error('Sandbox enabled: OCEAN_SANDBOX_HELPER must be an absolute trusted helper path');
  let executable: string;
  try {
    executable = await realpath(candidate);
    const info = await lstat(executable);
    if (!info.isFile() || (info.mode & 0o022) !== 0 ||
        writable.some(dir => inside(dir, executable) || inside(dir, candidate)))
      throw new Error('Unsafe sandbox helper executable');
    await access(executable, constants.X_OK);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Unsafe')) throw error;
    throw new Error('Sandbox enabled but helper is unavailable: ' + candidate +
      ' (build @ocean/sandbox so dist/native/ocean-sandbox-helper exists, or set OCEAN_SANDBOX_HELPER)');
  }
  return executable;
}

export interface SandboxRunOptions {
  cwd: string;
  timeout: number;
  maxBuffer: number;
  signal?: AbortSignal;
  /** Called after the policy is pinned and before execution starts;
   * throw to abort if the host policy changed in the meantime. */
  verifyPolicy?: () => void;
  /** Observe the running child (progress reporting). The returned
   * promise must settle with the child's result. */
  observe?: (pending: Promise<{ stdout: string; stderr: string }> & { child: ChildProcess }) => Promise<{ stdout: string; stderr: string }>;
}

const execFileAsync = promisify(execFile);

/** Run a shell command inside the OS sandbox. Fails closed: any setup
 * error rejects and the command never runs unsandboxed. */
export async function runSandboxedCommand(
  command: string, config: SandboxConfig, options: SandboxRunOptions,
): Promise<{ stdout: string; stderr: string }> {
  const helperPath = await resolveSandboxHelper(config.filesystem.allowWrite);
  options.signal?.throwIfAborted();
  const base = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(base, 'ocean-sandbox-'));
  const writableTmp = await mkdtemp(path.join(base, 'ocean-sandbox-tmp-'));
  try {
    // Resolve the sandbox environment here, on the host: the worker
    // and the sandboxed command only ever see this built-from-empty
    // map, never the host process environment (which holds platform
    // and provider keys). Passthrough values travel in the private
    // settings file, not in any process environment.
    const env = buildSandboxEnv(process.env, {
      sandboxHome: writableTmp, passthrough: sandboxEnvPassthrough(config),
    });
    const settings = path.join(dir, 'settings.json');
    await writeFile(settings, JSON.stringify({ config, helperPath, writableTmp, env }), { flag: 'wx', mode: 0o600 });
    options.verifyPolicy?.();
    options.signal?.throwIfAborted();
    const worker = sandboxPackageFile('worker.js');
    const child = execFileAsync(
      process.execPath, [worker, settings, command],
      { cwd: options.cwd, timeout: options.timeout, maxBuffer: options.maxBuffer,
        signal: options.signal, encoding: 'utf8', windowsHide: true,
        // The worker itself also runs with a minimal environment, so
        // host keys are not readable through its /proc entry either.
        env: { PATH: env.PATH, TMPDIR: writableTmp } },
    ) as Promise<{ stdout: string; stderr: string }> & { child: ChildProcess };
    return await (options.observe ? options.observe(child) : child);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await rm(writableTmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export type { ChildProcess };
