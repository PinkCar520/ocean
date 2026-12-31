import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  evaluateTool,
  evaluateToolDecision,
  evaluatePermissionDecision,
  parsePermissionSettings,
  getManagedPermissionPaths,
  mergeManagedPermissionSettings,
  mergeSandboxSettings,
  stripWorkspaceEscalation,
  normalizeRules,
  uniquePermissionRuleIds,
  type PermissionAction,
  type PermissionDecision,
  type PermissionSettings,
  type PermissionMode,
  type AutoPolicies,
  type PermissionSettingsDestination as SettingsDestination,
  parsePermissionSettingsUpdate,
  applyPermissionSettingsUpdate,
} from '@ocean/core/permission-policy';
import { SessionPermissionGrants } from '@ocean/core/session-permission-grants';
import {
  AutoClassifierSession,
  ClassifierCircuitBreakers,
  resolveAutoDecision as resolveCoreAutoDecision,
  type ClassifierAuditRecord,
  type ClassifyFn,
} from '@ocean/core/auto-classifier';
import { recordDiagnosticEvent } from '../host.js';
import { checkPathSafetyForAutoEdit, type ReferenceBashPermissionContext } from '@ocean/core';
import { atomicWriteFile, withProcessFileLock } from '@ocean/core/file-system';
import { projectMemoryFilePath } from './project-context.js';
import { convertToSandboxConfigWithWarnings, getEnabledSandboxPlatforms, getSandboxExcludedCommands, getSandboxFailIfUnavailable, type SandboxPolicy, type SandboxSettingsLayer } from './sandbox/sandboxConfig.js';
import { permissionRuleValueFromString, permissionRuleValueToString, planningTransitionBlock } from '@ocean/core';
import { readSessionPermissionContext, updateSessionPermissionContext, clearSessionPermissionContext, resolveWorkingDirectory, transitionSessionPlanMode } from './permissions/sessionContext.js';
import { getWorktreeSandboxProtectedPaths } from './sandbox/worktreeSandbox.js';

const DEFAULT_SETTINGS: PermissionSettings = { mode: 'auto' };

/** Shared by every PermissionPolicy instance in one CLI process; keys are session ids. */
export const defaultSessionPermissionGrants = new SessionPermissionGrants();
/** A10: classifier breakers are session-scoped across turns/process
 * policy instances, keyed by session id (24h idle expiry, bounded). */
export const defaultClassifierCircuitBreakers = new ClassifierCircuitBreakers();
const MAX_SETTINGS_BYTES = 256 * 1024;
const CACHE_TTL_MS = 1_000;

type PermissionLayer = SandboxSettingsLayer & { file?: string; destination?: SettingsDestination };
export type PanelRule = { action: PermissionAction; pattern: string; source: string; destination?: SettingsDestination | 'session' };
export type PanelDirectory = { path: string; source: string; destination?: SettingsDestination; configuredValue?: string };
export interface PermissionPanelSnapshot {
  mode: PermissionMode;
  autoPolicies: AutoPolicies;
  planning: boolean;
  version: string;
  editable: boolean;
  rules: PanelRule[];
  directories: PanelDirectory[];
}

interface ResolvedPolicy {
  selectedMode?: PermissionMode;
  settings: PermissionSettings;
  rules: ReturnType<typeof normalizeRules>;
  invalid: boolean;
  loadedAt: number;
  revision: number;
  sessionMode?: PermissionMode;
  sessionAutoPolicies?: string;
  sessionKey?: string;
  additionalWorkingDirectories?: ReadonlyMap<string, unknown>;
  policyVersion: string;
  planReviewPolicyVersion?: string;
  sandboxEnabled?: boolean;
  sandboxLayers?: PermissionLayer[];
  sandboxProtectedSettings?: string[];
}

/** Loads the same workspace policy format used by Gateway for local CLI tools. */
export class PermissionPolicy {
  private static revision = 0;
  private cached?: ResolvedPolicy;
  private readonly classifierSession = new AutoClassifierSession();
  /** Last sandbox warning set audited, so repeated policy reads for
   * one command do not spam the diagnostic log. */
  private lastSandboxWarnings?: string;

  constructor(
    private readonly workspacePath: string,
    private readonly homePath: string = os.homedir(),
    private readonly options: {
      grants?: SessionPermissionGrants;
      verifyWorkspaceTrust?: () => void;
      mode?: PermissionMode | (() => PermissionMode | undefined);
      autoPolicies?: AutoPolicies | (() => AutoPolicies | undefined);
      settings?: { value: PermissionSettings; root: string };
      sources?: ReadonlySet<'user' | 'project' | 'local'>;
      additionalDirectories?: readonly string[];
      sessionId?: string | (() => string | undefined);
      /** Auto classifier model call, injected by the host; absent = disabled. */
      classify?: ClassifyFn;
      classifierModel?: string;
      userRequest?: () => string | undefined;
      onClassifierAudit?: (record: ClassifierAuditRecord) => void;
      /** Breaker registry override (tests); default is process-shared. */
      classifierBreakers?: ClassifierCircuitBreakers;
    } = {},
  ) {}

  evaluate(toolName: string, args?: Record<string, unknown>, mcpServer?: string): PermissionAction {
    return this.evaluateDecision(toolName, args, mcpServer).action;
  }

