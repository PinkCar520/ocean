import { autoEditEligible } from './permissions/auto.js';
import { permissionRuleValueFromString, permissionRuleValueToString, isValidPermissionRuleText } from './permissions/permissionRuleParser.js';
import { matchesFileRule, getFileReadIgnorePatterns as groupFileReadIgnorePatterns, internalResourceToolGrant } from './permissions/filesystem.js';
export { getManagedPermissionPaths } from './managed-permission-settings.js';
import { parseShellCommand } from './shell-ast.js';
import { literalBashReadOnly, splitLiteralBash } from './shell/bashReadOnly.js';
import { agreesWithBashStructure } from './shell/bash/parsedCommand.js';
import { bashRestrictionCandidates } from './shell/bash/restrictionCandidates.js';
import { matchesPowerShellRestriction } from './powershell/ruleMatching.js';
import { createHash } from 'node:crypto';
import { canonicalPermissionInput } from './session-permission-grants.js';
import { isProtectedLiteralPath } from './filesystem/protected-paths.js';
/** Shared permission policy contract used by the Gateway and local CLI. */
export const IS_PUBLIC_KEY = 'isPublic';

export type PermissionMode = 'manual' | 'auto' | 'bypass';

/** Auto-only policy switches. They have no effect in Manual/Bypass mode.
 * Bypass is its own permission tier (mode: 'bypass'), not an Auto switch;
 * the retired autoPolicies.bypass key is rejected by settings validation. */
export interface AutoPolicies {
  acceptEdits?: boolean;
  dontAsk?: boolean;
}
export type PermissionAction = 'allow' | 'deny' | 'ask';

/**
 * Auto-mode classifier configuration. Security-sensitive: only user/managed
 * layers may set it; workspace (project/local) layers are stripped by
 * stripWorkspaceEscalation so a cloned repo cannot weaken its own review.
 */
export interface AutoClassifierConfig {
  enabled?: boolean;
  /** Model id understood by the host provider layer; unset = host default. */
  model?: string;
  timeoutMs?: number;
  /** Shadow mode: classify and audit only, never change the ask decision. */
  shadow?: boolean;
  hardDeny?: string[];
  softDeny?: string[];
  allow?: string[];
}

export interface PermissionRule {
  action: PermissionAction;
  pattern: string;
  skill?: string;
  comment?: string;
}

export interface PermissionSettings {
  mode?: PermissionMode;
  autoPolicies?: AutoPolicies;
  classifier?: AutoClassifierConfig;
  /** Independent read-only planning restriction, set by the host. */
  planning?: boolean;
  /** Optional administrator-supplied policy version; otherwise derived from content. */
  version?: string;
  rules?: PermissionRule[];
  allow?: string[];
  deny?: string[];
  ask?: string[];
  allowManagedPermissionRulesOnly?: boolean;
  permissions?: { defaultMode?: PermissionMode; autoPolicies?: AutoPolicies; planning?: boolean; allow?: string[]; ask?: string[]; deny?: string[]; additionalDirectories?: string[] };
  mcp?: {
    servers?: Record<string, { enabled?: boolean; permissions?: PermissionAction }>;
  };
  maxMcpOutputTokens?: number;
  /** File checkpointing for local rewind (issue 4, Anthropic settings
   * names). User/managed layers only: workspace layers are stripped so
   * a cloned repo cannot disable the user's restore points or shorten
   * snapshot retention. */
  fileCheckpointingEnabled?: boolean;
  /** Days local checkpoint snapshots are kept before the sweep. */
  cleanupPeriodDays?: number;
  /** Sensitive-topic memory opt-in (default off): the main model marks
   * sensitive-topic saves and only a user/managed layer may allow them
   * to be stored locally; workspace layers are stripped so a cloned
   * repo cannot opt the user in. Same switch, same form as the cloud
   * memory setting. Credential/ID content is hard-blocked regardless. */
  memorySensitiveTopicsEnabled?: boolean;
  sandbox?: {
    enabled?: boolean;
    /** Require the OS sandbox for shell commands (issue 6, Anthropic
     * failIfUnavailable semantics): implies enabled, and on a platform
     * without a sandbox (native Windows, WSL1) shell execution is
     * refused instead of downgrading to unsandboxed. Monotonic: any
     * layer setting it true wins; false never loosens another layer. */
    failIfUnavailable?: boolean;
    /** Named host variables allowed into the sandbox environment.
     * Only user/managed layers may grant this; workspace layers are
     * stripped (stripWorkspaceEscalation) and never projected. */
    env?: { passthrough?: string[] };
    [key: string]: unknown;
  };
}

export interface PermissionRuleOrigin {
  settingsRoot: string;
  workspaceRoot?: string;
  homeRoot?: string;
}

export interface NormalizedRule extends PermissionRule {
  origin?: PermissionRuleOrigin;
  id?: string;
  regex: RegExp;
}

