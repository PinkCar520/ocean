import { debugCaptureToken, recordShellSettlement } from '../host.js';
import { execFile } from 'node:child_process';
import { observeShellProgress } from './shellProgress.js';
import { beginGitObservation } from './gitOperationTracking.js';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { ToolContext, ToolResult } from '../host.js';
import { createUIKit } from '@ocean/contracts';
import { SecurityEngine } from '../utils/security.js';
import { PermissionPolicy } from '../utils/permission-policy.js';
import { shellQuote, wrapWithSandbox } from '../utils/sandbox/sandboxAdapter.js';
import { shouldUseSandbox } from '../utils/sandbox/shouldUseSandbox.js';
import { collectPowerShellGuardDecisions, collectPowerShellFallbackDecisions, collectPowerShellRuleDecisions, referencePowerShellPermissionCandidate, reducePowerShellDecisions, parseNativePowerShell, nativePowerShellReadOnlySegments, isPowerShellCommandGrantEligible, checkPowerShellPathEvidence, type PowerShellReadOnlySegment } from '@ocean/core';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 10 * 60_000;
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;

export function resolvePowerShellExecutable(platform = process.platform): string {
  if (platform === 'win32') return process.env.OCEAN_POWERSHELL_BIN || 'powershell.exe';
  return process.env.OCEAN_POWERSHELL_BIN || 'pwsh';
}

/** Only the trusted Host may turn native parser/path evidence into a grant.
 * Preserve the previous no-path literal subset if PowerShell is unavailable;
 * failure or ambiguity never authorizes a new form. */
export async function resolvePowerShellCommandSegments(input: { command?: unknown; cwd?: string }, workspace: string, signal?: AbortSignal, additionalRoots: readonly string[] = []): Promise<readonly PowerShellReadOnlySegment[] | undefined> {
  if (typeof input?.command !== 'string' || signal?.aborted) return undefined;
  const security = new SecurityEngine(workspace, additionalRoots);
  if (!security.auditPowerShellCommand(input.command).allowed) return undefined;
  try {
    const cwd = await security.resolveReadablePath(input.cwd || '.');
    if (isPowerShellCommandGrantEligible(input.command)) return [{
      text: input.command.trim(), name: input.command.trim().split(/\s+/)[0].toLowerCase(), paths: [], outputOnly: false,
    }];
    const evidence = await parseNativePowerShell(input.command, resolvePowerShellExecutable(), cwd, signal);
    if (!evidence || reducePowerShellDecisions(await collectPowerShellGuardDecisions(evidence, cwd))) return undefined;
    const segments = nativePowerShellReadOnlySegments(evidence);
    if (!segments) return undefined;
    for (const segment of segments) for (const target of segment.paths) {
      const lexical = path.resolve(cwd, target.replace(/[\\/]/g, path.sep));
      const resolved = await security.resolveReadablePath(lexical);
      const root = await security.resolveWorkspacePath('.');
      for (const candidate of [lexical, resolved]) {
        const relative = path.relative(root, candidate);
        if (relative.split(path.sep).some(part => ['.git', '.ocean', '.claude', '.agents', '.vscode', '.ssh', '.aws', '.azure', '.gnupg'].includes(part.toLowerCase()))) return undefined;
      }
      const stat = await fs.stat(resolved);
      if (!stat.isFile() && !stat.isDirectory()) return undefined;
      if (segment.name === 'get-content' && !stat.isFile()) return undefined;
    }
    return signal?.aborted ? undefined : segments;
  } catch { return undefined; }
}

export async function checkPowerShellCommandGrant(input: { command?: unknown; cwd?: string }, workspace: string, signal?: AbortSignal): Promise<boolean> {
  return !!await resolvePowerShellCommandSegments(input, workspace, signal);
}

/** Inspect all native AST commands, including nested commands, before
 * applying any whole-script allow. An unparseable input requires approval. */