  /** Full decision with reason/ruleId/policyVersion and session-grant accounting. */
  evaluateDecision(toolName: string, args?: Record<string, unknown>, mcpServer?: string): PermissionDecision {
    // Session authorization must see external policy changes before reuse.
    const policy = this.load(!!this.options.grants || toolName==='EnterPlanMode' || toolName==='ExitPlanMode');
    if (policy.invalid) {
      return {
        action: 'deny',
        reason: 'Invalid or unsafe permission settings; denying by default.',
        policyVersion: 'invalid',
        source: 'invalid',
      };
    }
    const sessionId = typeof this.options.sessionId === 'function'
      ? this.options.sessionId()
      : this.options.sessionId;
    const sessionGrant = !policy.settings.allowManagedPermissionRulesOnly
      && (this.options.grants?.allows(sessionId, toolName, args, policy.policyVersion) ?? false);
    const result = evaluatePermissionDecision(toolName, policy.settings, policy.rules, args, mcpServer, {
      sessionGrant,
      policyVersion: policy.policyVersion,
      internalResources: true,
      nativeWorkspace: this.workspacePath,
      workingRoots: [this.workspacePath,
        ...(policy.additionalWorkingDirectories?.keys() ?? [])],
    });
    if (toolName === 'project_memory' && args && result.action !== 'deny') {
      const restriction = this.internalMemoryRestriction(args);
      if (restriction) return restriction;
    }
    return { ...result, managedRulesOnly: policy.settings.allowManagedPermissionRulesOnly === true };
  }

  /**
   * Human approved the action the paused classifier popped: resume
   * Auto for this session (issue 6). No-op when not paused, so
   * approvals of unrelated asks never clear the counters. Local hosts
   * are single-process, so the in-memory session breaker is the
   * session scope here; cloud hosts persist it in DB instead.
   */
  resumeClassifierBreaker(): void {
    this.classifierBreaker().resume();
  }

  /** Session-scoped breaker (A10); instance fallback without a session id. */
  private classifierBreaker(): AutoClassifierSession {
    const sessionId = typeof this.options.sessionId === 'function'
      ? this.options.sessionId() : this.options.sessionId;
    if (!sessionId) return this.classifierSession;
    return (this.options.classifierBreakers ?? defaultClassifierCircuitBreakers).get(sessionId);
  }

  /**
   * Async Auto layer: a default ask in Auto mode is reviewed by the injected
   * classifier model; every other decision (Manual, explicit rules, planning,
   * dontAsk, no model) returns the rule decision unchanged.
   */
  async resolveAutoDecision(
    toolName: string,
    args?: Record<string, unknown>,
    mcpServer?: string,
    decision?: PermissionDecision,
    overrides?: { classify?: ClassifyFn; model?: string; userRequest?: string },
  ): Promise<PermissionDecision> {
    const policy = this.load(true);
    const base = decision ?? this.evaluateDecision(toolName, args, mcpServer);
    if (policy.invalid) return base;
    return resolveCoreAutoDecision({
      decision: base,
      settings: policy.settings,
      input: {
        toolName,
        toolInput: args ?? {},
        workspacePath: this.workspacePath,
        userRequest: overrides?.userRequest ?? this.options.userRequest?.(),
        ruleSummary: policy.rules
          .map(rule => `${rule.action} ${rule.pattern}`)
          .slice(0, 64)
          .join('\n') || undefined,
      },
      classify: overrides?.classify ?? this.options.classify,
      session: this.classifierBreaker(),
      model: overrides?.model ?? this.options.classifierModel ?? policy.settings.classifier?.model,
      audit: record => {
        try {
          recordDiagnosticEvent('auto_classifier', { ...record });
        } catch { /* diagnostics cannot change authorization */ }
        this.options.onClassifierAudit?.(record);
      },
    });
  }

  /** Read/Write restrictions on the actual backing resource also constrain
   * structured memory operations. Default file approvals do not count here:
   * the native resource exemption is evaluated separately.
   */
  internalMemoryRestriction(args: Record<string, unknown>, workspace = this.workspacePath): PermissionDecision | undefined {
    const policy = this.load(true);
    if (policy.invalid) return { action: 'deny', reason: 'Invalid permission settings.', policyVersion: 'invalid', source: 'invalid' };
    let target: string;
    try { target = projectMemoryFilePath(workspace, this.homePath); }
    catch { return { action: 'deny', reason: 'Cannot resolve project memory resource.', policyVersion: policy.policyVersion, source: 'invalid' }; }
    return this.internalPathRestriction(target, args.action !== 'list');
  }

  getSandboxPolicy(cwd: string): SandboxPolicy {
    const resolved = this.load(true);
    if (resolved.invalid) throw new Error('Invalid permission settings; shell execution denied.');
    const failIfUnavailable = getSandboxFailIfUnavailable(resolved.sandboxLayers ?? []);
    // failIfUnavailable implies enabled (issue 6): requiring the
    // sandbox without enabling it would be a no-op switch. An enabled
    // sandbox is already mandatory in shouldUseSandbox, so on native
    // Windows / WSL1 this refuses shell instead of downgrading.
    const enabled = resolved.sandboxEnabled === true
      || process.env.OCEAN_SANDBOX_ENABLED === '1' || failIfUnavailable;
    if (!enabled) return { enabled: false, failIfUnavailable: false };
    const workspace = fs.realpathSync(this.workspacePath), executionCwd = fs.realpathSync(cwd);
    const roots = [...(resolved.additionalWorkingDirectories?.keys() ?? [])];
    const worktreeProtection = getWorktreeSandboxProtectedPaths([workspace, executionCwd, ...roots]);
    const { config, warnings } = convertToSandboxConfigWithWarnings(
      workspace, executionCwd, fs.realpathSync(this.homePath),
      roots, resolved.rules, [...(resolved.sandboxProtectedSettings ?? []), ...worktreeProtection],
      resolved.sandboxLayers ?? [], resolved.settings.allowManagedPermissionRulesOnly === true,
    );
    // A dropped passthrough grant is explicit: carried on the policy
    // for the host to surface and audited once per distinct set.
    const warningKey = warnings.join('\n');
    if (warningKey !== this.lastSandboxWarnings) {
      this.lastSandboxWarnings = warningKey;
      if (warnings.length) {
        try { recordDiagnosticEvent('sandbox_env_passthrough_dropped', { warnings: warningKey }); }
        catch { /* diagnostics cannot change authorization */ }
      }
    }
    return { enabled: true, failIfUnavailable, enabledPlatforms: getEnabledSandboxPlatforms(resolved.sandboxLayers ?? []), excludedCommands: getSandboxExcludedCommands(resolved.sandboxLayers ?? []), config,
      ...(warnings.length ? { warnings } : {}) };
  }