export function isPermissionSettings(value: unknown): value is PermissionSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const settings = value as Record<string, any>;
  const validActions = ['allow', 'deny', 'ask'];
  const validModes = ['manual', 'auto', 'bypass'];
  const validPatterns = (items: unknown) => items === undefined
    || (Array.isArray(items) && items.every(isValidPermissionRuleText));
  const validMcp = settings.mcp === undefined || (!!settings.mcp && typeof settings.mcp === 'object' && !Array.isArray(settings.mcp)
    && (settings.mcp.servers === undefined || (!!settings.mcp.servers && typeof settings.mcp.servers === 'object'
      && !Array.isArray(settings.mcp.servers) && Object.values(settings.mcp.servers).every((server: any) =>
        server && typeof server === 'object' && !Array.isArray(server)
        && (server.enabled === undefined || typeof server.enabled === 'boolean')
        && (server.permissions === undefined || validActions.includes(server.permissions))))));
  const permissions = settings.permissions;
  const validPermissions = permissions === undefined || (!!permissions && typeof permissions === 'object'
    && !Array.isArray(permissions)
    && (permissions.defaultMode === undefined || validModes.includes(permissions.defaultMode))
    && (permissions.planning === undefined || typeof permissions.planning === 'boolean')
    && (permissions.autoPolicies === undefined || (!!permissions.autoPolicies && typeof permissions.autoPolicies === 'object'
      && !Array.isArray(permissions.autoPolicies)
      && (permissions.autoPolicies.acceptEdits === undefined || typeof permissions.autoPolicies.acceptEdits === 'boolean')
      && (permissions.autoPolicies.dontAsk === undefined || typeof permissions.autoPolicies.dontAsk === 'boolean')
      && !Object.hasOwn(permissions.autoPolicies, 'bypass')))
    && validPatterns(permissions.allow) && validPatterns(permissions.ask) && validPatterns(permissions.deny)
    && (permissions.additionalDirectories === undefined || (Array.isArray(permissions.additionalDirectories) && permissions.additionalDirectories.length <= 128 && permissions.additionalDirectories.every((directory: unknown) => typeof directory === 'string' && directory.trim().length > 0 && directory.length <= 4096 && !directory.includes('\0')))));
  const autoPolicies = settings.autoPolicies;
  const validAutoPolicies = autoPolicies === undefined || (!!autoPolicies && typeof autoPolicies === 'object'
    && !Array.isArray(autoPolicies)
    && (autoPolicies.acceptEdits === undefined || typeof autoPolicies.acceptEdits === 'boolean')
    && (autoPolicies.dontAsk === undefined || typeof autoPolicies.dontAsk === 'boolean')
    && !Object.hasOwn(autoPolicies, 'bypass'));
  const classifier = settings.classifier;
  const validClassifierList = (items: unknown) => items === undefined
    || (Array.isArray(items) && items.length <= 64 && items.every((item: unknown) =>
      typeof item === 'string' && item.trim().length > 0 && item.length <= 500));
  const validClassifier = classifier === undefined || (!!classifier && typeof classifier === 'object'
    && !Array.isArray(classifier)
    && (classifier.enabled === undefined || typeof classifier.enabled === 'boolean')
    && (classifier.shadow === undefined || typeof classifier.shadow === 'boolean')
    && (classifier.model === undefined || (typeof classifier.model === 'string' && classifier.model.length <= 200))
    && (classifier.timeoutMs === undefined || (Number.isInteger(classifier.timeoutMs)
      && classifier.timeoutMs >= 100 && classifier.timeoutMs <= 60_000))
    && validClassifierList(classifier.hardDeny) && validClassifierList(classifier.softDeny)
    && validClassifierList(classifier.allow));
  const sandbox = settings.sandbox;
  const validSandbox = sandbox === undefined || (!!sandbox && typeof sandbox === 'object' && !Array.isArray(sandbox)
    && (sandbox.enabled === undefined || typeof sandbox.enabled === 'boolean')
    && (sandbox.failIfUnavailable === undefined || typeof sandbox.failIfUnavailable === 'boolean')
    && (sandbox.env === undefined || (!!sandbox.env && typeof sandbox.env === 'object' && !Array.isArray(sandbox.env)
      && (sandbox.env.passthrough === undefined || (Array.isArray(sandbox.env.passthrough)
        && sandbox.env.passthrough.length <= 64
        && sandbox.env.passthrough.every((name: unknown) =>
          typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))))));
  return validPermissions && validSandbox && validAutoPolicies && validClassifier
    && (settings.planning === undefined || typeof settings.planning === 'boolean')
    && (settings.allowManagedPermissionRulesOnly === undefined || typeof settings.allowManagedPermissionRulesOnly === 'boolean')
    && (settings.mode === undefined || validModes.includes(settings.mode))
    && validPatterns(settings.allow) && validPatterns(settings.deny) && validPatterns(settings.ask)
    && (settings.rules === undefined || (Array.isArray(settings.rules) && settings.rules.every((rule: any) =>
      rule && typeof rule === 'object' && validActions.includes(rule.action)
      && isValidPermissionRuleText(rule.pattern)
      && (rule.skill === undefined || (typeof rule.skill === 'string' && rule.skill.length <= 128))
      && (rule.comment === undefined || (typeof rule.comment === 'string' && rule.comment.length <= 1_000)))))
    && validMcp
    && (settings.version === undefined || (typeof settings.version === 'string' && settings.version.length <= 128))
    && (settings.maxMcpOutputTokens === undefined || (Number.isInteger(settings.maxMcpOutputTokens)
      && settings.maxMcpOutputTokens >= 1_000 && settings.maxMcpOutputTokens <= 100_000))
    && (settings.fileCheckpointingEnabled === undefined
      || typeof settings.fileCheckpointingEnabled === 'boolean')
    && (settings.cleanupPeriodDays === undefined
      || (Number.isInteger(settings.cleanupPeriodDays)
        && settings.cleanupPeriodDays >= 0 && settings.cleanupPeriodDays <= 3_650))
    && (settings.memorySensitiveTopicsEnabled === undefined
      || typeof settings.memorySensitiveTopicsEnabled === 'boolean');
}

/** Resolve a settings file's permission mode while retaining its rule lists. */
export function parsePermissionSettings(value: unknown): PermissionSettings | null {
  if (!isPermissionSettings(value) || hasRetiredNotebookSettings(value)) return null;
  const mode = value.mode ?? value.permissions?.defaultMode;
  const autoPolicies = value.autoPolicies || value.permissions?.autoPolicies
    ? { ...value.permissions?.autoPolicies, ...value.autoPolicies } : undefined;
  const planning = value.planning ?? value.permissions?.planning;
  return { ...value, ...(mode !== undefined && { mode }),
    ...(autoPolicies !== undefined && { autoPolicies }),
    ...(planning !== undefined && { planning }) };
}

/** Workspace-controlled settings (project/local layers, e.g. a cloned repo)
 * must not escalate privileges: like Claude Code, an auto or bypass mode
 * from those layers is ignored; only user/managed/session/command
 * sources may grant them. Downgrading (manual, acceptEdits, dontAsk) stays. */
export function stripWorkspaceEscalation(settings: PermissionSettings): PermissionSettings {
  const { mode, permissions, classifier: _classifier, sandbox,
    fileCheckpointingEnabled: _checkpointing, cleanupPeriodDays: _cleanup,
    memorySensitiveTopicsEnabled: _memorySensitiveTopics,
    ...rest } = settings;
  const { defaultMode, ...nestedRest } = permissions ?? {};
  // A workspace layer must not authorize host credentials into the
  // sandbox environment; env passthrough is user/managed only.
  const { env: _env, ...sandboxRest } = sandbox ?? {};
  return {
    ...rest,
    ...(sandbox ? { sandbox: sandboxRest } : {}),
    ...(mode !== undefined && mode === 'manual' ? { mode } : {}),
    ...(permissions ? { permissions: { ...nestedRest,
      ...(defaultMode !== undefined && defaultMode === 'manual' ? { defaultMode } : {}) } } : {}),
  };
}

export type SandboxSettings = NonNullable<PermissionSettings['sandbox']>;

