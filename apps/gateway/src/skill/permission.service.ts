import { getManagedPermissionPaths, mergeManagedPermissionSettings, parsePermissionSettings, uniquePermissionRuleIds, evaluatePermissionDecision, resolveAutoDecision as resolveCoreAutoDecision, type PermissionDecision, type ClassifyFn, type ClassifierAuditRecord, type ClassifierBreakerState, type ClassifierBreakerStore } from '@ocean/core';
import { ClassifierBreakerDbStore, breakerSessionKey } from './classifier-breaker.store';
import { capLifePermissionMode } from '../olo/olo-life-policy';
import { AUTO_CLASSIFIER } from './auto-classifier.token';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  PermissionSettings,
  PermissionAction,
  PermissionMode,
  AutoPolicies,
  NormalizedRule,
  normalizeRules,
} from './permission.types';

/**
 * Cloud permission policy (A3+A4).
 *
 * Layers, lowest to highest: the caller's own user layer (DB row
 * UserPermissionSettings, one per user — never a shared file), then the
 * administrator managed layer (files on the gateway/worker host). There is
 * no project/local file layer in the cloud: a Run has no workspace
 * filesystem, and the old Gateway-global ~/.ocean/settings.json was shared
 * by every user and not even shared between the gateway and worker
 * containers, so it is retired without migration (development stage).
 *
 * Effective mode for a Run: managed mode (ceiling, when set) ?? session
 * mode (Session.permissionMode, stamped server-side onto the Run) ??
 * user-layer mode ?? 'auto'. Deny/ask rules from any layer win over the
 * mode, including bypass; allowManagedPermissionRulesOnly drops the user
 * layer's rules entirely.
 *
 * Synchronous evaluation reads a per-user snapshot loaded by
 * ensureUserPolicy() at async entry points. A cache miss fails closed
 * (deny, "policy not loaded") instead of falling back to a shared default.
 */

export type PermissionRuleSource = 'user' | 'managed';
export interface SourcedRule extends NormalizedRule {
  source: PermissionRuleSource;
}

export interface UserPolicySnapshot {
  userId: string;
  /** UserPermissionSettings.version; 0 when the user has no row yet. */
  rowVersion: number;
  /** Raw user layer exactly as stored ({} when no row). Never flattened. */
  userSettings: Record<string, unknown>;
  /** Merged managed layer ({} when no managed settings are deployed). */
  managedSettings: PermissionSettings;
  allowManagedPermissionRulesOnly: boolean;
  /** Effective rules with provenance, managed first. */
  rules: SourcedRule[];
  loadedAt: number;
}

interface CachedSnapshot extends UserPolicySnapshot {
  managedFingerprint: string;
  /** Parsed layers kept for effective-settings derivation. */
  userParsed: PermissionSettings;
  invalid: boolean;
}

const DEFAULT_MAX_MCP_OUTPUT_TOKENS = 25_000;
export const PERMISSION_MODES: readonly PermissionMode[] = ['manual', 'auto', 'bypass'];
export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === 'manual' || value === 'auto' || value === 'bypass';
}

@Injectable()
export class PermissionService {
  private readonly logger = new Logger(PermissionService.name);

  constructor(
    // Retained for test-construction compatibility; the cloud policy no
    // longer reads a user-home settings file.
    @Optional() @Inject('PERMISSION_USER_HOME') private readonly policyHome?: string,
    @Optional() @Inject(AUTO_CLASSIFIER) private readonly classifier?: ClassifyFn & { withModel?: (settingsModel?: string, runModelId?: string) => ClassifyFn; resolveModelLabel?: (settingsModel?: string, runModelId?: string) => string | undefined },
    @Optional() @Inject('PRISMA_CLIENT') private readonly prisma?: PrismaClient,
  ) {}

  /** Session-scoped classifier circuit breaker (issue 6): one DB row
   * per user + session, shared by Gateway and Worker with atomic
   * increments — the A10 in-process map let each process count its
   * own 3/20, so alternating processes bypassed the pause. Without a
   * DB handle the store rejects and Auto asks the human instead of
   * classifying against unprovable counters. */
  private classifierBreaker(userId: string, sessionKey?: string): ClassifierBreakerDbStore {
    if (!this.prisma) {
      throw new Error('classifier breaker store unavailable');
    }
    return new ClassifierBreakerDbStore(
      this.prisma, userId, breakerSessionKey(sessionKey ?? '__default__'));
  }

