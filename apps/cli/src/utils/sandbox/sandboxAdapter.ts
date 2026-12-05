import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { NormalizedRule } from '@ocean/core/permission-policy';
import { projectSandboxSettings, type SandboxSettingsLayer } from './sandboxConfig.js';

export interface SandboxRuntimeConfig {
  network: { allowedDomains: string[]; deniedDomains: string[]; allowLocalBinding: false };
  filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
  enableWeakerNestedSandbox: false;
  enableWeakerNetworkIsolation: false;
}
export interface SandboxPolicy {
  enabled: boolean;
  config?: SandboxRuntimeConfig;
}
const READ = ['Read', 'file_read', 'local_file_read', 'local_notebook_read'];
const WRITE = ['Edit', 'Write', 'file_edit', 'file_write', 'local_file_edit', 'file_patch', 'NotebookEdit', 'notebook_edit', 'local_notebook_edit'];
const unique = (values: string[]) => [...new Set(values)];
const inside = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

/** Reference rule paths have different semantics from sandbox settings.
 * Accept only rooted literal paths or a recursive suffix. Fail closed for
 * unsupported patterns rather than silently weakening OS-level restrictions. */
export function resolvePathPatternForSandbox(pattern: string, rule: NormalizedRule): string {
  const literal = pattern.endsWith('/**') ? pattern.slice(0, -3) : pattern;
  if (!literal || /[*?[\]{}\\\x00-\x1f]/.test(literal) ||
      literal.split('/').includes('..') || literal.startsWith('!'))
    throw new Error('Sandbox cannot safely project permission pattern: ' + pattern);
  if (literal.startsWith('//')) return path.resolve('/', literal.slice(2));
  if (literal.startsWith('/') && rule.origin?.settingsRoot) return path.resolve(rule.origin.settingsRoot, literal.slice(1));
  if (literal.startsWith('~/') && rule.origin?.homeRoot) return path.resolve(rule.origin.homeRoot, literal.slice(2));
  if (literal.startsWith('./') && rule.origin?.workspaceRoot) return path.resolve(rule.origin.workspaceRoot, literal.slice(2));
  throw new Error('Sandbox requires a rooted permission pattern: ' + pattern);
}

export function convertToSandboxRuntimeConfig(
  workspace: string, cwd: string, home: string, roots: readonly string[], rules: readonly NormalizedRule[],
  protectedSettings: readonly string[], layers: readonly SandboxSettingsLayer[] = [], managedRulesOnly = false,
): SandboxRuntimeConfig {
  const denyRead = ['.ssh', '.aws', '.azure', '.gnupg', '.ocean', '.claude'].map(name => path.join(home, name));
  const denyWrite = [...protectedSettings];
  const writable = unique([workspace, cwd, ...roots].map(p => path.resolve(p)));
  for (const dir of writable) {
    if (dir === path.parse(dir).root || inside(dir, home)) throw new Error('Unsafe sandbox writable root');
    denyWrite.push(...['.ocean', '.claude', '.agents', '.git', 'AGENTS.md', 'CLAUDE.md',
      'HEAD', 'objects', 'refs', 'hooks', 'config'].map(name => path.join(dir, name)));
    denyRead.push(...['.ocean', '.claude', '.env'].map(name => path.join(dir, name)));
  }
  for (const rule of rules) {
    if (rule.action === 'allow') continue;
    const match = /^([^()]+)\(([^()]*)\)$/.exec(rule.pattern);
    const tool = match?.[1] ?? rule.pattern;
    const read = READ.includes(tool);
    const write = WRITE.includes(tool);
    if (!read && !write) {
      if ([...READ, ...WRITE].some(name => rule.regex.test(name)))
        throw new Error('Sandbox cannot project a wildcard file-tool restriction: ' + rule.pattern);
      continue;
    }
    if (!match?.[2] || rule.skill) throw new Error('Sandbox cannot project a whole-tool or skill-specific file restriction: ' + rule.pattern);
    const target = resolvePathPatternForSandbox(match[2], rule);
    if (target === path.parse(target).root) throw new Error('Sandbox cannot project a filesystem-root restriction');
    (read ? denyRead : denyWrite).push(target);
  }
  const projection = projectSandboxSettings(layers, workspace, home, writable, managedRulesOnly);
  return {
    network: { allowedDomains: projection.allowedDomains, deniedDomains: projection.deniedDomains, allowLocalBinding: false },
    filesystem: { denyRead: unique([...denyRead, ...projection.denyRead]), allowRead: [], allowWrite: writable, denyWrite: unique([...denyWrite, ...projection.denyWrite]) },
    enableWeakerNestedSandbox: false, enableWeakerNetworkIsolation: false,
  };
}

export function isSandboxingEnabled(policy: SandboxPolicy): boolean {
  return policy.enabled;
}

/** Only a Host-installed executable may serve as the sandbox boundary. */
export async function getSandboxExecutable(writable: readonly string[]): Promise<string> {
  if (process.platform !== 'darwin' && process.platform !== 'linux')
    throw new Error('Ocean sandbox adapter currently supports macOS/Linux only');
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
  command: string, policy: SandboxPolicy, options: ExecutionOptions, verifyPolicy?: () => void,
): Promise<{ stdout: string; stderr: string }> {
  if (!policy.enabled || !policy.config) throw new Error('Missing required sandbox policy');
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
    return await execFileAsync(process.execPath, [worker, modulePath, settings, command], {
      ...options, encoding: 'utf8', windowsHide: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}
