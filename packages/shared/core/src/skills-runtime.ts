import { createHash } from 'node:crypto';
import { skillCommandRuleMatches, type PermissionRuleOrigin } from './permission-policy.js';

/** Skill metadata is untrusted instructions, never a source of permissions. */
export interface SkillDescriptor {
  id: string;
  name: string;
  source: 'plugin' | 'user' | 'project';
  allowedTools?: readonly string[];
}
export interface SkillActivation {
  skillId: string;
  source: SkillDescriptor['source'];
  activatedAt: string;
  allowedTools: readonly string[];
}
/** Explicit project > user > plugin precedence; equal-priority conflicts fail. */
export function resolveSkills(skills: readonly SkillDescriptor[]): SkillDescriptor[] {
  const rank = { plugin: 0, user: 1, project: 2 } as const;
  const selected = new Map<string, SkillDescriptor>();
  for (const skill of skills) {
    if (!skill.id.trim() || !skill.name.trim()) throw new Error('Invalid skill identity');
    const existing = selected.get(skill.name);
    if (existing && existing.source === skill.source && existing.id !== skill.id)
      throw new Error('Conflicting skill definitions at the same precedence');
    if (!existing || rank[skill.source] > rank[existing.source]) selected.set(skill.name, skill);
  }
  return [...selected.values()];
}
/** Skill scopes can only restrict an already eligible tool. Absent (including
 * replay's null) adds no restriction; an explicit empty scope denies all. */
export function skillScopesAllowTool(
  tool: string,
  scopes: readonly (readonly string[] | null | undefined)[],
): boolean {
  return scopes.every(scope => scope == null || scope.includes(tool));
}
/** Intersection only: a Skill cannot grant tools forbidden by the host. */
export function skillAllowedTools(skill: SkillDescriptor, hostAllowed: readonly string[]): string[] {
  const permitted = new Set(hostAllowed);
  return skill.allowedTools === undefined
    ? [...permitted]
    : [...new Set(skill.allowedTools)].filter(tool => permitted.has(tool));
}

/** Additional Skill approval requirements can only tighten Host policy. */
export function skillRequiresToolApproval(
  toolNames: readonly string[],
  requirements: readonly (readonly string[] | null | undefined)[],
): boolean {
  return requirements.some(scope => scope != null && toolNames.some(name => scope.includes(name)));
}

/** Host-derived revision; keep null distinct from an empty policy. Not a grant. */
export function skillRevisionDigest(fields: readonly (string | readonly string[] | null)[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

/** Shared identity and policy evidence, independent of discovery and storage. */
export interface SkillBinding {
  id: string;
  source: string;
  revision: string;
  allowedTools?: readonly string[];
  requiresApproval?: readonly string[];
}

/** Shared Run-bound fingerprint. Hosts supply validated activation evidence only.
 * Explicit field tuples avoid depending on object key order or serializing a grant. */
export function skillPermissionContextDigest(runId: string, evidence: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(['ocean-skill-context-v1', runId, evidence])).digest('hex');
}

/** Namespace approval artifacts by execution host, never by Session alone. */
export function skillApprovalPolicyVersion(hostVersion: string, context: string, channel: 'worker' | 'cli'): string {
  return (channel === 'worker' ? 'skill-v1:' : 'skill-cli-v1:') +
    createHash('sha256').update(JSON.stringify([hostVersion, context])).digest('hex');
}

/** A Skill command authorization is explicit Host permission, not read-only mode,
 * bypass, a generic session cache or a self-declared manifest property. */
export function skillActivationAuthorizesCommand(decision: import('./permission-policy.js').PermissionDecision): boolean {
  return decision.action === 'allow' && decision.source === 'rule' && !decision.managedRulesOnly;
}

/** Command rules are a union of explicitly authorized Skill declarations. They
 * satisfy only default asks and cannot override mandatory interaction or policy. */
export function skillCommandAllows(
  names: readonly string[],
  scopes: readonly (readonly string[] | null | undefined)[],
  decision: import('./permission-policy.js').PermissionDecision,
  mandatoryApproval: boolean,
  input?: unknown,
  origin?: PermissionRuleOrigin,
  mcpServer?: string,
): boolean {
  return !mandatoryApproval && !decision.managedRulesOnly &&
    decision.action === 'ask' && decision.source === 'default' &&
    names.some(name => skillCommandRulesMatch(name, scopes, input, origin, mcpServer));
}


/** Tokenize at top level only. Whitespace and commas inside balanced rule
 * parentheses are data, not separators. Reject malformed and oversized rules. */
export function parseSkillCommandRules(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  const split = (source: string, arrayItem = false): string[] => {
    if (source.length > 65536 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(source)) throw new Error('Invalid Skill tool policy');
    const result: string[] = [];
    let token = '', depth = 0, escaped = false;
    const flush = () => { if (token.trim()) result.push(token.trim()); token = ''; };
    for (const char of source.trim()) {
      if (escaped) { token += char; escaped = false; continue; }
      if (char === '\\' && depth) { token += char; escaped = true; continue; }
      if (char === '(') depth++;
      if (char === ')' && --depth < 0) throw new Error('Invalid Skill tool policy');
      if (!arrayItem && depth === 0 && /[\s,]/.test(char)) flush();
      else token += char;
    }
    if (depth || escaped) throw new Error('Invalid Skill tool policy');
    flush();
    return result;
  };
  const raw = typeof value === 'string' ? split(value.trim().replace(/^\[|\]$/g, ''))
    : Array.isArray(value) && value.length <= 128 && value.every(item => typeof item === 'string')
      ? value.flatMap(item => split(item, true)) : null;
  if (!raw || raw.length > 128 || raw.some(rule => rule.length > 512 ||
      !/^[a-zA-Z0-9_.:-]{1,128}(?:\([\s\S]*\))?$/.test(rule) || /[\r\n]/.test(rule)))
    throw new Error('Invalid Skill tool policy');
  return [...new Set(raw)];
}

export function skillCommandRulesMatch(
  name: string, scopes: readonly (readonly string[] | null | undefined)[],
  input: unknown, origin?: PermissionRuleOrigin, mcpServer?: string, nativePowerShellVerified = false,
): boolean {
  return scopes.some(scope => scope?.some(rule => skillCommandRuleMatches(rule, name, input, origin, mcpServer, nativePowerShellVerified)));
}

/** From reference frontmatterParser.ts: only literal true or string true. */
export function parseBooleanFrontmatter(value: unknown): boolean {
  return value === true || value === 'true'
}