  /**
   * Human approved the action the paused classifier popped: resume
   * Auto for that session (consecutive counter cleared; cumulative
   * already reset when it triggered). No-op when not paused. Called
   * from the approval decision path; a store failure is logged and
   * leaves Auto paused (fail closed) rather than failing the approval.
   */
  async resumeClassifierBreaker(
    userId: string, sessionKey?: string,
  ): Promise<ClassifierBreakerState | undefined> {
    try {
      return await this.classifierBreaker(userId, sessionKey).resume();
    } catch (error) {
      this.logger.error(
        `Failed to resume classifier breaker for ${userId}: ${(error as Error).message}`);
      return undefined;
    }
  }

  /** Per-user snapshots; one user's policy can never leak into another's. */
  private readonly cache = new Map<string, CachedSnapshot>();

  /**
   * Load (or refresh) the caller's policy snapshot: their DB user layer
   * merged under the managed file layer. Call at every async entry point
   * before synchronous evaluation.
   *
   * The row is re-read on every call (one primary-key lookup) and the
   * parsed snapshot is reused only when the row version, the stored
   * settings and the managed fingerprint all still match. Settings are
   * saved through the Gateway while approvals execute in the Worker —
   * separate containers with separate caches — so a time-based cache
   * would let an approved call execute under a policy the user already
   * tightened, defeating the policyVersion pin on the approval. The
   * managed layer is likewise fingerprinted per call, as the retired
   * file layer was.
   */
  async ensureUserPolicy(userId: string): Promise<UserPolicySnapshot> {
    const fingerprint = this.managedFingerprint();
    let row: { settings: unknown; version: number } | null = null;
    let invalid = false;
    if (this.prisma?.userPermissionSettings) {
      row = await this.prisma.userPermissionSettings.findUnique({
        where: { userId },
        select: { settings: true, version: true },
      });
    } else {
      // No DB handle means the user layer cannot be proven; fail closed
      // rather than evaluating against a shared default.
      invalid = true;
    }
    const cached = this.cache.get(userId);
    const rawUser = row && row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings)
      ? row.settings as Record<string, unknown>
      : {};
    if (cached && cached.managedFingerprint === fingerprint
      && cached.rowVersion === (row?.version ?? 0)
      && JSON.stringify(cached.userSettings) === JSON.stringify(rawUser)) {
      return cached;
    }
    const snapshot = this.buildSnapshot(userId, row, fingerprint, invalid);
    this.cache.set(userId, snapshot);
    return snapshot;
  }

  /** Drop one user's snapshot (settings saved / rule appended), or all. */
  invalidateCache(userId?: string): void {
    if (userId === undefined) this.cache.clear();
    else this.cache.delete(userId);
  }

  private buildSnapshot(
    userId: string,
    row: { settings: unknown; version: number } | null,
    managedFingerprint: string,
    forceInvalid: boolean,
  ): CachedSnapshot {
    const managedLayers = this.loadManagedLayers();
    const managed = mergeManagedPermissionSettings(managedLayers);
    const allowManagedPermissionRulesOnly = managed.allowManagedPermissionRulesOnly === true;

    const rawUser = row && row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings)
      ? row.settings as Record<string, unknown>
      : {};
    const userParsed = row ? parsePermissionSettings(rawUser) : {};
    // A stored user layer that no longer validates must not silently widen.
    const invalid = forceInvalid || (row !== null && userParsed === null);

    const origin = { settingsRoot: process.cwd() };
    const managedRules = managedLayers.flatMap(layer =>
      normalizeRules(layer, origin).map(rule => ({ ...rule, source: 'managed' as const })));
    const userRules = invalid || allowManagedPermissionRulesOnly || !userParsed
      ? []
      : normalizeRules(userParsed, origin).map(rule => ({ ...rule, source: 'user' as const }));
    const invalidRules = invalid
      ? normalizeRules({ rules: [{ action: 'deny', pattern: '*', comment: 'Permission policy unavailable; denying by default.' }] }, origin)
        .map(rule => ({ ...rule, source: 'user' as const }))
      : [];
    const rules = uniquePermissionRuleIds([...invalidRules, ...managedRules, ...userRules]) as SourcedRule[];
    // uniquePermissionRuleIds preserves order/extra fields; re-attach source
    // defensively in case a future core version rebuilds rule objects.
    rules.forEach((rule, index) => {
      rule.source = index < invalidRules.length ? 'user'
        : index < invalidRules.length + managedRules.length ? 'managed' : 'user';
    });

    return {
      userId,
      rowVersion: row?.version ?? 0,
      userSettings: rawUser,
      managedSettings: managed,
      allowManagedPermissionRulesOnly,
      rules,
      loadedAt: Date.now(),
      managedFingerprint,
      userParsed: userParsed ?? {},
      invalid,
    };
  }

  private loadManagedLayers(): PermissionSettings[] {
    const source = getManagedPermissionPaths();
    const layers: PermissionSettings[] = [];
    for (const file of source.files) {
      const value = this.tryLoadJson(file);
      if (value) layers.push(value);
      else if (source.required) layers.push({ rules: [{ action: 'deny', pattern: '*' }] });
    }
    if (source.invalid) layers.push({ rules: [{ action: 'deny', pattern: '*' }] });
    return layers;
  }

  /** Fingerprint the managed files so approvals pin what the user saw. */
  private managedFingerprint(): string {
    const source = getManagedPermissionPaths();
    const hash = createHash('sha256');
    if (source.invalid) hash.update('invalid managed settings path');
    if (source.required) hash.update('managed settings required');
    for (const file of [...source.files].sort()) {
      let fd: number | undefined;
      try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.size > 256 * 1024) {
          hash.update(`unsafe\0${file}\0`);
          continue;
        }
        hash.update(`${file}\0`);
        hash.update(fs.readFileSync(fd));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') hash.update(`error\0${file}\0`);
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
    }
    return hash.digest('hex');
  }

  private snapshot(userId: string): CachedSnapshot | undefined {
    return this.cache.get(userId);
  }

  /**
   * Effective settings for one user under an optional session mode.
   * Mode resolution: managed (ceiling) ?? session ?? user layer ?? 'auto'.
   * Life-scene device turns (docs/specs/olo-device.md) cap the resolved mode at
   * auto: bypass from any layer is downgraded, manual stays manual.
   * Returns undefined when the policy was never loaded (fail closed).
   */
  effectiveSettings(
    userId: string,
    sessionMode?: PermissionMode,
    lifeConservative = false,
  ): PermissionSettings | undefined {
    const snap = this.snapshot(userId);
    if (!snap) return undefined;
    if (snap.invalid) {
      return {
        mode: 'manual',
        rules: [{ action: 'deny', pattern: '*', comment: 'Permission policy unavailable; denying by default.' }],
        allowManagedPermissionRulesOnly: snap.allowManagedPermissionRulesOnly,
      };
    }
    const managed = snap.managedSettings;
    const user = snap.userParsed;
    const autoPolicies = user.autoPolicies || managed.autoPolicies
      ? { ...user.autoPolicies, ...managed.autoPolicies }
      : undefined;
    return {
      mode: lifeConservative
        ? capLifePermissionMode(managed.mode ?? sessionMode ?? user.mode ?? 'auto')
        : managed.mode ?? sessionMode ?? user.mode ?? 'auto',
      ...(autoPolicies !== undefined && { autoPolicies }),
      planning: managed.planning ?? user.planning ?? false,
      classifier: managed.classifier ?? user.classifier,
      allowManagedPermissionRulesOnly: snap.allowManagedPermissionRulesOnly,
      maxMcpOutputTokens: managed.maxMcpOutputTokens ?? user.maxMcpOutputTokens ?? DEFAULT_MAX_MCP_OUTPUT_TOKENS,
      mcp: { servers: { ...(user.mcp?.servers ?? {}), ...(managed.mcp?.servers ?? {}) } },
    };
  }

  /**
   * Merged effective settings (compatibility name for loadSettings).
   * Fail-closed deny-all when the user's policy was not loaded.
   */
  loadSettings(
    userId: string,
    sessionMode?: PermissionMode,
    lifeConservative = false,
  ): PermissionSettings {
    return this.effectiveSettings(userId, sessionMode, lifeConservative) ?? {
      mode: 'manual',
      rules: [{ action: 'deny', pattern: '*', comment: 'Permission policy not loaded; denying by default.' }],
    };
  }

  evaluateTool(
    userId: string,
    toolName: string,
    args?: unknown,
    mcpServer?: string,
    sessionMode?: PermissionMode,
    lifeConservative = false,
  ): PermissionAction {
    return this.evaluateToolDecision(
      userId, toolName, args, mcpServer, sessionMode, lifeConservative,
    ).action;
  }

  /** Full decision used by Worker audit/denial messages. */
  evaluateToolDecision(
    userId: string,
    toolName: string,
    args?: unknown,
    mcpServer?: string,
    sessionMode?: PermissionMode,
    lifeConservative = false,
  ): PermissionDecision {
    const snap = this.snapshot(userId);
    if (!snap) {
      return {
        action: 'deny',
        reason: 'Permission policy not loaded for this user; denying by default.',
        ruleId: 'policy:not-loaded',
        policyVersion: this.unloadedPolicyVersion(userId),
        source: 'invalid',
      };
    }
    const settings = this.effectiveSettings(userId, sessionMode, lifeConservative)!;
    const decision = evaluatePermissionDecision(toolName, settings, snap.rules, args, mcpServer, {
      policyVersion: this.policyVersion(snap, settings.mode ?? 'auto'),
    });
    return snap.allowManagedPermissionRulesOnly ? { ...decision, managedRulesOnly: true } : decision;
  }

  /**
   * Async Auto layer: a default ask in effective Auto mode is reviewed by
   * the injected classifier model. Manual/Bypass sessions, explicit rules,
   * planning, dontAsk and missing-model cases return the rule decision
   * unchanged — the classifier follows the effective (session) mode, so a
   * manual session never leaks a classifier allow from a host auto default.
   */
  async resolveAutoDecision(
    userId: string,
    toolName: string,
    args: unknown,
    options: {
      decision?: PermissionDecision;
      mcpServer?: string;
      sessionKey?: string;
      sessionMode?: PermissionMode;
      /** Life-scene device turn: cap bypass at auto (docs/specs/olo-device.md). */
      lifeConservative?: boolean;
      userRequest?: string;
      /** Run's main model id, selects the classifier provider tier. */
      modelId?: string;
      audit?: (record: ClassifierAuditRecord) => void;
    } = {},
  ): Promise<PermissionDecision> {
    await this.ensureUserPolicy(userId);
    const settings = this.loadSettings(userId, options.sessionMode, options.lifeConservative);
    const decision = options.decision
      ?? this.evaluateToolDecision(userId, toolName, args, options.mcpServer, options.sessionMode, options.lifeConservative);
    let breaker: ClassifierBreakerStore;
    try {
      breaker = this.classifierBreaker(userId, options.sessionKey);
    } catch {
      // No DB handle: hand core a store that always rejects so the
      // decision falls back to asking, never to a classifier allow
      // against counters this process cannot prove.
      const unavailable = async (): Promise<never> => {
        throw new Error('classifier breaker store unavailable');
      };
      breaker = {
        load: unavailable, recordVerdict: unavailable,
        recordNoVerdict: unavailable,
      };
    }
    const snap = this.snapshot(userId);
    return resolveCoreAutoDecision({
      decision,
      settings,
      input: {
        toolName,
        toolInput: args ?? {},
        userRequest: options.userRequest,
        ruleSummary: (snap?.rules ?? [])
          .map(rule => `${rule.action} ${rule.pattern}`)
          .slice(0, 64)
          .join('\n') || undefined,
      },
      classify: this.classifier?.withModel
        ? this.classifier.withModel(settings.classifier?.model, options.modelId)
        : this.classifier,
      breaker,
      model: this.classifier?.resolveModelLabel?.(settings.classifier?.model, options.modelId)
        ?? process.env.OCEAN_CLASSIFIER_MODEL ?? settings.classifier?.model,
      audit: record => {
        this.logger.log(
          `Auto classifier ${record.outcome} for ${record.toolName} (${record.latencyMs}ms): ${record.reason}`,
        );
        options.audit?.(record);
      },
    });
  }

  /**
   * Policy fingerprint pinning user + row version + managed files +
   * effective mode, so approvals/audit record exactly what decided.
   */
  getPolicyVersion(
    userId: string,
    sessionMode?: PermissionMode,
    lifeConservative = false,
  ): string {
    const snap = this.snapshot(userId);
    if (!snap) return this.unloadedPolicyVersion(userId);
    const mode = this.effectiveSettings(userId, sessionMode, lifeConservative)?.mode ?? 'auto';
    return this.policyVersion(snap, mode);
  }

  /**
   * Plan-review fingerprint: like getPolicyVersion but normalized without
   * the session mode, so switching Manual/Auto/Bypass while a plan review
   * is pending does not falsely report the review as stale (mirrors the
   * local planReviewPolicyVersion). Rule/managed/user-layer changes still
   * invalidate the review.
   */
  getPlanPolicyVersion(userId: string): string {
    const snap = this.snapshot(userId);
    if (!snap) return this.unloadedPolicyVersion(userId);
    const mode = snap.managedSettings.mode ?? snap.userParsed.mode ?? 'auto';
    return this.policyVersion(snap, snap.invalid ? 'manual' : mode);
  }

  private policyVersion(snap: CachedSnapshot, effectiveMode: PermissionMode): string {
    const hash = createHash('sha256');
    hash.update(JSON.stringify([
      snap.userId, snap.rowVersion, snap.managedFingerprint, effectiveMode, snap.invalid,
    ]));
    return `sha256-${hash.digest('hex')}`;
  }

  private unloadedPolicyVersion(userId: string): string {
    return `policy-not-loaded-${createHash('sha256').update(userId).digest('hex').slice(0, 16)}`;
  }

  isAutoAllowed(userId: string, toolName: string, args?: unknown, sessionMode?: PermissionMode): boolean {
    return this.evaluateTool(userId, toolName, args, undefined, sessionMode) === 'allow';
  }

  isDenied(userId: string, toolName: string, args?: unknown, sessionMode?: PermissionMode): boolean {
    return this.evaluateTool(userId, toolName, args, undefined, sessionMode) === 'deny';
  }

  requiresApproval(userId: string, toolName: string, args?: unknown, sessionMode?: PermissionMode): boolean {
    return this.evaluateTool(userId, toolName, args, undefined, sessionMode) === 'ask';
  }

  /** Effective permission mode for the user under an optional session mode. */
  getMode(
    userId: string,
    sessionMode?: PermissionMode,
    lifeConservative = false,
  ): PermissionMode {
    return this.loadSettings(userId, sessionMode, lifeConservative).mode ?? 'auto';
  }

  /** Auto sub-policies configured alongside mode: 'auto', if any. */
  getAutoPolicies(userId: string, sessionMode?: PermissionMode): AutoPolicies | undefined {
    const autoPolicies = this.loadSettings(userId, sessionMode).autoPolicies;
    return autoPolicies ? { ...autoPolicies } : undefined;
  }

  getMaxMcpOutputTokens(userId: string): number {
    return this.loadSettings(userId).maxMcpOutputTokens ?? DEFAULT_MAX_MCP_OUTPUT_TOKENS;
  }

  /** Effective rules with provenance for inspection/settings UI. */
  getRules(userId: string): SourcedRule[] {
    return this.snapshot(userId)?.rules ?? [];
  }

  private tryLoadJson(filePath: string): PermissionSettings | null {
    try {
      const relative = path.relative(path.parse(filePath).root, filePath);
      let current = path.parse(filePath).root;
      for (const segment of relative.split(path.sep)) {
        current = path.join(current, segment);
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink() && current !== '/var' && current !== '/tmp') throw new Error('symlinked settings path');
      }
      if (fs.statSync(filePath).size > 256 * 1024) throw new Error('settings file too large');
      const raw = fs.readFileSync(filePath, 'utf-8');
      const value = parsePermissionSettings(JSON.parse(raw));
      if (!value) throw new Error('settings schema is invalid');
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      this.logger.error(`Failed to load managed permission settings from ${filePath}: ${(error as Error).message}`);
      // A broken managed policy file must not silently fall back to a more permissive layer.
      return {
        mode: 'manual',
        rules: [{ action: 'deny', pattern: '*', comment: 'Invalid managed settings file; repair it before running tools.' }],
      };
    }
  }
}
