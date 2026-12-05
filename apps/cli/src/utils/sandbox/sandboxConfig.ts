import * as path from 'node:path';
import type { SandboxPlatform } from './shouldUseSandbox.js';
import type { PermissionSettings, NormalizedRule } from '@ocean/core/permission-policy';
import { normalizeRules } from '@ocean/core/permission-policy';

export type SandboxSettingSource = 'user' | 'project' | 'local' | 'command' | 'session' | 'managed';
export interface SandboxSettingsLayer {
  settings: PermissionSettings;
  sourceRoot: string;
  source: SandboxSettingSource;
}
export interface SandboxProjection {
  allowedDomains: string[];
  deniedDomains: string[];
  denyRead: string[];
  denyWrite: string[];
}
const unique = (items: string[]) => [...new Set(items)];
const contains = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

function object(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error('Unsupported sandbox settings: ' + field);
  }
  return value as Record<string, unknown>;
}
function strings(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 128 ||
      value.some(item => typeof item !== 'string' || !item.length || item.length > 4096 || /[\x00-\x1f]/.test(item)))
    throw new Error('Invalid sandbox settings: ' + field);
  return value;
}
function boolean(value: unknown, field: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new Error('Invalid sandbox settings: ' + field);
  return value;
}

/** Reference sandbox.filesystem settings use ordinary path semantics,
 * unlike settings-relative Read(/path) rules. Support literal paths and
 * a terminal recursive suffix; reject unsupported glob/negation semantics. */
export function resolveSandboxFilesystemPath(pattern: string, sourceRoot: string, home: string): string {
  const literal = pattern.endsWith('/**') ? pattern.slice(0, -3) : pattern;
  if (!literal || /[*?[\]{}\\\x00-\x1f]/.test(literal) ||
      literal.split('/').includes('..') || literal.startsWith('!'))
    throw new Error('Sandbox cannot safely project filesystem setting: ' + pattern);
  const result = literal.startsWith('~/') ? path.resolve(home, literal.slice(2)) :
    literal.startsWith('//') ? path.resolve('/', literal.slice(2)) : path.resolve(sourceRoot, literal);
  if (result === path.parse(result).root) throw new Error('Sandbox cannot project a filesystem-root setting');
  return result;
}

/** Conservative common subset of runtime domain patterns: exact DNS hosts
 * and strict subdomain wildcard. No URLs, ports, IP literals, broad * or
 * malformed labels in this adapter until the pinned runtime is verified. */
function domain(value: string): string {
  const normalized = value.toLowerCase();
  const host = normalized.startsWith('*.') ? normalized.slice(2) : normalized;
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      !/[a-z]/.test(labels.at(-1)!))
    throw new Error('Unsupported sandbox domain pattern: ' + value);
  return normalized;
}

function ruleDomain(rule: NormalizedRule): string | undefined {
  const match = /^(?:WebFetch|web_fetch|web\.get)\(domain:([^()]+)\)$/.exec(rule.pattern);
  return match ? domain(match[1]) : undefined;
}

/** Migrate reference source-aware config projection. Until Workspace Trust
 * exists, only user/managed settings can authorize network destinations;
 * project/local/session/command settings may tighten but never expand.
 * An administrator's managed-only flag is monotonic across managed files.
 * Read exceptions cannot override a deny in the runtime. */