export async function checkPowerShellSubcommandPolicy(
  input: { command?: unknown; cwd?: string }, workspace: string,
  evaluate: (input: Record<string, unknown>) => { action: 'allow' | 'deny' | 'ask'; source: string },
  signal?: AbortSignal,
  evaluatePath?: (operation: 'read' | 'write', path: string) => { action: 'allow' | 'deny' | 'ask'; source: string },
  additionalRoots: readonly string[] = [],
): Promise<'deny' | 'ask' | undefined> {
  if (typeof input?.command !== 'string' || signal?.aborted) return 'deny';
  const security = new SecurityEngine(workspace, additionalRoots);
  if (!security.auditPowerShellCommand(input.command).allowed) return 'deny';
  const whole = evaluate(input);
  if (whole.action === 'deny') return 'deny';
  if (isPowerShellCommandGrantEligible(input.command)) return whole.action === 'ask' && whole.source !== 'default' ? 'ask' : undefined;
  try {
    const cwd = await security.resolveWorkspacePath(input.cwd || '.');
    const evidence = await parseNativePowerShell(input.command, resolvePowerShellExecutable(), cwd, signal);
    const commandInput = { ...input, command: input.command };
    if (!evidence?.valid) {
      // Parse failure/timeout must not downgrade an explicit path deny.
      return reducePowerShellDecisions(collectPowerShellFallbackDecisions(commandInput, evaluate, { cwd, evaluatePath }))?.behavior === 'deny' ? 'deny' : 'ask';
    }
    // Native path restrictions must be settled before advisory classifiers.
    // A later parsing/classification failure may ask but cannot downgrade a
    // known explicit deny.
    const pathDecision = await checkPowerShellPathEvidence(evidence, {
      cwd, workspace, evaluatePath, additionalWorkingDirectories: new Map(additionalRoots.map(root => [root, {}])),
      resolvePath: (operation, target) => operation === 'read'
        ? security.resolveReadablePath(target)
        : security.resolveWorkspacePath(target),
    });
    if (pathDecision.behavior === 'deny') return 'deny';
    const segments = nativePowerShellReadOnlySegments(evidence);
    const ruleDecisions = collectPowerShellRuleDecisions(commandInput, evidence, evaluate, segments);
    if (ruleDecisions.some(decision => decision.behavior === 'deny')) return 'deny';
    const decisions = [...ruleDecisions, ...await collectPowerShellGuardDecisions(evidence, cwd)];
    if (pathDecision.behavior !== 'passthrough') decisions.push(pathDecision);
    if (!segments) decisions.push({ behavior: 'ask' });
    // Source positive candidate is an additional guard, not a new grant.
    const candidate = referencePowerShellPermissionCandidate(commandInput, evidence, cwd, evaluate);
    if (candidate.behavior === 'deny') decisions.push(candidate);
    else if (candidate.behavior !== 'allow') decisions.push({ behavior: 'ask' });
    const reduced = reducePowerShellDecisions(decisions);
    if (reduced?.behavior === 'deny') return 'deny';
    if (reduced?.behavior === 'ask') return 'ask';
    // Apply identical path constraints to explicit allow and dynamic allow.
    return await resolvePowerShellCommandSegments(input, workspace, signal, additionalRoots) ? undefined : 'ask';
  } catch {
    // A failure before path evidence settled still cannot downgrade an
    // explicit path/command deny recoverable from the literal command.
    return reducePowerShellDecisions(collectPowerShellFallbackDecisions(
      { command: input.command }, evaluate, { cwd: workspace, evaluatePath },
    ))?.behavior === 'deny' ? 'deny' : 'ask';
  }
}

