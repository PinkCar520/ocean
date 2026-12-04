import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { ToolContext, ToolResult } from '../types.js';
import { SecurityEngine } from '../utils/security.js';
import { collectPowerShellGuardDecisions, reducePowerShellDecisions, parseNativePowerShell, nativePowerShellReadOnlySegments, isPowerShellCommandGrantEligible, powerShellDenyFragments, analyzePowerShellPaths, classifyPowerShellPath, isDangerousPowerShellRemovalPath, isDangerousPowerShellRemovalRawPath, type PowerShellReadOnlySegment } from '@ocean/core';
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
export async function resolvePowerShellCommandSegments(input: { command?: unknown; cwd?: string }, workspace: string, signal?: AbortSignal): Promise<readonly PowerShellReadOnlySegment[] | undefined> {
  if (typeof input?.command !== 'string' || signal?.aborted) return undefined;
  const security = new SecurityEngine(workspace);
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
): Promise<'deny' | 'ask' | undefined> {
  if (typeof input?.command !== 'string' || signal?.aborted) return 'deny';
  const security = new SecurityEngine(workspace);
  if (!security.auditPowerShellCommand(input.command).allowed) return 'deny';
  if (isPowerShellCommandGrantEligible(input.command)) return undefined;
  try {
    const cwd = await security.resolveWorkspacePath(input.cwd || '.');
    const evidence = await parseNativePowerShell(input.command, resolvePowerShellExecutable(), cwd, signal);
    if (!evidence?.valid) {
      for (const command of powerShellDenyFragments(input.command)) {
        if (evaluate({ ...input, command }).action === 'deny') return 'deny';
      }
      return 'ask';
    }
    const full = evaluate(input);
    const segments = nativePowerShellReadOnlySegments(evidence);
    // Preserve reference Ask while continuing the deny scan: deny wins.
    const decisions = await collectPowerShellGuardDecisions(evidence, cwd);
    let ask = false;
    for (const command of evidence.commands) {
      if (!command.text || !command.name) { ask = true; continue; }
      const decision = evaluate({ ...input, command: command.text });
      if (decision.action === 'deny') return 'deny';
      // Match resolved AST command names for restrictions only, including
      // quoted invocation names and backtick escapes.
      const tail = command.elements.slice(1).map(element => element.text).join(' ');
      const canonical = evaluate({ ...input, command: [command.name, tail].filter(Boolean).join(' ') });
      if (canonical.action === 'deny') return 'deny';
      if (canonical.action === 'ask' && canonical.source !== 'default') ask = true;
      if (decision.action === 'ask' && (decision.source !== 'default' ||
        (full.action === 'allow' && !segments?.some(segment => segment.text === command.text && segment.outputOnly)))) ask = true;
    }
    const pathAnalysis = analyzePowerShellPaths(evidence);
    if (pathAnalysis.ambiguous) ask = true;
    for (const { operation, target, removal, denyOnly } of pathAnalysis.accesses) {
      if (removal && isDangerousPowerShellRemovalRawPath(target)) return 'deny';
      // Non-filesystem providers, wildcards and expansions require review.
      // Preserve explicit lexical deny matches before attempting resolution.
      const classification = classifyPowerShellPath(target, process.platform, operation);
      if (classification.kind !== 'filesystem' || denyOnly) ask = true;
      if (!classification.candidate) continue;
      const lexical = path.resolve(cwd, classification.candidate);
      if (removal && isDangerousPowerShellRemovalPath(lexical)) return 'deny';
      // Never touch a provider-qualified path. The guessed filesystem path
      // exists only to preserve explicitly configured deny rules.
      const raw = evaluatePath?.(operation, lexical);
      if (raw?.action === 'deny') return 'deny';
      if (raw?.action === 'ask' && raw.source !== 'default') ask = true;
      if (classification.kind !== 'filesystem' || denyOnly) continue;
      try {
        const resolved = operation === 'read'
          ? await security.resolveReadablePath(lexical)
          : await security.resolveWorkspacePath(lexical);
        if (removal && isDangerousPowerShellRemovalPath(resolved)) return 'deny';
        const live = evaluatePath?.(operation, resolved);
        if (live?.action === 'deny') return 'deny';
        if (live?.action === 'ask' && live.source !== 'default') ask = true;
      } catch { ask = true; }
    }
    if (ask || !segments) decisions.push({ behavior: 'ask' });
    const reduced = reducePowerShellDecisions(decisions);
    if (reduced?.behavior === 'deny') return 'deny';
    if (reduced?.behavior === 'ask') return 'ask';
    // Apply identical path constraints to explicit allow and dynamic allow.
    return await resolvePowerShellCommandSegments(input, workspace, signal) ? undefined : 'ask';
  } catch { return 'ask'; }
}

/** Execute a PowerShell command directly, without a second shell parser. */
export function createPowerShellTool(options: { executable?: string } = {}) {
  return {
    name: 'powershell',
    description: 'Run a PowerShell command in the workspace. Every command requires approval; use file_read/file_write/file_edit/grep/glob for direct file operations.',
    requiresApproval: true,
    inputSchema: z.object({
      command: z.string().min(1).max(100_000),
      cwd: z.string().optional(),
      timeout_ms: z.number().int().min(1_000).max(MAX_TIMEOUT_MS).optional(),
    }),
    async execute(input: { command: string; cwd?: string; timeout_ms?: number }, context: ToolContext): Promise<ToolResult> {
      const security = new SecurityEngine(context.cwd);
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
      try {
        const result = await execFileAsync(executable, args, {
          cwd,
          timeout: input.timeout_ms ?? DEFAULT_TIMEOUT_MS,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
          signal: context.signal,
        });
        return {
          data: { stdout: result.stdout, stderr: result.stderr, exitCode: 0 },
          audit,
          ui: {
            uiType: 'code_block',
            props: {
              command: input.command,
              output: [result.stdout, result.stderr && `[stderr]\n${result.stderr}`].filter(Boolean).join('\n').trim(),
              status: result.stderr ? 'warning' : 'success',
              language: 'powershell',
            },
          },
        };
      } catch (error) {
        const failure = error as Error & { stdout?: string; stderr?: string; code?: number | string };
        const stdout = failure.stdout ?? '';
        const stderr = failure.stderr ?? failure.message;
        return {
          data: { stdout, stderr, exitCode: typeof failure.code === 'number' ? failure.code : null },
          error: failure.message,
          audit,
          ui: {
            uiType: 'code_block',
            props: {
              command: input.command,
              output: [stdout, stderr].filter(Boolean).join('\n').trim(),
              status: 'error',
              language: 'powershell',
            },
          },
        };
      }
    },
  };
}