  /** Evaluate explicit backing-file restrictions without default file asks. */
  internalPathRestriction(target: string, write: boolean): PermissionDecision | undefined {
    const policy = this.load(true);
    if (policy.invalid) return { action: 'deny', reason: 'Invalid permission settings.', policyVersion: 'invalid', source: 'invalid' };
    const operations = write ? ['file_read', 'file_write'] : ['file_read'];
    const restricted = operations.map(name => evaluateToolDecision(name, policy.rules, { path: target }, 'manual', policy.policyVersion))
      .filter(result => result.action === 'deny' || (result.action === 'ask' && result.source === 'rule'));
    const denied = restricted.find(result => result.action === 'deny');
    if (denied) return denied;
    const ask = restricted[0];
    return ask && policy.settings.mode === 'auto' && policy.settings.autoPolicies?.dontAsk ? { ...ask, action: 'deny' } : ask;
  }

  /** Path-scoped Edit rules authorize only their matching target, never its
   * parent directory or arbitrary shell execution. */
  allowsExternalEdit(toolName: string, target: string, workspace = this.workspacePath): boolean {
    const policy = this.load(true);
    if (policy.invalid || policy.settings.planning) return false;
    const decision = evaluateToolDecision(toolName, policy.rules, { path: target }, policy.settings.mode, policy.policyVersion, undefined, { autoPolicies: policy.settings.autoPolicies, planning: policy.settings.planning });
    if (decision.action !== 'allow' || decision.source !== 'rule') return false;
    const rules = policy.rules.filter(rule => rule.action === 'allow' &&
      /^(?:Edit|Write|file_edit|file_write|file_patch|NotebookEdit|local_file_edit)\(.+\)$/.test(rule.pattern) &&
      !/\(\*\)$/.test(rule.pattern));
    const explicit = evaluateToolDecision(toolName, rules, { path: target }, 'manual', policy.policyVersion);
    return explicit.action === 'allow' && explicit.source === 'rule' &&
      checkPathSafetyForAutoEdit(target, [target], { workspace }).safe;
  }

  /** Reference order: Read restrictions win, then Edit access implies Read,
   * then an explicit Read rule can authorize an outside-root target. */
  allowsExternalRead(target: string, workspace = this.workspacePath): boolean {
    const policy = this.load(true);
    if (policy.invalid || this.internalPathRestriction(target, false)) return false;
    if (this.allowsExternalEdit('file_edit', target, workspace)) return true;
    const rules = policy.rules.filter(rule => rule.action === 'allow' &&
      /^(?:Read|file_read|local_file_read|NotebookRead)\(.+\)$/.test(rule.pattern) &&
      !/\(\*\)$/.test(rule.pattern));
    const result = evaluateToolDecision('file_read', rules, { path: target }, 'manual', policy.policyVersion);
    return result.action === 'allow' && result.source === 'rule';
  }

  /** Explicit rule authorization for a Skill, independent of generic session grants. */
  skillCommandPolicyVersion(skillId: string): string | undefined {
    const policy = this.load(true);
    if (policy.invalid || policy.settings.allowManagedPermissionRulesOnly) return undefined;
    const decision = evaluatePermissionDecision('activate_skill', policy.settings, policy.rules, { skill_name: skillId }, undefined, {
      policyVersion: policy.policyVersion,
    });
    return decision.action === 'allow' && decision.source === 'rule' ? decision.policyVersion : undefined;
  }

  /** A human may authorize a Skill only in a mode permitting interactive grants. */
  skillInteractivePolicyVersion(skillId: string): string | undefined {
    const policy = this.load(true);
    if (policy.invalid || policy.settings.allowManagedPermissionRulesOnly || policy.settings.planning || (policy.settings.mode === 'auto' && policy.settings.autoPolicies?.dontAsk)) return undefined;
    const decision = evaluatePermissionDecision('activate_skill', policy.settings, policy.rules, { skill_name: skillId }, undefined, { policyVersion: policy.policyVersion });
    return decision.action === 'deny' ? undefined : decision.policyVersion;
  }

  /** Command grants may satisfy only a default ask under a live, unmanaged policy. */
  allowsCommandGrant(toolName: string, args?: Record<string, unknown>, mcpServer?: string): boolean {
    const policy = this.load(true);
    if (policy.invalid || policy.settings.allowManagedPermissionRulesOnly) return false;
    const decision = evaluatePermissionDecision(toolName, policy.settings, policy.rules, args, mcpServer, {
      policyVersion: policy.policyVersion,
    });
    return decision.action === 'ask' && decision.source === 'default';
  }

  /** Grant one exact tool call for this session; deny rules still win. */
  grantSession(toolName: string, args: Record<string, unknown> = {}, ttlMs?: number, expected?: { sessionId: string; policyVersion: string }): void {
    const sessionId = typeof this.options.sessionId === 'function' ? this.options.sessionId() : this.options.sessionId;
    if (!this.options.grants || !sessionId) throw new Error('Session permission grants are not configured for this policy.');
    const policy = this.load(true);
    if (policy.invalid || policy.settings.allowManagedPermissionRulesOnly) {
      throw new Error('Permission policy does not permit session grants.');
    }
    if (expected && (expected.sessionId !== sessionId || expected.policyVersion !== policy.policyVersion)) {
      throw new Error('Session or policy changed during approval.');
    }
    this.options.grants.grant(sessionId, toolName, args, ttlMs, policy.policyVersion);
  }

