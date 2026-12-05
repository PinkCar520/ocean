import * as path from 'node:path';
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
      ['enabled', 'failIfUnavailable', 'autoAllowBashIfSandboxed', 'allowUnsandboxedCommands', 'network', 'filesystem'],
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