/** Execute a PowerShell command directly, without a second shell parser. */
export function createPowerShellTool(options: { executable?: string } = {}) {
  return {
    name: 'powershell',
    description: 'Run a PowerShell command in the workspace. Every command requires approval; use Read/Write/Edit/Grep/Glob for direct file operations when exposed.',
    requiresApproval: true,
    inputSchema: z.object({
      command: z.string().min(1).max(100_000),
      description: z.string().max(200).optional().describe('Short human-readable title for what this command does, in the user language. Shown as the activity title; never affects permission.'),
      cwd: z.string().optional(),
      timeout_ms: z.number().int().min(1_000).max(MAX_TIMEOUT_MS).optional(),
    }),
    async execute(input: { command: string; description?: string; cwd?: string; timeout_ms?: number }, context: ToolContext): Promise<ToolResult> {
      const security = new SecurityEngine(context.cwd, context.getAdditionalWorkingRoots?.() ?? context.additionalWorkingRoots);
      const audit = security.auditPowerShellCommand(input.command);
      if (!audit.allowed) return { data: null, error: audit.reason ?? 'PowerShell command blocked by security policy', audit };

      let cwd: string;
      try {
        cwd = await security.resolveWorkspacePath(input.cwd || '.');
      } catch (error) {
        return { data: null, error: (error as Error).message, audit };
      }
      if (context.signal?.aborted) {
        throw context.signal.reason instanceof Error ? context.signal.reason : new Error('Tool execution cancelled.');
      }

      const executable = options.executable ?? resolvePowerShellExecutable();
      const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', input.command];
      const diagnosticToken = debugCaptureToken();
      try {
        context.verifyCheckpointPolicy?.();
        if (await new SecurityEngine(context.cwd, context.getAdditionalWorkingRoots?.() ?? context.additionalWorkingRoots).resolveWorkspacePath(input.cwd || '.') !== cwd) throw new Error('PowerShell working directory changed.');
        const getSandbox = () => context.getSandboxPolicy?.(cwd) ?? new PermissionPolicy(context.cwd, undefined, {
          settings: context.commandPermissionSettings, sources: context.permissionSources, additionalDirectories: context.commandAdditionalDirectories,
          verifyWorkspaceTrust: context.verifyWorkspaceTrust,
          sessionId: context.getSessionId ?? context.sessionId, mode: context.getPermissionMode ?? context.permissionMode, autoPolicies: context.getAutoPolicies ?? context.autoPolicies,
        }).getSandboxPolicy(cwd);
        const sandbox = getSandbox();
        const verifySandbox = () => {
          context.verifyCheckpointPolicy?.();
          if (JSON.stringify(getSandbox()) !== JSON.stringify(sandbox)) throw new Error('Sandbox policy changed before dispatch');
        };
        const executionOptions = { cwd, timeout: input.timeout_ms ?? DEFAULT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, signal: context.signal };
        const observeGit = beginGitObservation(input.command, 'powershell');
        const progress = context.onShellProgress && context.toolCallId ? (value: import('./shellProgress.js').ShellProgress) => context.onShellProgress!(context.toolCallId!, 'powershell', value) : undefined;
        const result = shouldUseSandbox(input, sandbox)
          ? await wrapWithSandbox([executable, ...args].map(shellQuote).join(' '), sandbox, executionOptions, verifySandbox, progress)
          : (verifySandbox(), await observeShellProgress(execFileAsync(executable, args, { ...executionOptions, windowsHide: true }), progress));
        recordShellSettlement(diagnosticToken, 'powershell', context.toolCallId, 0, result);
        const gitOperation = observeGit(result.stdout, result.stderr);
        return {
          data: { stdout: result.stdout, stderr: result.stderr, exitCode: 0, ...(gitOperation ? { gitOperation } : {}) },
          audit,
          ui: createUIKit({
            version: 2,
            uiType: 'code_block',
            props: {
              command: input.command,
              output: [result.stdout, result.stderr && `[stderr]\n${result.stderr}`].filter(Boolean).join('\n').trim(),
              status: result.stderr ? 'warning' : 'success',
              language: 'powershell',
            },
          }),
        };
      } catch (error) {
        const failure = error as Error & { stdout?: string; stderr?: string; code?: number | string };
        recordShellSettlement(diagnosticToken, 'powershell', context.toolCallId, failure?.code, { stdout: failure?.stdout, stderr: failure?.stderr });
        const stdout = failure.stdout ?? '';
        const stderr = failure.stderr ?? failure.message;
        return {
          data: { stdout, stderr, exitCode: typeof failure.code === 'number' ? failure.code : null },
          error: failure.message,
          audit,
          ui: createUIKit({
            version: 2,
            uiType: 'code_block',
            props: {
              command: input.command,
              output: [stdout, stderr].filter(Boolean).join('\n').trim(),
              status: 'error',
              language: 'powershell',
            },
          }),
        };
      }
    },
  };
}