  clearSessionGrants(): number {
    const sessionId = typeof this.options.sessionId === 'function' ? this.options.sessionId() : this.options.sessionId;
    if (!this.options.grants || !sessionId) return 0;
    return this.options.grants.clearSession(sessionId);
  }

  requiresApproval(toolName: string, args?: Record<string, unknown>, options: { alwaysAskInBypass?: boolean } = {}): boolean {
    const policy = this.load();
    const action = this.evaluate(toolName, args);
    if (action === 'ask') return true;
    if (action === 'deny' || !options.alwaysAskInBypass || policy.settings.mode !== 'bypass') return false;
    // Preserve tool-level mandatory interaction unless an explicit allow rule
    // granted this exact tool/argument in the default policy path.
    return evaluateTool(toolName, policy.rules, args, 'manual') === 'ask';
  }

  getSelectedMode(): PermissionMode {
    return this.load().selectedMode ?? 'auto';
  }

  /** Independent read-only planning restriction, orthogonal to Manual/Auto. */
  isPlanning(): boolean {
    return this.load().settings.planning === true;
  }

  /** Configured classifier model id (user/managed layers only), if any. */
  getClassifierModel(): string | undefined {
    return this.load().settings.classifier?.model;
  }

  /** Local rewind checkpoint settings (issue 4). User/managed layers
   * only (workspace layers stripped); OCEAN_DISABLE_FILE_CHECKPOINTING=1
   * forces capture off, mirroring CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING. */
  getRewindSettings(): { enabled: boolean; retentionDays: number } {
    const settings = this.load().settings;
    return {
      enabled: settings.fileCheckpointingEnabled !== false
        && process.env.OCEAN_DISABLE_FILE_CHECKPOINTING !== '1',
      retentionDays: settings.cleanupPeriodDays ?? 30,
    };
  }

  /** Sensitive-topic memory opt-in (default off). User/managed layers
   * only — workspace layers are stripped, so a cloned repo cannot
   * opt the user into storing sensitive-topic memories. Invalid
   * settings fail closed (off). */
  getMemorySensitiveTopicsEnabled(): boolean {
    const policy = this.load();
    return !policy.invalid
      && policy.settings.memorySensitiveTopicsEnabled === true;
  }

  /** Write the sensitive-topic opt-in to the user layer
   * (~/.ocean/settings.json) through the same locked, atomic
   * updateSettings path as every other settings write, preserving
   * unrelated keys. Only a trusted host calls this after the human
   * flips the Memory settings switch; no tool exposes it. Returns
   * the effective value after the write, so a managed layer that
   * overrides the user layer is visible to the caller instead of a
   * silent divergence. */
  async setMemorySensitiveTopicsEnabled(enabled: boolean): Promise<boolean> {
    if (this.load(true).settings.allowManagedPermissionRulesOnly) {
      throw new Error('Memory settings are managed; the local switch is read-only.');
    }
    await this.updateSettings('userSettings', settings => ({
      ...settings,
      memorySensitiveTopicsEnabled: enabled,
    }));
    return this.getMemorySensitiveTopicsEnabled();
  }

  /** Auto-mode policy switches (acceptEdits/dontAsk). */
  getAutoPolicies(): AutoPolicies {
    return { ...this.load().settings.autoPolicies };
  }

  /** Active Bash-scoped rules from the actual merged policy. Native policy
   * still enforces whole-tool, managed-only, session and skill restrictions. */
  getReferenceBashRules(action: PermissionAction): ReturnType<ReferenceBashPermissionContext['getRules']> {
    const p = this.load(true);
    if (p.invalid) throw new Error('Invalid permission settings.');
    const result = new Map<string, ReturnType<ReferenceBashPermissionContext['getRules']> extends ReadonlyMap<string,infer R> ? R : never>();
    for (const rule of p.rules) {
      if (rule.action !== action || rule.skill) continue;
      let value: ReturnType<typeof permissionRuleValueFromString>;
      try { value = permissionRuleValueFromString(rule.pattern); }
      catch { continue; }
      if (!['bash','local_bash'].includes(value.toolName.toLowerCase()) || !value.ruleContent) continue;
      if (!result.has(value.ruleContent)) result.set(value.ruleContent,{
        source: rule.id ?? 'active-policy',
        ruleBehavior: action, ruleValue: {toolName:'Bash',ruleContent:value.ruleContent},
      });
    }
    return result;
  }

  /** User-facing projection of the live policy, with exact source provenance. */
  getPermissionPanelSnapshot(): PermissionPanelSnapshot {
    const p = this.load(true);
    const editable = !p.invalid && !p.settings.allowManagedPermissionRulesOnly;
    const layers = p.invalid ? [] : (p.sandboxLayers ?? []).filter(layer => !p.settings.allowManagedPermissionRulesOnly || layer.source === 'managed');
    const rules: PanelRule[] = layers.flatMap(layer => normalizeRules(layer.settings).map((rule): PanelRule => ({
      action: rule.action, pattern: rule.pattern, source: layer.file ?? layer.source,
      destination: editable ? layer.source === 'session' ? 'session' : layer.destination : undefined,
    })));
    const directories: PanelDirectory[] = [];
    for (const layer of layers) {
      for (const configuredValue of layer.settings.permissions?.additionalDirectories ?? []) {
        try {
          const canonical = resolveWorkingDirectory(configuredValue, layer.sourceRoot, this.homePath);
          if (path.isAbsolute(configuredValue) && path.resolve(configuredValue) !== canonical) continue;
          if (!p.additionalWorkingDirectories?.has(canonical)) continue;
          directories.push({ path: canonical, source: layer.file ?? layer.source,
            destination: editable ? layer.destination : undefined, configuredValue });
        } catch { /* invalid configured grants are not active */ }
      }
    }
    for (const [directory, value] of p.additionalWorkingDirectories ?? []) {
      const source = (value as { source?: string } | undefined)?.source ?? 'settings';
      if (source !== 'settings' || !directories.some(d => d.path === directory)) directories.push({ path: directory, source });
    }
    return { mode: p.settings.mode ?? 'auto', autoPolicies: { ...p.settings.autoPolicies }, planning: p.settings.planning === true, version: p.policyVersion, editable, rules, directories };
  }