export function projectSandboxSettings(
  layers: readonly SandboxSettingsLayer[], workspace: string, home: string,
  writableRoots: readonly string[], managedRulesOnly: boolean,
): SandboxProjection {
  const parsed = layers.map(layer => {
    const sandbox = object(layer.settings.sandbox,
      ['enabled', 'enabledPlatforms', 'excludedCommands', 'failIfUnavailable', 'autoAllowBashIfSandboxed', 'allowUnsandboxedCommands', 'network', 'filesystem'],
      'sandbox');
    if (sandbox.failIfUnavailable !== undefined && !boolean(sandbox.failIfUnavailable, 'failIfUnavailable') ||
        boolean(sandbox.autoAllowBashIfSandboxed, 'autoAllowBashIfSandboxed') ||
        boolean(sandbox.allowUnsandboxedCommands, 'allowUnsandboxedCommands'))
      throw new Error('Unsupported sandbox settings: weakening or automatic approval');
    const network = object(sandbox.network, ['allowedDomains', 'deniedDomains', 'allowManagedDomainsOnly'], 'network');
    const filesystem = object(sandbox.filesystem, ['denyRead', 'denyWrite', 'allowRead', 'allowWrite', 'allowManagedReadPathsOnly'], 'filesystem');
    return { layer, network, filesystem,
      managedDomainsOnly: boolean(network.allowManagedDomainsOnly, 'allowManagedDomainsOnly'),
      managedReadOnly: boolean(filesystem.allowManagedReadPathsOnly, 'allowManagedReadPathsOnly') };
  });
  const managedDomainsOnly = managedRulesOnly || parsed.some(p => p.layer.source === 'managed' && p.managedDomainsOnly);
  const managedReadOnly = managedRulesOnly || parsed.some(p => p.layer.source === 'managed' && p.managedReadOnly);
  const output: SandboxProjection = { allowedDomains: [], deniedDomains: [], denyRead: [], denyWrite: [] };
  for (const { layer, network, filesystem } of parsed) {
    const trusted = layer.source === 'managed' || layer.source === 'user';
    const canAllowNetwork = trusted && (!managedDomainsOnly || layer.source === 'managed');
    const allowed = strings(network.allowedDomains, 'allowedDomains').map(domain);
    const denied = strings(network.deniedDomains, 'deniedDomains').map(domain);
    if (canAllowNetwork) output.allowedDomains.push(...allowed);
    output.deniedDomains.push(...denied);
    const rules = normalizeRules(layer.settings, { settingsRoot: layer.sourceRoot, workspaceRoot: workspace, homeRoot: home });
    for (const rule of rules) {
      const value = ruleDomain(rule);
      if (!value) continue;
      if (rule.action === 'deny' || rule.action === 'ask') output.deniedDomains.push(value);
      else if (canAllowNetwork && !rule.skill) output.allowedDomains.push(value);
    }
    const resolve = (value: string) => resolveSandboxFilesystemPath(value, layer.sourceRoot, home);
    output.denyRead.push(...strings(filesystem.denyRead, 'denyRead').map(resolve));
    output.denyWrite.push(...strings(filesystem.denyWrite, 'denyWrite').map(resolve));
    // SRT allowRead is an exception to denyRead. Do not allow such an
    // override until rule precedence and alias containment are certified.
    const readExceptions = strings(filesystem.allowRead, 'allowRead');
    if (readExceptions.length && (!managedReadOnly || layer.source === 'managed'))
      throw new Error('Unsupported sandbox settings: allowRead exceptions');
    for (const target of strings(filesystem.allowWrite, 'allowWrite').map(resolve)) {
      // An allowWrite config cannot create an additional working-root grant.
      // The existing canonical root set already covers these paths.
      if (!writableRoots.some(root => contains(root, target)))
        throw new Error('Sandbox allowWrite requires an approved working root: ' + target);
    }
  }
  return {
    allowedDomains: unique(output.allowedDomains).sort(),
    deniedDomains: unique(output.deniedDomains).sort(),
    denyRead: unique(output.denyRead),
    denyWrite: unique(output.denyWrite),
  };
}

export interface SandboxRuntimeConfig {
  network: { allowedDomains: string[]; deniedDomains: string[]; allowLocalBinding: false };
  filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
  enableWeakerNestedSandbox: false;
  enableWeakerNetworkIsolation: false;
}
/** Intersect all explicit platform lists, so no layer can widen a restriction. */
export function getEnabledSandboxPlatforms(layers: readonly SandboxSettingsLayer[]): SandboxPlatform[] | undefined {
  const valid: SandboxPlatform[] = ['macos', 'windows', 'wsl', 'linux', 'unknown'];
  let result: SandboxPlatform[] | undefined;
  for (const layer of layers) {
    const raw = layer.settings.sandbox?.enabledPlatforms;
    if (raw === undefined) continue;
    if (!Array.isArray(raw) || raw.length > valid.length || raw.some(value => !valid.includes(value)))
      throw new Error('Invalid sandbox.enabledPlatforms');
    const allowed = new Set<SandboxPlatform>(raw);
    result = (result ?? valid).filter(platform => allowed.has(platform));
  }
  return result;
}

/** Reference excludes are advisory. Ocean records them only to refuse a
 * requested sandbox exception until exact one-shot approval is bound. */
export function getSandboxExcludedCommands(layers: readonly SandboxSettingsLayer[]): string[] {
  const patterns = unique(layers.flatMap(layer => strings(layer.settings.sandbox?.excludedCommands, 'excludedCommands')));
  if (patterns.length > 128 || patterns.some(pattern => pattern.length > 256 || (pattern.match(/\*/g) ?? []).length > 3))
    throw new Error('Unsupported sandbox.excludedCommands pattern complexity');
  return patterns;
}

export interface SandboxPolicy {
  enabled: boolean;
  excludedCommands?: readonly string[];
  enabledPlatforms?: readonly SandboxPlatform[];
  config?: SandboxRuntimeConfig;
}
const READ = ['Read', 'file_read', 'local_file_read', 'local_notebook_read'];
const WRITE = ['Edit', 'Write', 'file_edit', 'file_write', 'local_file_edit', 'file_patch', 'NotebookEdit', 'notebook_edit', 'local_notebook_edit'];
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
  // The execution cwd is not itself a source of authority. Only the Host's
  // workspace and separately approved working roots can authorize writes.
  const approved = unique([workspace, ...roots].map(p => path.resolve(p)));
  if (!approved.some(root => contains(root, path.resolve(cwd))))
    throw new Error('Sandbox cwd requires an approved working root');
  const writable = unique([workspace, cwd, ...roots].map(p => path.resolve(p)));
  for (const dir of writable) {
    if (dir === path.parse(dir).root || contains(dir, home)) throw new Error('Unsafe sandbox writable root');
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