/** One sandbox merge for every layer combination (managed drop-ins and
 * the local layer stack): keys merge instead of a later layer's whole
 * `sandbox` block replacing an earlier one, and `env.passthrough` is
 * the union of the layers that may grant it, so a drop-in that only
 * sets network/filesystem keys never silently swallows an earlier
 * layer's explicit passthrough. `grantEnvPassthrough` is false for
 * layers that may not authorize host credentials (project/local/
 * session/command, or user under allowManagedPermissionRulesOnly):
 * their `env` contributes nothing, earlier grants stay. There is no
 * removal form: an empty passthrough list does not clear earlier
 * layers, matching the union projection of allowed/denied domains. */
export function mergeSandboxSettings(
  previous: SandboxSettings | undefined,
  next: SandboxSettings | undefined,
  grantEnvPassthrough = true,
): SandboxSettings | undefined {
  if (!next) return previous;
  const merged: SandboxSettings = { ...previous, ...next };
  const passthrough = [...new Set([
    ...(previous?.env?.passthrough ?? []),
    ...(grantEnvPassthrough ? next.env?.passthrough ?? [] : []),
  ])];
  if (previous?.env || (grantEnvPassthrough && next.env)) {
    merged.env = { ...previous?.env, ...(grantEnvPassthrough ? next.env : {}), passthrough };
  } else {
    delete merged.env;
  }
  return merged;
}

/** Managed-only restrictions are monotonic across Ocean administrator drop-ins.
 * Reference policySettings exclusively supplies rules when this flag is true.
 * Other managed fields retain the existing ordered override semantics,
 * except the per-key merges (autoPolicies, sandbox) above: a later
 * drop-in overrides the keys it sets, never the whole block.
 */
export function mergeManagedPermissionSettings(layers: readonly PermissionSettings[]): PermissionSettings {
  const autoPolicies = layers.reduce<AutoPolicies | undefined>(
    (merged, layer) => layer.autoPolicies ? { ...merged, ...layer.autoPolicies } : merged,
    undefined,
  );
  const sandbox = layers.reduce<SandboxSettings | undefined>(
    (merged, layer) => mergeSandboxSettings(merged, layer.sandbox),
    undefined,
  );
  return {
    ...Object.assign({}, ...layers),
    ...(autoPolicies !== undefined ? { autoPolicies } : {}),
    ...(sandbox !== undefined ? { sandbox } : {}),
    allowManagedPermissionRulesOnly: layers.some(layer => layer.allowManagedPermissionRulesOnly === true),
  };
}

export function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regex = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${regex}$`);
}

export function matchRule(pattern: string, toolName: string): boolean {
  return wildcardToRegex(pattern).test(toolName);
}

const retiredNotebookNames = ['notebook_read', 'notebook_edit', 'local_notebook_read', 'local_notebook_edit'] as const;
function retiredNotebookRule(pattern: string): boolean {
  const { toolName } = permissionRuleValueFromString(pattern);
  const matches = wildcardToRegex(toolName);
  return retiredNotebookNames.some(name => matches.test(name) &&
    !matches.test(name.endsWith('_read') ? 'NotebookRead' : 'NotebookEdit'));
}
function hasRetiredNotebookSettings(settings: PermissionSettings): boolean {
  const patterns = [...(settings.rules ?? []).map(rule => rule.pattern),
    ...(['allow', 'ask', 'deny'] as const).flatMap(action => [
      ...(settings[action] ?? []), ...(settings.permissions?.[action] ?? []),
    ])];
  return patterns.some(retiredNotebookRule);
}

export function normalizeRules(settings: PermissionSettings, origin?: PermissionRuleOrigin): NormalizedRule[] {
  const rules: NormalizedRule[] = [];
  for (const rule of settings.rules ?? []) rules.push({ ...rule, regex: wildcardToRegex(rule.pattern), ...(origin && { origin }) });
  for (const [action, patterns] of [
    ['ask', settings.ask],
    ['allow', settings.allow],
    ['deny', settings.deny],
  ] as const) {
    for (const pattern of [...(patterns ?? []), ...(settings.permissions?.[action] ?? [])]) rules.push({ action, pattern, regex: wildcardToRegex(pattern), ...(origin && { origin }) });
  }
  return uniquePermissionRuleIds(rules);
}

export function uniquePermissionRuleIds(rules: NormalizedRule[]): NormalizedRule[] {
  const counts = new Map<string, number>();
  const used = new Set<string>();
  return rules.map(rule => {
    const base = `rule:${rule.action}:${rule.pattern}`;
    let occurrence = (counts.get(base) ?? 0) + 1;
    let id = occurrence === 1 ? base : `${base}#${occurrence}`;
    while (used.has(id)) { occurrence++; id = `${base}#${occurrence}`; }
    counts.set(base, occurrence); used.add(id);
    return { ...rule, id };
  });
}

/** Why an Auto-mode ask reached the human without a classifier verdict
 * (docs/specs/permissions-and-approval.md). Structured so approval cards localize it; the
 * decision reason stays the diagnostic text. */
export type ClassifierNotice =
  | 'timeout' | 'unparseable' | 'unavailable' | 'disabled' | 'shadow' | 'paused';

/** Why a path check asked or hard-denied (docs/specs/permissions-and-approval.md).
 * Structured so approval and activity surfaces localize the real
 * reason instead of calling every refusal a rule denial; the raw
 * diagnostic stays in details. Ask notices never grant anything. */
export type PermissionNotice =
  | 'symlink-alias' | 'unproven-read-only' | 'validation-failed'
  | 'rule-ask' | 'restriction-ask'
  | 'rule-denied' | 'credential-denied' | 'protected-denied'
  | 'outside-workspace-denied' | 'planning-denied'
  | 'classifier-denied' | 'restriction-denied';

export interface PermissionDecision {
  action: PermissionAction;
  reason: string;
  ruleId?: string;
  managedRulesOnly?: boolean;
  policyVersion: string;
  source: 'invalid' | 'deny-rule' | 'plan' | 'mcp-server' | 'session' | 'rule' | 'mode' | 'read-only' | 'default' | 'classifier';
  /** Present only on an Auto ask the classifier did not decide. */
  classifierNotice?: ClassifierNotice;
}