  /** Only the trusted interactive host calls this method after explicit confirmation.
   * All writes reuse the existing locked source-local reducer and trust checks. */
  async editPanelRule(type: 'addRules' | 'removeRules', behavior: PermissionAction, pattern: string,
    destination: SettingsDestination | 'session', expectedVersion: string): Promise<void> {
    const snapshot = this.getPermissionPanelSnapshot();
    if (!snapshot.editable || snapshot.version !== expectedVersion) throw new Error('Permission policy changed or is managed; reopen the panel.');
    if (!['userSettings', 'projectSettings', 'localSettings', 'session'].includes(destination)) throw new Error('Invalid settings destination.');
    if (!['allow', 'ask', 'deny'].includes(behavior) || !['addRules', 'removeRules'].includes(type)) throw new Error('Invalid permission rule action.');
    if (type === 'removeRules' && !snapshot.rules.some(rule => rule.action === behavior && rule.pattern === pattern && rule.destination === destination)) {
      throw new Error('This permission rule is read-only or no longer exists.');
    }
    if (type === 'addRules') {
      pattern = permissionRuleValueToString(permissionRuleValueFromString(pattern));
      if (!parsePermissionSettings({ [behavior]: [pattern] })) throw new Error('Invalid permission rule.');
    }
    if (destination === 'session') {
      const sessionId = this.activeSessionId();
      if (!sessionId || type !== 'removeRules') throw new Error('Session rule editing is unavailable.');
      this.applySessionUpdates([{ type, destination, behavior, rules: [permissionRuleValueFromString(pattern)] }], { sessionId, policyVersion: expectedVersion });
      return;
    }
    await this.updateSettings(destination, settings => {
      const latest = this.getPermissionPanelSnapshot();
      if (!latest.editable || latest.version !== expectedVersion) throw new Error('Permission policy changed; review the rule again.');
      return applyPermissionSettingsUpdate(settings, { type, destination, behavior, patterns: [pattern] });
    });
  }

  async editPanelDirectory(type: 'addDirectories' | 'removeDirectories', directory: string,
    destination: SettingsDestination, expectedVersion: string, configuredValue?: string): Promise<void> {
    const snap = this.getPermissionPanelSnapshot();
    if (!snap.editable || snap.version !== expectedVersion) throw new Error('Permission policy changed or is managed; review the directory again.');
    if (!['userSettings', 'projectSettings', 'localSettings'].includes(destination)) throw new Error('Invalid settings destination.');
    const canonical = type === 'addDirectories'
      ? resolveWorkingDirectory(directory, this.workspacePath, this.homePath) : directory;
    if (type === 'addDirectories' && path.isAbsolute(directory) && path.resolve(directory) !== canonical) throw new Error('Directory identity changed; review the path again.');
    if (type === 'removeDirectories' && !snap.directories.some(d => d.path === canonical && d.destination === destination && d.configuredValue === configuredValue)) throw new Error('This directory is read-only or no longer configured.');
    await this.updateSettings(destination, settings => {
      const latest = this.getPermissionPanelSnapshot();
      if (!latest.editable || latest.version !== expectedVersion) throw new Error('Permission policy changed; review the directory again.');
      return applyPermissionSettingsUpdate(settings, { type, destination, directories: [type === 'addDirectories' ? canonical : configuredValue!] });
    });
  }

  private activeSessionId(): string | undefined {
    return typeof this.options.sessionId === 'function' ? this.options.sessionId() : this.options.sessionId;
  }

  /** Only trusted user/approval hosts invoke this method. No tool exposes it. */
  applySessionUpdates(updates: readonly unknown[], expected?: { sessionId: string; policyVersion: string }): void {
    const sessionId = this.activeSessionId();
    const policy = this.load(true);
    if (!sessionId || policy.invalid || policy.settings.allowManagedPermissionRulesOnly) throw new Error('Session permission updates are unavailable.');
    if (expected && (expected.sessionId !== sessionId || expected.policyVersion !== policy.policyVersion)) throw new Error('Session or policy changed during approval.');
    updateSessionPermissionContext(this.workspacePath, sessionId, updates);
    PermissionPolicy.revision++;
    this.cached = undefined;
  }

  /** Use the live authority, never the task list, to enter or leave Plan mode. */
  planModeTransitionBlock(direction:'enter'|'exit'):string|undefined {
    const live=this.load(true);
    const sessionId=this.activeSessionId();
    return planningTransitionBlock({
      direction, planning:live.settings.planning===true,
      dontAsk:live.settings.mode==='auto'&&live.settings.autoPolicies?.dontAsk===true,
      activeSession:Boolean(sessionId), invalidPolicy:live.invalid,
      managedRulesOnly:Boolean(live.settings.allowManagedPermissionRulesOnly),
      managedMode:Boolean(live.sandboxLayers?.some(layer=>layer.source==='managed' && layer.settings.mode!==undefined)),
    });
  }

  /** Exact Host-bound plan file, not a working directory grant. */
  allowsPlanFile(name:string,file:string,sessionId:string):boolean {
    const live=this.load(true);
    if(this.activeSessionId()!==sessionId||live.invalid||!live.settings.planning||
        live.settings.allowManagedPermissionRulesOnly||!['file_read','file_write','file_edit'].includes(name))return false;
    const original=evaluateToolDecision(name,live.rules,{path:file},'manual',live.policyVersion);
    if(original.action==='deny'||original.action==='ask'&&original.source==='rule')return false;
    return !this.internalPathRestriction(file,name!=='file_read');
  }

