import { execFile } from 'node:child_process';
import { observeShellProgress, type ShellProgressListener } from '../../tools/shellProgress.js';
import { promisify } from 'node:util';
import { access, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { SandboxPolicy } from './sandboxConfig.js';
import { getSandboxPlatform, getSandboxUnavailableReason, shouldUseSandbox } from './shouldUseSandbox.js';
export { convertToSandboxRuntimeConfig, resolvePathPatternForSandbox } from './sandboxConfig.js';
export type { SandboxPolicy, SandboxRuntimeConfig } from './sandboxConfig.js';

const inside = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

export function isSandboxingEnabled(policy: SandboxPolicy): boolean {
  return policy.enabled;
}

/** Only a Host-installed executable may serve as the sandbox boundary. */
export async function getSandboxExecutable(writable: readonly string[]): Promise<string> {
  const unavailable = getSandboxUnavailableReason(getSandboxPlatform());
  if (unavailable) throw new Error('Sandbox unavailable: ' + unavailable);
  const configured = process.env.OCEAN_SANDBOX_RUNTIME;
  if (!configured || !path.isAbsolute(configured))
    throw new Error('Sandbox enabled: configure OCEAN_SANDBOX_RUNTIME with an absolute trusted srt executable path');
  const executable = await realpath(configured);
  const info = await lstat(executable);
  if (!info.isFile() || (info.mode & 0o022) !== 0 ||
      writable.some(dir => inside(dir, executable) || inside(dir, configured)))
    throw new Error('Unsafe sandbox runtime executable');
  await access(executable, constants.X_OK);
  return executable;
}

/** Pin the external Host installation to the inspected library release.
 * Do not silently import a different runtime or a workspace package. */
export const SANDBOX_RUNTIME_VERSION = '0.0.83';
export async function resolveSandboxRuntimeModule(writable: readonly string[]): Promise<string> {
  const executable = await getSandboxExecutable(writable);
  if (path.basename(executable) !== 'cli.js' || path.basename(path.dirname(executable)) !== 'dist')
    throw new Error('Sandbox runtime must be an installed @anthropic-ai/sandbox-runtime package');
  const dist = path.dirname(executable);
  const packageRoot = path.dirname(dist);
  const manifestPath = path.join(packageRoot, 'package.json');
  const modulePath = path.join(dist, 'index.js');
  for (const candidate of [packageRoot, dist, manifestPath, modulePath]) {
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || (info.mode & 0o022) !== 0 ||
        await realpath(candidate) !== candidate || writable.some(dir => inside(dir, candidate)))
      throw new Error('Unsafe sandbox runtime package');
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.name !== '@anthropic-ai/sandbox-runtime' || manifest.version !== SANDBOX_RUNTIME_VERSION)
    throw new Error('Sandbox runtime requires @anthropic-ai/sandbox-runtime@' + SANDBOX_RUNTIME_VERSION);
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) throw new Error('Sandbox runtime requires Node.js >=22.12');
  return modulePath;
}

interface ExecutionOptions {
  cwd: string; timeout: number; maxBuffer: number; signal?: AbortSignal;
}
const execFileAsync = promisify(execFile);
export async function wrapWithSandbox(
  command: string, policy: SandboxPolicy, options: ExecutionOptions, verifyPolicy?: () => void, progress?: ShellProgressListener,
): Promise<{ stdout: string; stderr: string }> {
  if (!shouldUseSandbox({ command }, policy) || !policy.config) throw new Error('Missing required sandbox policy');
  const config = policy.config;
  const modulePath = await resolveSandboxRuntimeModule(config.filesystem.allowWrite);
  options.signal?.throwIfAborted();
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'ocean-sandbox-'));
  try {
    const settings = path.join(dir, 'settings.json');
    await writeFile(settings, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
    verifyPolicy?.();
    options.signal?.throwIfAborted();
    const worker = fileURLToPath(new URL('./sandboxRuntimeWorker.js', import.meta.url));
    return await observeShellProgress(execFileAsync(process.execPath, [worker, modulePath, settings, command], {
      ...options, encoding: 'utf8', windowsHide: true,
    }), progress);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}