/** Stable policy fingerprint so approvals/audit can pin the exact rules used. */
export function permissionPolicyVersion(settings: PermissionSettings, rules: NormalizedRule[] = []): string {
  if (settings?.version) return settings.version;
  const snapshot = JSON.stringify({
    mode: settings?.mode ?? 'auto',
    autoPolicies: {
      acceptEdits: settings?.autoPolicies?.acceptEdits === true,
      dontAsk: settings?.autoPolicies?.dontAsk === true,
    },
    planning: settings?.planning === true,
    classifier: settings?.classifier ? {
      enabled: settings.classifier.enabled !== false,
      model: settings.classifier.model ?? null,
      shadow: settings.classifier.shadow === true,
      hardDeny: settings.classifier.hardDeny ?? [],
      softDeny: settings.classifier.softDeny ?? [],
      allow: settings.classifier.allow ?? [],
    } : null,
    mcp: settings?.mcp ?? null,
    rules: rules.map((rule) => [rule.action, rule.pattern, rule.skill ?? null, rule.comment ?? null]),
  });
  let hash = 2166136261;
  for (let index = 0; index < snapshot.length; index += 1) {
    hash ^= snapshot.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function decision(
  action: PermissionAction,
  reason: string,
  policyVersion: string,
  source: PermissionDecision['source'],
  ruleId?: string,
): PermissionDecision {
  return { action, reason, policyVersion, source, ...(ruleId ? { ruleId } : {}) };
}

function matchingRuleDecision(rule: NormalizedRule, policyVersion: string): PermissionDecision {
  return decision(
    rule.action,
    rule.comment ?? `Matched ${rule.action} rule ${rule.pattern}`,
    policyVersion,
    rule.action === 'deny' ? 'deny-rule' : 'rule',
    rule.id ?? `rule:${rule.action}:${rule.pattern}`,
  );
}

export function evaluateToolDecision(
  toolName: string,
  rules: NormalizedRule[],
  args?: any,
  mode: PermissionMode = 'manual',
  policyVersion = 'unversioned',
  mcpServer?: string,
  options?: { autoPolicies?: AutoPolicies; planning?: boolean },
): PermissionDecision {
  const planning = options?.planning === true;
  const autoPolicies = mode === 'auto' ? options?.autoPolicies : undefined;
  const dontAsk = autoPolicies?.dontAsk === true;
  if (retiredNotebookNames.some(name => name === toolName) || rules.some(rule => retiredNotebookRule(rule.pattern))) {
    return decision('deny', 'Retired notebook tool identity in active policy; migrate settings before execution.', policyVersion, 'invalid');
  }
  // Both Hosts enforce recognized subcommand restrictions. Normalized
  // candidates are strictly deny/ask evidence, never additional Allow inputs.
  let shellRestrictions:string[]|undefined;
  const matchingRules = rules.filter(rule=>{
    if(permissionRuleMatches(rule,toolName,args,mcpServer))return true;
    if(rule.action==='allow'||!['bash','local_bash','Bash'].includes(toolName)||
        typeof args?.command!=='string'||!/^(?:Bash|bash|local_bash)\(/.test(rule.pattern))return false;
    shellRestrictions??=bashRestrictionCandidates(args.command);
    return shellRestrictions.some(command=>permissionRuleMatches(rule,toolName,{...args,command},mcpServer));
  });
  const deny = matchingRules.find((rule) => rule.action === 'deny');
  if (deny) return matchingRuleDecision(deny, policyVersion);

  // A user prompt must not convert a planning restriction into a writable grant.
  if (planning && toolName !== 'EnterPlanMode' && toolName !== 'ExitPlanMode' && !isReadOnlyTool(toolName, args)) {
    return decision('deny', `Plan mode blocks ${toolName} until planning ends.`, policyVersion, 'plan', 'planning');
  }
  const ask = matchingRules.find((rule) => rule.action === 'ask');
  if (ask) {
    if (dontAsk) {
      return decision('deny', ask.comment ?? `Auto non-interactive policy converts ask rule ${ask.pattern} to deny.`, policyVersion, 'rule', ask.id ?? `rule:ask:${ask.pattern}`);
    }
    return matchingRuleDecision(ask, policyVersion);
  }

  // Plan transitions are explicit interactive control actions, not a
  // generic read exemption or an automatically allowed write.
  if (toolName==='EnterPlanMode' || toolName==='ExitPlanMode' || toolName==='AskUserQuestion') {
    return decision(dontAsk?'deny':'ask', 'Interactive control requires explicit user confirmation.', policyVersion, 'mode', 'mode:plan-transition');
  }
  if (planning) {
    return isReadOnlyTool(toolName, args)
      ? decision('allow', `Plan mode permits read-only tool ${toolName}.`, policyVersion, 'read-only', 'planning')
      : decision('deny', `Plan mode blocks ${toolName} until planning ends.`, policyVersion, 'plan', 'planning');
  }

  // Life memory (A5): the model's own bounded, user-visible memory
  // store. Automatic write-back must not prompt per save (reference
  // chat memory does not), so valid memory actions are allowed in
  // every mode. Explicit deny/ask rules above and the planning
  // restriction still win; content is bounded and sensitive classes
  // are refused by the tool itself.
  if (toolName === 'memory' && args && typeof args === 'object'
      && ['list', 'search', 'save', 'forget'].includes((args as { action?: unknown }).action as string)) {
    return decision('allow', 'Life memory internal resource.', policyVersion, 'mode', 'internal:lifeMemory');
  }

  const allow = matchingRules.find((rule) => rule.action === 'allow');
  if (allow) return matchingRuleDecision(allow, policyVersion);

  if (mode === 'bypass') return decision('allow', 'Bypass mode allows the tool.', policyVersion, 'mode', 'mode:bypass');
  if (autoPolicies?.acceptEdits && isFileEditTool(toolName)) return decision('allow', 'Auto edit policy permits file edits.', policyVersion, 'mode', 'auto:acceptEdits');
  if (isReadOnlyTool(toolName, args)) return decision('allow', `Read-only tool ${toolName}.`, policyVersion, 'read-only', 'read-only');
  if (dontAsk) return decision('deny', 'Auto non-interactive policy denies tools without an allow grant.', policyVersion, 'default', 'auto:dontAsk');
  return decision('ask', `Tool ${toolName} requires approval in ${mode} mode.`, policyVersion, 'default');
}

export function evaluateTool(
  toolName: string,
  rules: NormalizedRule[],
  args?: any,
  mode: PermissionMode = 'manual',
  options?: { autoPolicies?: AutoPolicies; planning?: boolean },
): PermissionAction {
  return evaluateToolDecision(toolName, rules, args, mode, 'unversioned', undefined, options).action;
}

/** Deny is final; MCP grants may never override a tool-level ask rule. */
export function evaluatePermission(
  toolName: string,
  settings: PermissionSettings,
  rules: NormalizedRule[],
  args?: unknown,
  mcpServer?: string,
): PermissionAction {
  return evaluatePermissionDecision(toolName, settings, rules, args, mcpServer).action;
}

export function evaluatePermissionDecision(
  toolName: string,
  settings: PermissionSettings,
  rules: NormalizedRule[],
  args?: unknown,
  mcpServer?: string,
  options: { nativeWorkspace?: string; workingRoots?: readonly string[]; sessionGrant?: boolean; policyVersion?: string; internalResources?: boolean } = {},
): PermissionDecision {
  if (!parsePermissionSettings(settings) || retiredNotebookNames.some(name => name === toolName) || rules.some(rule => retiredNotebookRule(rule.pattern))) {
    return decision('deny', 'Invalid permission settings or retired notebook identity; denying by default.', 'invalid', 'invalid');
  }
  const policyVersion = options.policyVersion ?? permissionPolicyVersion(settings, rules);
  const servers = settings.mcp?.servers;
  const gatewayServer = /^mcp__([^:]+):/.exec(toolName)?.[1];
  const cliServer = Object.keys(servers ?? {})
    .filter(name => toolName.startsWith(`mcp__${name}__`))
    .sort((a, b) => b.length - a.length)[0];
  const serverName = mcpServer ?? gatewayServer ?? cliServer;
  const matchingRules = rules.filter((rule) => permissionRuleMatches(rule, toolName, args, serverName));
  const deny = matchingRules.find((rule) => rule.action === 'deny');
  if (deny) return matchingRuleDecision(deny, policyVersion);

  const server = serverName && servers && Object.hasOwn(servers, serverName) ? servers[serverName] : undefined;
  if (server?.enabled === false || server?.permissions === 'deny') {
    return decision('deny', `MCP server ${serverName} is disabled or denied.`, policyVersion, 'mcp-server', `mcp:${serverName}`);
  }

  // Protected write targets deny at evaluate time in every mode
  // (docs/specs/permissions-and-approval.md): no card and no allow entry, and neither an
  // allow rule nor a session grant overrides it. Host-certified
  // internal resources keep their existing carve-out below.
  const writeTool = ['file_write', 'file_edit', 'file_patch', 'NotebookEdit',
    'local_file_edit', 'Edit', 'Write'].includes(toolName);
  const writeTarget = writeTool && args && typeof args === 'object'
    ? (args as Record<string, unknown>).path
      ?? (args as Record<string, unknown>).file_path
      ?? (args as Record<string, unknown>).notebook_path
    : undefined;
  if (typeof writeTarget === 'string' && isProtectedLiteralPath(writeTarget,
        options.workingRoots?.length ? options.workingRoots
          : options.nativeWorkspace ? [options.nativeWorkspace] : undefined)
      && !(options.internalResources
        && internalResourceToolGrant(toolName, args))) {
    return decision('deny',
      'Protected configuration cannot be written through file tools. '
      + 'Use the settings interface; only a working root\'s '
      + '.ocean/launch.json is writable.',
      policyVersion, 'deny-rule', 'protected-path');
  }

  const mode = settings.mode ?? 'auto';
  const policyOptions = { autoPolicies: settings.autoPolicies, planning: settings.planning };
  const dontAsk = mode === 'auto' && settings.autoPolicies?.dontAsk === true;
  if (settings.planning) {
    return evaluateToolDecision(toolName, rules, args, mode, policyVersion, serverName, policyOptions);
  }

  if (matchingRules.some((rule) => rule.action === 'ask')) {
    return evaluateToolDecision(toolName, rules, args, mode, policyVersion, serverName, policyOptions);
  }

  if (server?.permissions === 'ask') {
    return dontAsk
      ? decision('deny', `Auto non-interactive policy denies MCP server ${serverName}.`, policyVersion, 'mcp-server', `mcp:${serverName}`)
      : decision('ask', `MCP server ${serverName} requires approval.`, policyVersion, 'mcp-server', `mcp:${serverName}`);
  }
  // Only a trusted native Host opts in. Explicit deny/ask, the planning
  // restriction, managed-only policy and the Auto non-interactive policy
  // keep their existing precedence.
  const resource = options.internalResources && !settings.allowManagedPermissionRulesOnly &&
    !dontAsk && !serverName
    ? internalResourceToolGrant(toolName, args) : undefined;
  if (resource) {
    return decision('allow', 'Native Host internal resource: ' + resource, policyVersion, 'mode', 'internal:' + resource);
  }
  if (options.sessionGrant) {
    return decision('allow', `Session grant for ${toolName} with these exact arguments.`, policyVersion, 'session', `session:${toolName}`);
  }

  if (server?.permissions === 'allow') {
    return decision('allow', `MCP server ${serverName} allows the tool.`, policyVersion, 'mcp-server', `mcp:${serverName}`);
  }

  const base = evaluateToolDecision(toolName, rules, args, mode, policyVersion, serverName, policyOptions);
  if (settings.mode !== 'auto' || settings.allowManagedPermissionRulesOnly || serverName ||
      base.source !== 'default' || base.action !== 'ask' || !options.nativeWorkspace) return base;
  // Only native tools with the Host filesystem guard can use this policy.
  // Remote devices retain their own approval and canonical path requirements.
  if (autoEditEligible(toolName, (args as { path?: unknown } | undefined)?.path, options.nativeWorkspace)) {
    return decision('allow', 'Auto permits a scoped native workspace edit.', policyVersion, 'mode', 'mode:auto:workspace-edit');
  }
  return base;
}

/** True when a persistent pattern pins the exact argument object. */
export function isArgsHashRulePattern(pattern: string): boolean {
  try {
    const parsed = permissionRuleValueFromString(pattern);
    return !!parsed.ruleContent && /^argsHash:[0-9a-f]{64}$/.test(parsed.ruleContent);
  } catch { return false; }
}

/**
 * Precise always-allow pattern for one approved operation (A8), shared by
 * Desktop-local and cloud persistent approval so neither writes a
 * whole-tool grant. Readable specifiers where the rule grammar has one
 * (exact shell command, file path, git action, skill name); otherwise an
 * exact argsHash pattern. Undefined when no precise pattern can be
 * expressed — callers fail closed instead of widening to the tool name.
 */
export function preciseAllowRulePattern(toolName: string, args: unknown): string | undefined {
  if (!/^[A-Za-z0-9_:.\/-]+$/.test(toolName)) return undefined;
  const input = args && typeof args === 'object' && !Array.isArray(args)
    ? args as Record<string, unknown> : undefined;
  if (!input) return undefined;
  const readable = (content: string): string | undefined => {
    if (!content || content !== content.trim() || /[\u0000-\u001f\u007f]/.test(content)) return undefined;
    const pattern = permissionRuleValueToString({ toolName, ruleContent: content });
    return pattern.length <= 512 && isValidPermissionRuleText(pattern) ? pattern : undefined;
  };
  if (['bash', 'local_bash', 'Bash', 'powershell', 'local_powershell', 'PowerShell'].includes(toolName)
      && typeof input.command === 'string') {
    // Escape shell-rule wildcards so the stored command matches literally.
    const exact = readable(input.command.replace(/\\/g, '\\\\').replace(/\*/g, '\\*'));
    if (exact) return exact;
  }
  if (['file_read', 'file_write', 'file_edit', 'file_patch', 'local_file_read', 'local_file_write',
       'local_file_edit', 'local_file_patch', 'NotebookRead', 'NotebookEdit', 'Read', 'Edit', 'Write']
      .includes(toolName) && typeof input.path === 'string'
      && !/[*?\[\]!]/.test(input.path)) {
    const exact = readable(input.path);
    if (exact) return exact;
  }
  if ((toolName === 'local_git' || toolName === 'Git') && typeof input.action === 'string'
      && /^[a-z_]+$/.test(input.action)) {
    const exact = readable(input.action);
    if (exact) return exact;
  }
  if (toolName === 'activate_skill' && typeof input.skill_name === 'string'
      && /^[A-Za-z0-9_:\/-]+$/.test(input.skill_name)) {
    const exact = readable(input.skill_name);
    if (exact) return exact;
  }
  try {
    const hash = createHash('sha256').update(canonicalPermissionInput(input)).digest('hex');
    return readable(`argsHash:${hash}`);
  } catch { return undefined; }
}

function permissionRuleMatches(rule: NormalizedRule, toolName: string, args?: any, mcpServer?: string): boolean {
  const parsed = permissionRuleValueFromString(rule.pattern);
  const aliases: Record<string, string[]> = {
    bash: ['bash', 'local_bash', 'Bash'],
    local_bash: ['bash', 'local_bash', 'Bash'],
    powershell: ['powershell', 'local_powershell', 'PowerShell'],
    local_powershell: ['powershell', 'local_powershell', 'PowerShell'],
    local_file_read: ['local_file_read', 'file_read', 'Read'],
    file_read: ['local_file_read', 'file_read', 'Read'],
    local_file_edit: ['local_file_edit', 'file_edit', 'Edit'],
    file_edit: ['local_file_edit', 'file_edit', 'Edit'],
    file_write: ['file_write', 'local_file_write', 'Write', 'Edit'],
    local_file_write: ['local_file_write', 'file_write', 'Write', 'Edit'],
    file_patch: ['file_patch', 'local_file_patch', 'Edit'],
    local_file_patch: ['local_file_patch', 'file_patch', 'Edit'],
    local_git: ['local_git', 'Git'],
    activate_skill: ['activate_skill', 'Skill'],
    lsp: ['lsp', 'local_lsp', 'LSP'],
    local_lsp: ['lsp', 'local_lsp', 'LSP'],
  };
  const names = [...(Object.hasOwn(aliases, toolName) ? aliases[toolName] : [toolName])];
  // Reference filesystem operation rules are distinct from tool identities.
  // Scoped Read/Edit rules apply to notebook filesystem operations.
  // Preserve restrictions, never inherit whole-tool allows.
  if (toolName === 'NotebookRead' || toolName === 'NotebookEdit') {
    if (parsed.ruleContent !== undefined || rule.action !== 'allow') {
      names.push(toolName === 'NotebookRead' ? 'Read' : 'Edit');
    }
    if (toolName === 'NotebookRead' && rule.action !== 'allow') names.push('file_read', 'local_file_read');
  }
  const server = mcpServer ?? /^mcp__(.+?):/.exec(toolName)?.[1]
    ?? /^mcp__(.+?)__/.exec(toolName)?.[1];
  if (server) {
    const prefix = `mcp__${server}`;
    const remoteName = toolName.startsWith(`${prefix}:`) ? toolName.slice(prefix.length + 1)
      : toolName.startsWith(`${prefix}__`) ? toolName.slice(prefix.length + 2) : undefined;
    if (remoteName) names.push(prefix, `${prefix}:${remoteName}`, `${prefix}__${remoteName}`);
  }
  if (parsed.toolName === rule.pattern) return names.some((name) => rule.regex.test(name));
  if (!names.includes(parsed.toolName)) return false;
  if (parsed.ruleContent === undefined) return true;

  const content = parsed.ruleContent;
  // Exact-operation grant (A8): Tool(argsHash:<sha256 of canonical args>)
  // matches only the identical argument object — the persistent form of
  // the cloud session grant, for tools with no readable specifier grammar.
  if (/^argsHash:[0-9a-f]{64}$/.test(content)) {
    try {
      return createHash('sha256').update(canonicalPermissionInput(args ?? {}))
        .digest('hex') === content.slice('argsHash:'.length);
    } catch { return false; }
  }
  // Skill rules match the catalog identity, not arbitrary tool argument paths.
  // Reference behavior: exact name or explicit :* prefix; slash on rule is optional.
  if (toolName === 'activate_skill') {
    if (typeof args?.skill_name !== 'string' || !args.skill_name) return false;
    const name = args.skill_name;
    const pattern = content.replace(/^\//, '');
    if (!pattern) return false;
    if (pattern.endsWith(':*')) {
      const prefix = pattern.slice(0, -2);
      return prefix.length > 0 && name.startsWith(prefix);
    }
    return name === pattern;
  }
  const candidates = Array.isArray(args?.paths) ? args.paths.filter((value: unknown): value is string => typeof value === 'string') : [];
  if (['Bash', 'bash', 'local_bash', 'PowerShell', 'powershell', 'local_powershell'].includes(parsed.toolName)) {
    const caseInsensitive = ['PowerShell', 'powershell', 'local_powershell'].includes(parsed.toolName);
    if (typeof args?.command === 'string') candidates.push(args.command.trim());
    return candidates.some((candidate: string) => {
      if (shellRuleMatches(content, candidate, caseInsensitive)) return true;
      // Deny/ask may over-match known aliases, but an allow must never
      // inherit a grant for a differently named or module-qualified command.
      return caseInsensitive && rule.action !== 'allow' &&
        matchesPowerShellRestriction(content.trim(), candidate, rule.action);
    });
  }
  if (['Edit', 'Write', 'Read', 'NotebookEdit', 'NotebookRead',
    'file_edit', 'file_write', 'file_read', 'file_patch', 'local_file_edit', 'local_file_read', 'local_file_write', 'local_file_patch', 'lsp', 'local_lsp', 'LSP'].includes(parsed.toolName)) {
    if (typeof args?.path === 'string') candidates.push(args.path);
    return candidates.some((candidate: string) => matchesFileRule(content, candidate, rule.origin));
  }
  if ((parsed.toolName === 'Git' || parsed.toolName === 'local_git') && typeof args?.action === 'string') {
    candidates.push(args.action);
  }

  const prefix = content.endsWith(':*') ? content.slice(0, -2) : null;
  return candidates.some((candidate: string) => {
    if (prefix !== null && (candidate === prefix || candidate.startsWith(`${prefix} `))) return true;
    if (wildcardToRegex(content).test(candidate)) return true;
    return !content.includes('*') && !content.includes('?') && candidate.startsWith(content);
  });
}



/** Narrow literal cmdlet subset for dynamic grants until native AST/path
 * validation is available. No variables, scripts, pipes, paths or aliases. */
export function isPowerShellCommandGrantEligible(command: unknown): boolean {
  return typeof command === 'string' &&
    /^(?:Get-Location|Get-ChildItem(?:[ \t]+-Name)?)[ \t]*$/i.test(command.trimStart().replace(/^[ \t]+/, '')) &&
    !/[\r\n]/.test(command);
}

/** Mirrors the shell permission rule grammar: exact, legacy prefix, and escaped wildcard. */
function shellRuleMatches(pattern: string, command: string, caseInsensitive: boolean): boolean {
  const trimmed = pattern.trim();
  if (trimmed.endsWith(':*')) {
    const prefix = trimmed.slice(0, -2).trimEnd();
    const left = caseInsensitive ? command.toLowerCase() : command;
    const right = caseInsensitive ? prefix.toLowerCase() : prefix;
    return left === right || left.startsWith(`${right} `) ||
      (caseInsensitive && left.startsWith(`${right}\t`));
  }

  let regexPattern = '';
  let unescapedStars = 0;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    const next = trimmed[index + 1];
    if (char === '\\' && next === '*') {
      regexPattern += '\\*';
      index += 1;
    } else if (char === '\\' && next === '\\') {
      regexPattern += '\\\\';
      index += 1;
    } else if (char === '*') {
      regexPattern += '.*';
      unescapedStars += 1;
    } else {
      regexPattern += /[.+?^${}()|[\]\\'\"]/.test(char) ? `\\${char}` : char;
    }
  }

  if (regexPattern.endsWith(' .*') && unescapedStars === 1) {
    regexPattern = `${regexPattern.slice(0, -3)}( .*)?`;
  }
  const flags = `s${caseInsensitive ? 'i' : ''}`;
  return new RegExp(`^${regexPattern}$`, flags).test(command);
}

/** Collect the path-scoped Read denies from the actual layered rule set.
 * Whole-tool denies and non-file rules remain enforced by the live evaluator,
 * not represented as a misleading glob. Projection is advisory only.
 */
export function getFileReadIgnorePatterns(rules: readonly NormalizedRule[], target: string): Map<string | null, string[]> {
  const pathRules = rules.flatMap(rule => {
    if (rule.action !== 'deny') return [];
    const parsed = permissionRuleValueFromString(rule.pattern);
    if (!parsed.ruleContent || !['Read', 'file_read', 'local_file_read'].includes(parsed.toolName)) return [];
    return [{ pattern: parsed.ruleContent, origin: rule.origin }];
  });
  return groupFileReadIgnorePatterns(pathRules, target);
}

function isFileEditTool(toolName: string): boolean {
  return ['local_file_edit', 'local_file_write', 'local_file_patch', 'file_edit', 'file_write', 'file_patch', 'edit', 'write', 'notebookedit']
    .includes(toolName.toLowerCase());
}

export function isReadOnlyTool(toolName: string, args?: any): boolean {
  if ([
    'echo', 'web.get', 'artifact.load', 'rag_search',
    'local_file_read', 'file_read', 'NotebookRead', 'AskUserQuestion', 'grep', 'glob', 'ls', 'cat', 'task_plan', 'activate_skill', 'delegate_task', 'lsp', 'local_lsp', 'cron_list', 'list_team_members',
    'code.read', 'code.grep', 'code.glob', 'code.diff',
  ].includes(toolName)) return true;

  if (toolName === 'preview') return args?.action === 'status';
  if (toolName === 'project_memory') return args?.action === 'list';
  if (toolName === 'memory') return args?.action === 'list' || args?.action === 'search';

  if (toolName === 'local_git' && typeof args?.action === 'string') {
    return ['status', 'diff', 'log', 'branch', 'show', 'worktree_list'].includes(args.action);
  }

  if (['bash', 'local_bash'].includes(toolName) && typeof args?.command === 'string') {
    // Preserve the generic policy's narrow command scope. Use the same
    // literal grammar and independent structural proof as native Bash;
    // arbitrary Git operands and flags are not read-only merely by verb.
    const segments=splitLiteralBash(args.command);
    if(segments?.length!==1||!agreesWithBashStructure(args.command,segments))return false;
    const exe=segments[0].words[0];
    if(exe==='git'&&!['status','diff','log','branch','show'].includes(segments[0].words[1]))return false;
    return ['pwd','whoami','ls','git'].includes(exe)&&!!literalBashReadOnly(segments[0]);
  }
  return false;
}

export interface PermissionHookOutcome {
  blocked: boolean;
  reason: string;
  permission?: 'allow' | 'deny';
  updatedInput?: Record<string, unknown>;
  interrupt?: boolean;
  updatedPermissions?: readonly unknown[];
}

export function permissionHookVerdict(event: string, specific: Record<string, unknown> | undefined): PermissionHookOutcome | undefined {
  if (event !== 'PermissionRequest' || specific?.hookEventName !== event) return;
  const decision = specific.decision;
  if (!decision || typeof decision !== 'object') return;
  const verdict = decision as Record<string, unknown>;
  if (verdict.behavior === 'deny') {
    return { blocked: true, reason: typeof verdict.message === 'string' ? verdict.message : 'Permission denied by hook', permission: 'deny', ...(verdict.interrupt === true && { interrupt: true }) };
  }
  if (verdict.behavior === 'allow') {
    const input = verdict.updatedInput;
    if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input))) {
      return { blocked: true, reason: 'Invalid replacement tool input', permission: 'deny' };
    }
    if (verdict.updatedPermissions !== undefined && !Array.isArray(verdict.updatedPermissions)) {
      return { blocked: true, reason: 'Invalid permission updates', permission: 'deny' };
    }
    return {
      blocked: false, reason: '', permission: 'allow',
      ...(verdict.updatedPermissions?.length && { updatedPermissions: verdict.updatedPermissions }),
      ...(input !== undefined && { updatedInput: input as Record<string, unknown> }),
    };
  }
}


/** Host owns destination access, locking and persistence; Core owns the rule update semantics. */
export type PermissionSettingsDestination = 'userSettings' | 'projectSettings' | 'localSettings';
export type PermissionSettingsUpdate =
  | { destination: PermissionSettingsDestination; type: 'setMode'; mode: PermissionMode }
  | { destination: PermissionSettingsDestination; type: 'setAutoPolicy'; policy: keyof AutoPolicies; enabled: boolean }
  | { destination: PermissionSettingsDestination; type: 'addDirectories' | 'removeDirectories'; directories: readonly string[] }
  | { destination: PermissionSettingsDestination; type: 'addRules' | 'replaceRules' | 'removeRules'; behavior: PermissionAction; patterns: readonly string[] };

function ruleIdentity(pattern: string): string {
  const parsed = permissionRuleValueFromString(pattern);
  return JSON.stringify([parsed.toolName, parsed.ruleContent ?? null]);
}

/** Parse the whole request before any Host writes; unsupported destinations fail closed. */
export function parsePermissionSettingsUpdate(value: unknown): PermissionSettingsUpdate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid hook permission update.');
  const { destination, behavior, type, rules, mode, directories, policy, enabled } = value as Record<string, unknown>;
  if (destination !== 'userSettings' && destination !== 'projectSettings' && destination !== 'localSettings') {
    throw new Error('Unsupported hook permission update destination.');
  }
  if (type === 'addDirectories' || type === 'removeDirectories') {
    if (!parsePermissionSettings({ permissions: { additionalDirectories: directories } }) || !Array.isArray(directories)) throw new Error('Invalid working directories.');
    return { destination, type, directories: [...new Set(directories as string[])] };
  }
  if (type === 'setMode') {
    const parsed = parsePermissionSettings({ mode });
    if (!parsed?.mode) throw new Error('Invalid hook permission mode.');
    return { destination, type, mode: parsed.mode };
  }
  if (type === 'setAutoPolicy') {
    if ((policy !== 'acceptEdits' && policy !== 'dontAsk') ||
        typeof enabled !== 'boolean') throw new Error('Invalid hook Auto policy update.');
    return { destination, type, policy: policy as keyof AutoPolicies, enabled };
  }
  if ((type !== 'addRules' && type !== 'replaceRules' && type !== 'removeRules') ||
      (behavior !== 'allow' && behavior !== 'deny' && behavior !== 'ask') || !Array.isArray(rules)) {
    throw new Error('Unsupported hook permission update.');
  }
  const patterns = rules.map((rule: unknown) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error('Invalid hook permission rule.');
    const { toolName, ruleContent } = rule as Record<string, unknown>;
    if (typeof toolName !== 'string' || !toolName.trim() || /[()\u0000-\u001f\u007f]/.test(toolName) ||
        (ruleContent !== undefined && typeof ruleContent !== 'string')) throw new Error('Invalid hook permission rule.');
    return permissionRuleValueToString({ toolName, ruleContent: ruleContent === '*' ? undefined : ruleContent as string | undefined });
  });
  if (!parsePermissionSettings({ [behavior]: patterns })) throw new Error('Invalid hook permission rule.');
  return { destination, type, behavior, patterns };
}