  /** Only the approved native interactive tool invokes this method. */
  applyPlanModeTransition(direction:'enter'|'exit',expected:{sessionId:string;policyVersion:string}):PermissionMode {
    const blocked=this.planModeTransitionBlock(direction);
    if(blocked)throw new Error(blocked);
    if(this.activeSessionId()!==expected.sessionId||(this.getPolicyVersion()!==expected.policyVersion &&
        (direction!=='exit'||this.getPolicyVersion('ExitPlanMode')!==expected.policyVersion)))
      throw new Error('Session or policy changed during plan approval.');
    transitionSessionPlanMode(this.workspacePath, expected.sessionId, direction);
    PermissionPolicy.revision++;
    this.cached=undefined;
    return this.getSelectedMode();
  }

  canPersistBashSuggestions(): boolean {
    const live = this.load(true);
    return !!this.activeSessionId() && !live.invalid && !live.settings.allowManagedPermissionRulesOnly &&
      !live.settings.planning && !(live.settings.mode === 'auto' && live.settings.autoPolicies?.dontAsk) && (!this.options.sources || this.options.sources.has('local'));
  }

  /** Trusted pending approval only. Use the existing settings reducer and
   * lock, and recheck the session/policy epoch at the atomic write boundary. */
  async applyApprovalSuggestions(updates: readonly unknown[], expected: { sessionId: string; policyVersion: string }, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (updates.length && updates.every(update => !!update && typeof update === 'object' && (update as {destination?: string}).destination === 'session')) {
      this.applySessionUpdates(updates, expected); return;
    }
    const parsed = updates.map(parsePermissionSettingsUpdate);
    if (!parsed.length || parsed.some(update => update.type !== 'addRules' || update.destination !== 'localSettings' ||
        update.behavior !== 'allow' || !update.patterns.length || update.patterns.some(pattern => !pattern.startsWith('Bash(') || !pattern.endsWith(')'))))
      throw new Error('Unsupported persistent approval suggestion.');
    const verify = () => {
      signal?.throwIfAborted();
      if (!this.canPersistBashSuggestions() || this.activeSessionId() !== expected.sessionId || this.getPolicyVersion() !== expected.policyVersion)
        throw new Error('Session or policy changed during approval.');
    };
    verify();
    await this.updateSettings('localSettings', settings => {
      verify();
      return parsed.reduce(applyPermissionSettingsUpdate, settings);
    }, signal, verify);
  }

  getAdditionalWorkingDirectories(): ReadonlyMap<string, unknown> {
    return new Map(this.load(true).additionalWorkingDirectories ?? []);
  }

  clearSessionUpdates(): void {
    const sessionId = this.activeSessionId();
    if (sessionId) clearSessionPermissionContext(this.workspacePath, sessionId);
    PermissionPolicy.revision++;
    this.cached = undefined;
  }

  /** Approval and dispatch checkpoints must observe external settings edits
   * even when ordinary permission decisions are still inside the cache TTL. */
  getPolicyVersion(toolName?: string): string {
    const live = this.load(true);
    return toolName === 'ExitPlanMode' ? live.planReviewPolicyVersion ?? live.policyVersion : live.policyVersion;
  }

  async setWorkspaceMode(mode: PermissionMode): Promise<void> {
    await this.updateSettings('localSettings', settings => ({ ...settings, mode }));
  }

  async applyHookUpdates(updates: readonly unknown[], signal?: AbortSignal): Promise<void> {
    if (this.load().settings.allowManagedPermissionRulesOnly) throw new Error('Permission updates are disabled by managed settings.');
    // Validate the entire batch before changing any files.
    const changes = updates.map(parsePermissionSettingsUpdate).map(change => {
      if (change.type !== 'addDirectories') return change;
      const root = change.destination === 'userSettings' ? this.homePath : this.workspacePath;
      return { ...change, directories: change.directories.map(directory => resolveWorkingDirectory(directory, root, this.homePath)) };
    });
    const destinations = new Set(changes.map(change => change.destination));
    for (const destination of destinations) {
      const matching = changes.filter(change => change.destination === destination);
      await this.updateSettings(destination, settings => {
        signal?.throwIfAborted();
        return matching.reduce(applyPermissionSettingsUpdate, settings);
      }, signal);
    }
  }

