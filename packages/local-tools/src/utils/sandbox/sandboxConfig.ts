import * as path from 'node:path';
import type { SandboxConfig, SandboxPlatform } from '@ocean/sandbox';
export type { SandboxConfig };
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
  envPassthrough: string[];
  /** Explicit settings that were not honored (names only, never
   * values), so a dropped grant is visible instead of silent. */
  warnings: string[];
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

/** Sandbox filesystem settings use ordinary path semantics,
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
 * malformed labels in this adapter. */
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

/** Source-aware config projection. Until Workspace Trust
 * exists, only user/managed settings can authorize network destinations;
 * project/local/session/command settings may tighten but never expand.
 * An administrator's managed-only flag is monotonic across managed files.
 * Read exceptions cannot override a deny in the runtime.
 * Env passthrough is decoupled from the network switches:
 * allowManagedDomainsOnly restricts domains only and never drops a
 * user/managed passthrough grant. The one managed tightening that
 * drops a user grant is allowManagedPermissionRulesOnly (managed
 * rules exclusively), and that drop — like an untrusted layer naming
 * a variable — is reported in `warnings`, never silent. */
export function projectSandboxSettings(
  layers: readonly SandboxSettingsLayer[], workspace: string, home: string,
  writableRoots: readonly string[], managedRulesOnly: boolean,
): SandboxProjection {
  const parsed = layers.map(layer => {
    const sandbox = object(layer.settings.sandbox,
      ['enabled', 'enabledPlatforms', 'excludedCommands', 'failIfUnavailable', 'autoAllowBashIfSandboxed', 'allowUnsandboxedCommands', 'network', 'filesystem', 'env'],
      'sandbox');
    // failIfUnavailable is a tightening switch (issue 6): true requires
    // the sandbox and refuses shell where none exists; false is the
    // explicit default and never loosens another layer's true (see
    // getSandboxFailIfUnavailable). Automatic-approval weakenings stay
    // unsupported.
    boolean(sandbox.failIfUnavailable, 'failIfUnavailable');
    if (boolean(sandbox.autoAllowBashIfSandboxed, 'autoAllowBashIfSandboxed') ||
        boolean(sandbox.allowUnsandboxedCommands, 'allowUnsandboxedCommands'))
      throw new Error('Unsupported sandbox settings: weakening or automatic approval');
    const network = object(sandbox.network, ['allowedDomains', 'deniedDomains', 'allowManagedDomainsOnly'], 'network');
    const filesystem = object(sandbox.filesystem, ['denyRead', 'denyWrite', 'allowRead', 'allowWrite', 'allowManagedReadPathsOnly'], 'filesystem');
    const env = object(sandbox.env, ['passthrough'], 'env');
    const envPassthrough = strings(env.passthrough, 'env.passthrough');
    if (envPassthrough.length > 64 ||
        envPassthrough.some(name => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
      throw new Error('Invalid sandbox settings: env.passthrough names');
    return { layer, network, filesystem, envPassthrough,
      managedDomainsOnly: boolean(network.allowManagedDomainsOnly, 'allowManagedDomainsOnly'),
      managedReadOnly: boolean(filesystem.allowManagedReadPathsOnly, 'allowManagedReadPathsOnly') };
  });
  const managedDomainsOnly = managedRulesOnly || parsed.some(p => p.layer.source === 'managed' && p.managedDomainsOnly);
  const managedReadOnly = managedRulesOnly || parsed.some(p => p.layer.source === 'managed' && p.managedReadOnly);
  const output: SandboxProjection = { allowedDomains: [], deniedDomains: [], denyRead: [], denyWrite: [], envPassthrough: [], warnings: [] };
  for (const { layer, network, filesystem, envPassthrough } of parsed) {
    const trusted = layer.source === 'managed' || layer.source === 'user';
    const canAllowNetwork = trusted && (!managedDomainsOnly || layer.source === 'managed');
    const allowed = strings(network.allowedDomains, 'allowedDomains').map(domain);
    const denied = strings(network.deniedDomains, 'deniedDomains').map(domain);
    if (canAllowNetwork) output.allowedDomains.push(...allowed);
    // Env passthrough authorizes a named host credential to enter the
    // sandbox, so only user/managed layers may grant it; a
    // project/repository layer naming a variable is not honored, so a
    // cloned repo cannot self-authorize exfiltration of the host's
    // GH_TOKEN etc. It is not tied to canAllowNetwork:
    // allowManagedDomainsOnly governs domains, not env. Only
    // allowManagedPermissionRulesOnly (managedRulesOnly) tightens env
    // to managed layers, and every non-honored grant warns by name.
    const canGrantEnv = trusted && (!managedRulesOnly || layer.source === 'managed');
    if (canGrantEnv) output.envPassthrough.push(...envPassthrough);
    else if (envPassthrough.length) output.warnings.push(
      'sandbox.env.passthrough from ' + layer.source + ' settings not honored ('
      + unique(envPassthrough).sort().join(', ') + '): '
      + (trusted
        ? 'managed settings allow only administrator permission rules (allowManagedPermissionRulesOnly)'
        : 'only user/managed settings may grant env passthrough'));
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
    // allowRead would be an exception to denyRead. Do not allow such an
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
    envPassthrough: unique(output.envPassthrough).sort(),
    warnings: unique(output.warnings),
  };
}

/** @deprecated Renamed to SandboxConfig (from @ocean/sandbox) when the srt dependency was removed. */
export type SandboxRuntimeConfig = SandboxConfig;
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

/** Excludes are advisory. Ocean records them only to refuse a
 * requested sandbox exception until exact one-shot approval is bound. */
export function getSandboxExcludedCommands(layers: readonly SandboxSettingsLayer[]): string[] {
  const patterns = unique(layers.flatMap(layer => strings(layer.settings.sandbox?.excludedCommands, 'excludedCommands')));
  if (patterns.length > 128 || patterns.some(pattern => pattern.length > 256 || (pattern.match(/\*/g) ?? []).length > 3))
    throw new Error('Unsupported sandbox.excludedCommands pattern complexity');
  return patterns;
}

/** Monotonic fail-closed switch: any layer requiring the sandbox
 * wins, no layer can loosen it back (issue 6). */
export function getSandboxFailIfUnavailable(layers: readonly SandboxSettingsLayer[]): boolean {
  return layers.some(layer => layer.settings.sandbox?.failIfUnavailable === true);
}

export interface SandboxPolicy {
  enabled: boolean;
  /** Sandbox required: shell is refused where no sandbox exists
   * (native Windows / WSL1) instead of running unsandboxed. */
  failIfUnavailable?: boolean;
  excludedCommands?: readonly string[];
  enabledPlatforms?: readonly SandboxPlatform[];
  config?: SandboxConfig;
  /** Settings grants that were not honored (see SandboxProjection). */
  warnings?: readonly string[];
}
const READ = ['Read', 'file_read', 'local_file_read', 'NotebookRead'];
const WRITE = ['Edit', 'Write', 'file_edit', 'file_write', 'local_file_edit', 'file_patch', 'NotebookEdit'];
/** Permission rule paths have different semantics from sandbox settings.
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

export function convertToSandboxConfigWithWarnings(
  workspace: string, cwd: string, home: string, roots: readonly string[], rules: readonly NormalizedRule[],
  protectedSettings: readonly string[], layers: readonly SandboxSettingsLayer[] = [], managedRulesOnly = false,
): { config: SandboxConfig; warnings: string[] } {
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
  // A working root's own `.ocean/launch.json` is exempt from the
  // generated protected-directory denies (docs/specs/permissions-and-approval.md), so a
  // sandboxed shell write to it behaves like an ordinary file write.
  // An explicit user/rule deny naming the file or its directory
  // still wins: the exemption only carves the generated denies.
  const explicitDenies = [
    ...projection.denyRead, ...projection.denyWrite,
    ...denyWrite.filter(target => !approved.some(root =>
      ['.ocean', '.claude', '.agents', '.git', 'AGENTS.md', 'CLAUDE.md',
        'HEAD', 'objects', 'refs', 'hooks', 'config']
        .some(name => path.join(root, name) === target)
      || writable.some(dir => path.join(dir, '.ocean') === target))),
  ];
  const exemptFiles = approved
    .map(root => path.join(root, '.ocean', 'launch.json'))
    .filter(file => !explicitDenies.some(deny =>
      deny === file || deny === path.dirname(file)));
  return {
    config: {
      network: { allowedDomains: projection.allowedDomains, deniedDomains: projection.deniedDomains, allowLocalBinding: false },
      filesystem: { denyRead: unique([...denyRead, ...projection.denyRead]), allowWrite: writable, denyWrite: unique([...denyWrite, ...projection.denyWrite]), exemptFiles: unique(exemptFiles) },
      env: { passthrough: projection.envPassthrough },
    },
    warnings: projection.warnings,
  };
}

export function convertToSandboxConfig(
  workspace: string, cwd: string, home: string, roots: readonly string[], rules: readonly NormalizedRule[],
  protectedSettings: readonly string[], layers: readonly SandboxSettingsLayer[] = [], managedRulesOnly = false,
): SandboxConfig {
  return convertToSandboxConfigWithWarnings(
    workspace, cwd, home, roots, rules, protectedSettings, layers, managedRulesOnly).config;
}


/** @deprecated Renamed to convertToSandboxConfig when the srt dependency was removed. */
export const convertToSandboxRuntimeConfig = convertToSandboxConfig;