/** Immutable, source-local reduction; no cross-source deletion or implicit grant.
 * Equivalent whole-tool spellings (e.g. Bash and Bash(*)) share one identity. */
export function applyPermissionSettingsUpdate(settings: PermissionSettings, update: PermissionSettingsUpdate): PermissionSettings {
  if (update.type === 'setMode') return { ...settings, mode: update.mode };
  if (update.type === 'setAutoPolicy') {
    return { ...settings, mode: 'auto', autoPolicies: { ...settings.autoPolicies, [update.policy]: update.enabled } };
  }
  if ('directories' in update) {
    const existing = settings.permissions?.additionalDirectories ?? [];
    const directories = update.type === 'addDirectories'
      ? [...new Set([...existing, ...update.directories])]
      : existing.filter(directory => !update.directories.includes(directory));
    if (directories.length > 128) throw new Error('Too many working directories.');
    return { ...settings, permissions: { ...settings.permissions, additionalDirectories: directories } };
  }
  const { behavior, patterns, type } = update;
  const identities = new Set(patterns.map(ruleIdentity));
  if (type === 'addRules') {
    const existing = settings[behavior] ?? [];
    const seen = new Set([...existing, ...(settings.permissions?.[behavior] ?? []),
      ...(settings.rules ?? []).filter(rule => rule.action === behavior).map(rule => rule.pattern)].map(ruleIdentity));
    const appended = patterns.filter(pattern => {
      const key = ruleIdentity(pattern);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { ...settings, [behavior]: [...existing, ...appended] };
  }
  const keep = (pattern: string) => type === 'removeRules' && !identities.has(ruleIdentity(pattern));
  return {
    ...settings,
    [behavior]: type === 'replaceRules' ? [...new Map(patterns.map(pattern => [ruleIdentity(pattern), pattern])).values()] : settings[behavior]?.filter(keep),
    ...(settings.rules && { rules: settings.rules.filter(rule => rule.action !== behavior || keep(rule.pattern)) }),
    ...(settings.permissions && { permissions: { ...settings.permissions, [behavior]: settings.permissions[behavior]?.filter(keep) } }),
  };
}


/** Command-origin grants reuse the permission grammar, but shell auto-allow is
 * limited to literal, single commands. Never match a compound script by prefix. */
export function skillCommandRuleMatches(pattern: string, toolName: string, input: unknown, origin?: PermissionRuleOrigin, mcpServer?: string, nativePowerShellVerified = false): boolean {
  const parsed = permissionRuleValueFromString(pattern);
  const name = parsed.toolName;
  if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(name)) return false;
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  if (['bash', 'local_bash', 'Bash'].includes(toolName)) {
    if (typeof args.command !== 'string' || parseShellCommand(args.command).type !== 'command') return false;
  }
  if (['powershell', 'local_powershell', 'PowerShell'].includes(toolName) &&
      !isPowerShellCommandGrantEligible(args.command) && !nativePowerShellVerified) return false;
  // Parameterized rules for unknown tool families have no trustworthy input
  // grammar; fail closed instead of falling back to arbitrary string prefixes.
  if (parsed.ruleContent !== undefined && ![
    'Bash', 'bash', 'local_bash', 'PowerShell', 'powershell', 'local_powershell',
    'Edit', 'Write', 'Read', 'NotebookEdit', 'NotebookRead',
    'file_edit', 'file_write', 'file_read', 'file_patch', 'local_file_edit', 'local_file_read',
    'lsp', 'local_lsp', 'LSP', 'Git', 'local_git',
  ].includes(name)) return false;
  try {
    return permissionRuleMatches({ action: 'allow', pattern, regex: wildcardToRegex(pattern), origin }, toolName, args, mcpServer);
  } catch { return false; }
}
