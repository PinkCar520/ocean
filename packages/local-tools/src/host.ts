import type { Attributes } from '@opentelemetry/api';
import type { SecurityAuditResult, SecurityPathFs } from './utils/security.js';

/**
 * Host contract for the shared local tool layer.
 *
 * CLI and Desktop both host these tools; everything a host must supply
 * (workspace identity, permission callbacks, sandbox policy, skill channel)
 * is declared here so the tool implementations never import a host app.
 */

export type DeepImmutable<T> =
  T extends (...args: infer _Args) => infer _Return ? T :
  T extends ReadonlyMap<infer K, infer V> ? ReadonlyMap<DeepImmutable<K>, DeepImmutable<V>> :
  T extends ReadonlySet<infer V> ? ReadonlySet<DeepImmutable<V>> :
  T extends object ? { readonly [K in keyof T]: DeepImmutable<T[K]> } : T;

export interface ToolDefinition<TInput = any, TOutput = any> {
  name: string;
  description: string;
  inputSchema: any; // Zod schema
  execute: (input: TInput, context: ToolContext) => Promise<TOutput>;
}

export interface ToolContext {
  /** Host-only @ discovery; model-facing Glob remains bounded. */
  referenceDiscovery?: boolean;
  /** Native interactive Host trust guard, never supplied by model arguments. */
  verifyWorkspaceTrust?: () => void;
  /** Host filesystem evidence for permission path resolution
   * (docs/specs/permissions-and-approval.md); defaults to the real
   * filesystem and is never supplied by model arguments. */
  permissionPathEvidence?: SecurityPathFs;
  /** Canonical additional roots supplied by the trusted Host. */
  additionalWorkingRoots?: readonly string[];
  /** Host-only exact external Read authorization; never a working-root grant. */
  authorizeExternalRead?: (lexical: string, resolved: string) => boolean;
  /** Exact external mutation target, supplied only by the Host for this call. */
  authorizeExternalEdit?: (lexical: string, resolved: string) => boolean;
  commandAdditionalDirectories?: readonly string[];
  getAdditionalWorkingRoots?: () => readonly string[];
  verifyCheckpointPolicy?: () => void;
  /** Host-certified checkpoint-exempt target (session scratchpad):
   * writes execute without a snapshot (docs/specs/permissions-and-approval.md). */
  isCheckpointExemptPath?: (resolvedPath: string) => boolean;
  getSandboxPolicy?: (cwd: string) => import('./utils/sandbox/sandboxConfig.js').SandboxPolicy;
  evaluateCheckpointPath?: (tool: 'file_read' | 'file_write', target: string) => import('@ocean/core/permission-policy').PermissionAction;
  permissionMode?: import('@ocean/core/permission-policy').PermissionMode;
  getPermissionMode?: () => import('@ocean/core/permission-policy').PermissionMode | undefined;
  autoPolicies?: import('@ocean/core/permission-policy').AutoPolicies;
  getAutoPolicies?: () => import('@ocean/core/permission-policy').AutoPolicies | undefined;
  /** Host-read sensitive-topic memory switch (default off), same form
   * as the cloud memory setting; never a model argument. */
  getMemorySensitiveTopicsEnabled?: () => boolean;
  commandPermissionSettings?: { value: import('@ocean/core/permission-policy').PermissionSettings; root: string };
  permissionSources?: ReadonlySet<'user' | 'project' | 'local'>;
  cwd: string;
  userId: string;
  sessionId: string;
  /** Resolves the active id after /new or /resume changes the conversation. */
  getSessionId?: () => string;
  runId?: string;
  toolCallId?: string;
  /** Transient Host-only progress, not a tool argument or durable receipt. */
  onShellProgress?: (id: string, name: 'bash' | 'powershell', progress: import('./tools/shellProgress.js').ShellProgress) => void;
  /** Host-only invocation channel, never part of a tool input schema. */
  skillInvocation?: 'user';
  /** Host-only child execution channel; never a model input. */
  skillFork?: (skill: LoadedSkill, instructions: string, args?: string, body?: string) => Promise<{ taskId: string; agent: string; result: string }>;
  signal?: AbortSignal;
}

export interface ToolResult<T = any> {
  data: T;
  audit?: SecurityAuditResult;
  // Generative UI protocol v2 payload; producers build it via
  // createUIKit (@ocean/contracts) so it is validated at the source.
  ui?: {
    version: 2;
    uiType: string;
    props: Record<string, any>;
  };
  error?: string;
}

export interface SkillManifest {
  name: string;
  description: string;
  'allowed-tools'?: string[];
  'requires-approval'?: string[];
  'disable-model-invocation'?: boolean;
  'user-invocable'?: boolean;
  'argument-hint'?: string;
  arguments?: string[];
  paths?: string[];
  compatibility?: string;
  context?: 'inline' | 'fork';
  agent?: string;
  /** Plugin command author selects a supported shell; host policy still applies. */
  shell?: 'bash'|'powershell';
  locales?: Record<string, {
    displayName: string;
    description: string;
  }>;
}

export interface LoadedSkill {
  /** Provenance determined by discovery; never trusted from SKILL.md frontmatter. */
  source?: 'plugin' | 'user' | 'project';
  manifest: SkillManifest;
  content: string;
  sourcePath: string;
  /** Host-derived metadata for installed plugin commands, not frontmatter. */
  pluginCommand?: { dataDirectory?: string };
}

/**
 * Diagnostics sink injected by the host. The CLI registers its debug-log
 * implementation; a host that registers nothing gets no-op diagnostics and
 * tool behavior is otherwise unchanged.
 */
export interface LocalToolDiagnostics {
  debugCaptureToken(): object | undefined;
  recordShellSettlement(token: object | undefined, shell: 'bash' | 'powershell', id: string | undefined,
    exitCode: unknown, output?: { stdout?: unknown; stderr?: unknown }): void;
  recordGitOperation(token: object | undefined, operation: string, shell: string): void;
  recordDiagnosticEvent(event: string, attributes: Attributes): void;
}

const noopDiagnostics: LocalToolDiagnostics = {
  debugCaptureToken: () => undefined,
  recordShellSettlement: () => {},
  recordGitOperation: () => {},
  recordDiagnosticEvent: () => {},
};

let diagnostics: LocalToolDiagnostics = noopDiagnostics;

export function setLocalToolDiagnostics(next: LocalToolDiagnostics): void {
  diagnostics = next;
}

export function debugCaptureToken(): object | undefined {
  return diagnostics.debugCaptureToken();
}

export function recordShellSettlement(token: object | undefined, shell: 'bash' | 'powershell', id: string | undefined,
  exitCode: unknown, output?: { stdout?: unknown; stderr?: unknown }): void {
  diagnostics.recordShellSettlement(token, shell, id, exitCode, output);
}

export function recordGitOperation(token: object | undefined, operation: string, shell: string): void {
  diagnostics.recordGitOperation(token, operation, shell);
}

export function recordDiagnosticEvent(event: string, attributes: Attributes): void {
  diagnostics.recordDiagnosticEvent(event, attributes);
}