  private async updateSettings(
    destination: SettingsDestination,
    update: (settings: PermissionSettings) => PermissionSettings,
    signal?: AbortSignal,
    verifyBeforeCommit?: () => void,
  ): Promise<void> {
    this.options.verifyWorkspaceTrust?.();
    const root = fs.realpathSync(destination === 'userSettings' ? this.homePath : this.workspacePath);
    const configDir = path.join(root, '.ocean');
    try {
      fs.mkdirSync(configDir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const verifyDirectory = () => {
      const info = fs.lstatSync(configDir);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Ocean settings directory is unsafe.');
    };
    verifyDirectory();
    const filePath = path.join(configDir, destination === 'localSettings' ? 'settings.local.json' : 'settings.json');
    await withProcessFileLock(filePath, async () => {
      verifyDirectory();
      const current = this.readSettings(root, filePath);
      if (current === 'invalid') throw new Error('Permission settings are invalid or unsafe.');
      const updated = update(current ?? {});
      const serialized = JSON.stringify(updated, null, 2) + '\n';
      if (Buffer.byteLength(serialized) > MAX_SETTINGS_BYTES) throw new Error('Permission settings exceed the size limit.');
      await atomicWriteFile(filePath, serialized, {
        defaultMode: 0o600,
        beforeCommit: async () => {
          signal?.throwIfAborted();
          this.options.verifyWorkspaceTrust?.();
          verifyBeforeCommit?.();
          verifyDirectory();
        },
      });
    });

    PermissionPolicy.revision++;
    this.cached = undefined;
  }

  private load(fresh = false): ResolvedPolicy {
    const now = Date.now();
    // Check consent before even a cached project configuration can be used.
    try { this.options.verifyWorkspaceTrust?.(); }
    catch { return this.cacheInvalid(now); }
    const sessionMode = typeof this.options.mode === 'function' ? this.options.mode() : this.options.mode;
    const optionAutoPolicies = typeof this.options.autoPolicies === 'function' ? this.options.autoPolicies() : this.options.autoPolicies;
    const sessionAutoPolicies = JSON.stringify(optionAutoPolicies ?? null);
    const sessionKey = this.activeSessionId();
    const revision = PermissionPolicy.revision;
    if (!fresh && this.cached && this.cached.revision === revision && this.cached.sessionMode === sessionMode && this.cached.sessionAutoPolicies === sessionAutoPolicies && this.cached.sessionKey === sessionKey && now - this.cached.loadedAt < CACHE_TTL_MS) return this.cached;

    let workspaceRoot: string;
    let homeRoot: string;
    try {
      workspaceRoot = fs.realpathSync(this.workspacePath);
      homeRoot = fs.realpathSync(this.homePath);
    } catch {
      return this.cacheInvalid(now);
    }
    const paths = [
      { source: 'user' as const, root: homeRoot, file: path.join(homeRoot, '.claude', 'settings.json') },
      { source: 'user' as const, root: homeRoot, file: path.join(homeRoot, '.ocean', 'settings.json') },
      { source: 'project' as const, root: workspaceRoot, file: path.join(workspaceRoot, '.claude', 'settings.json') },
      { source: 'project' as const, root: workspaceRoot, file: path.join(workspaceRoot, '.ocean', 'settings.json') },
      { source: 'local' as const, root: workspaceRoot, file: path.join(workspaceRoot, '.claude', 'settings.local.json') },
      { source: 'local' as const, root: workspaceRoot, file: path.join(workspaceRoot, '.ocean', 'settings.local.json') },
    ].filter(({ source }) => !this.options.sources || this.options.sources.has(source));
    const managedSource = getManagedPermissionPaths();
    if (managedSource.invalid) return this.cacheInvalid(now);
    const managedPaths = managedSource.files.map((file) => ({ root: path.parse(file).root, file }));
    const managedLayers: PermissionLayer[] = [];
    for (const { root, file } of managedPaths) {
      const value = this.readSettings(root, file);
      if (value === 'invalid' || (managedSource.required && !value)) return this.cacheInvalid(now);
      if (value) managedLayers.push({ settings: value, sourceRoot: workspaceRoot, source: 'managed', file });
    }
    const managed = mergeManagedPermissionSettings(managedLayers.map(layer => layer.settings));

    const layers: typeof managedLayers = [];
    let invalid = false;

    for (const { root, file, source } of paths) {
      const value = this.readSettings(root, file);
      if (value === 'invalid') {
        invalid = true;
        break;
      }
      if (value) layers.push({
        settings: source === 'project' || source === 'local' ? stripWorkspaceEscalation(value) : value,
        sourceRoot: root, source, file,
        destination: path.basename(path.dirname(file)) === '.ocean'
          ? source === 'user' ? 'userSettings' : source === 'project' ? 'projectSettings' : 'localSettings'
          : undefined,
      });
    }

    const commandSettings = this.options.settings;
    if (commandSettings) layers.push({ settings: commandSettings.value, sourceRoot: commandSettings.root, source: 'command' });
    let session: ReturnType<typeof readSessionPermissionContext>;
    try { session = readSessionPermissionContext(workspaceRoot, sessionKey); }
    catch { return this.cacheInvalid(now); }
    if (!managed.allowManagedPermissionRulesOnly) layers.push({ settings: session.settings, sourceRoot: workspaceRoot, source: 'session' });
    layers.push(...managedLayers);
    const additionalWorkingDirectories = new Map<string, unknown>();
    const allowedLayers = managed.allowManagedPermissionRulesOnly ? managedLayers : layers;
    for (const layer of allowedLayers) {
      for (const directory of layer.settings.permissions?.additionalDirectories ?? []) {
        try {
          const canonical = resolveWorkingDirectory(directory, layer.sourceRoot, homeRoot);
          // Persisted canonical absolute grants must not follow a replaced symlink.
          if (path.isAbsolute(directory) && path.resolve(directory) !== canonical) continue;
          additionalWorkingDirectories.set(canonical, { path: canonical, source: 'settings' });
        } catch { /* Unavailable configured directories grant nothing. */ }
      }
    }
    if (!managed.allowManagedPermissionRulesOnly) {
      for (const directory of this.options.additionalDirectories ?? []) {
        try {
          const canonical = resolveWorkingDirectory(directory, workspaceRoot, homeRoot);
          if (path.resolve(directory) === canonical) additionalWorkingDirectories.set(canonical, { path: canonical, source: 'cliArg' });
        } catch { /* Startup validation reports invalid flags; stale roots grant nothing. */ }
      }
      for (const [directory, value] of session.additionalWorkingDirectories) additionalWorkingDirectories.set(directory, value);
    }
    let settings: PermissionSettings = { ...DEFAULT_SETTINGS };
    for (const { settings: layer, source } of layers) {
      // Sandbox keys merge per layer (env passthrough unions) instead
      // of a later layer's whole block replacing an earlier grant;
      // only user/managed layers may grant passthrough, and a user
      // grant does not survive allowManagedPermissionRulesOnly.
      const sandbox = mergeSandboxSettings(settings.sandbox, layer.sandbox,
        source === 'managed' || (source === 'user' && !managed.allowManagedPermissionRulesOnly));
      settings = {
        ...settings,
        ...layer,
        autoPolicies: { ...(settings.autoPolicies ?? {}), ...(layer.autoPolicies ?? {}) },
        mcp: {
          servers: { ...(settings.mcp?.servers ?? {}), ...(layer.mcp?.servers ?? {}) },
        },
        ...(sandbox !== undefined ? { sandbox } : {}),
      };
    }
    settings.mode = managed.mode ?? (!managed.allowManagedPermissionRulesOnly ? session.settings.mode : undefined) ?? sessionMode ?? settings.mode ?? 'auto';
    // Host-supplied switches sit below session/managed switches, above files.
    const fileAutoPolicies = layers.filter(layer => layer.source !== 'session' && layer.source !== 'managed')
      .reduce<AutoPolicies>((merged, layer) => ({ ...merged, ...(layer.settings.autoPolicies ?? {}) }), {});
    settings.autoPolicies = { ...fileAutoPolicies, ...(optionAutoPolicies ?? {}),
      ...(!managed.allowManagedPermissionRulesOnly ? session.settings.autoPolicies ?? {} : {}),
      ...(managed.autoPolicies ?? {}) };
    // Classifier rules are security-sensitive: only user/managed layers may
    // set them (project/local already stripped; session/command excluded too).
    const classifierLayers = layers.filter(layer => layer.source === 'user' || layer.source === 'managed');
    settings.classifier = managed.classifier
      ?? [...classifierLayers].reverse().find(layer => layer.settings.classifier)?.settings.classifier;
    const selectedMode = settings.mode;
    if (session.planning) settings.planning = true;
    settings.allowManagedPermissionRulesOnly = managed.allowManagedPermissionRulesOnly === true;
    if (invalid) {
      settings = {
        mode: 'manual',
        rules: [{ action: 'deny', pattern: '*', comment: 'Invalid settings file; repair it before running tools.' }],
      };
    }

    // A pending plan review is independent of Manual/Auto selection. Only
    // the trusted session selection is excluded; all configured files, rules,
    // directory grants, auto policies and the planning restriction stay pinned.
    const { mode: reviewSelection, ...reviewSettings } = session.settings;
    const reviewVersion = !invalid && session.planning && !managed.allowManagedPermissionRulesOnly &&
      (selectedMode === 'manual' || selectedMode === 'auto' || selectedMode === 'bypass') &&
      (reviewSelection === undefined || reviewSelection === 'manual' || reviewSelection === 'auto' || reviewSelection === 'bypass')
      ? 'plan-review-' + this.computePolicyVersion([...paths, ...managedPaths], sessionMode,
          JSON.stringify([reviewSettings, optionAutoPolicies ?? null, [...additionalWorkingDirectories.keys()].sort(), true]))
      : undefined;
    this.cached = {
      planReviewPolicyVersion: reviewVersion,
      selectedMode: invalid ? 'manual' : selectedMode,
      settings,
      rules: uniquePermissionRuleIds((managed.allowManagedPermissionRulesOnly ? managedLayers : layers).slice().reverse().flatMap(({ settings: layer, sourceRoot }) => normalizeRules(layer, { settingsRoot: sourceRoot, workspaceRoot, homeRoot }))),
      invalid,
      loadedAt: now,
      revision,
      sessionMode,
      sessionAutoPolicies,
      sessionKey,
      additionalWorkingDirectories: invalid ? new Map() : additionalWorkingDirectories,
      sandboxEnabled: layers.some(layer => layer.settings.sandbox?.enabled === true),
      sandboxLayers: layers,
      sandboxProtectedSettings: [...paths, ...managedPaths].map(item => item.file),
      policyVersion: invalid ? 'invalid' : this.computePolicyVersion([...paths, ...managedPaths], sessionMode, JSON.stringify([managed.allowManagedPermissionRulesOnly ? {} : session.settings, optionAutoPolicies ?? null, [...additionalWorkingDirectories.keys()].sort(), Boolean(session.planning)])),
    };
    return this.cached;
  }

  /** Hash the exact files loaded so policy changes invalidate old approvals. */
  private computePolicyVersion(paths: Array<{ root: string; file: string }>, sessionMode?: PermissionMode, sessionContext?: string): string {
    const hash = createHash('sha256');
    if (sessionMode) hash.update(`session-mode\0${sessionMode}\0`);
    if (this.options.settings) hash.update(JSON.stringify(this.options.settings));
    if (sessionContext) hash.update(sessionContext);
    for (const { file } of [...paths].sort((a, b) => a.file.localeCompare(b.file))) {
      try {
        const info = fs.lstatSync(file);
        if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SETTINGS_BYTES) {
          hash.update(`unsafe\0${file}\0`);
          continue;
        }
        hash.update(`${file}\0`);
        hash.update(fs.readFileSync(file));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') hash.update(`error\0${file}\0`);
      }
    }
    return `sha256-${hash.digest('hex')}`;
  }

  private cacheInvalid(now: number): ResolvedPolicy {
    this.cached = {
      settings: { mode: 'manual', rules: [{ action: 'deny', pattern: '*' }] },
      rules: normalizeRules({ mode: 'manual', rules: [{ action: 'deny', pattern: '*' }] }),
      invalid: true,
      loadedAt: now,
      revision: PermissionPolicy.revision,
      policyVersion: 'invalid',
    };
    return this.cached;
  }

  private readSettings(root: string, filePath: string): PermissionSettings | null | 'invalid' {
    try {
      const relativePath = path.relative(root, filePath);
      if (relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) return 'invalid';
      let current = root;
      const segments = relativePath.split(path.sep);
      for (let index = 0; index < segments.length; index += 1) {
        current = path.join(current, segments[index]);
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink()) return 'invalid';
        const isLast = index === segments.length - 1;
        if (isLast ? !stat.isFile() || stat.size > MAX_SETTINGS_BYTES : !stat.isDirectory()) return 'invalid';
      }
      const parsed: unknown = JSON.parse(fs.readFileSync(current, 'utf8'));
      return parsePermissionSettings(parsed) ?? 'invalid';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      return 'invalid';
    }
  }
}
