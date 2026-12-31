import { debugCaptureToken, recordShellSettlement } from '../host.js';
import { hardenedBashCommand } from './bash-approval.js';
import { beginGitObservation } from './gitOperationTracking.js';
import { getBashTimeouts } from '../utils/timeouts.js';
import { changeWithCheckpoint } from '../utils/checkpoints.js';
// Core tool implementations

import { z } from 'zod';
import type { ToolContext, ToolResult } from '../host.js';
import { createUIKit } from '@ocean/contracts';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { exec } from 'node:child_process';
import { observeShellProgress } from './shellProgress.js';
import { buildStructuredToolDiff } from './structuredToolDiff.js';
import { promisify } from 'node:util';
import { SecurityEngine } from '../utils/security.js';
import { PermissionPolicy } from '../utils/permission-policy.js';
import { wrapWithSandbox } from '../utils/sandbox/sandboxAdapter.js';
import { shouldUseSandbox } from '../utils/sandbox/shouldUseSandbox.js';
import { createReadFileStateScope, assertObservedFileUnchanged, observedWriteBaseline, refreshWrittenFileState, type ReadFileStateFor } from '../utils/fileStateScope.js';

const execAsync = promisify(exec);

function throwIfAborted(context: ToolContext): void {
  if (context.signal?.aborted) {
    throw context.signal.reason instanceof Error
      ? context.signal.reason
      : new Error('Tool execution cancelled.');
  }
}

/** Keep the actual exit status and bounded diagnostics rather than repeating
 * Node's entire command string. A signal alone is not proof of a timeout. */
export function describeShellFailure(error: unknown, cancelled: boolean, timeoutMs: number, elapsedMs: number): string {
  const failure = error as { message?: string; code?: string | number; signal?: string; killed?: boolean; stdout?: string; stderr?: string };
  const code = failure?.code;
  let reason: string;
  if (cancelled || code === 'ABORT_ERR') reason = 'Command cancelled';
  else if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reason = 'Command output exceeded the 5 MiB buffer limit';
  else if (typeof code === 'number') reason = 'Command exited with code ' + code;
  else if (failure?.signal) reason = failure.killed && elapsedMs >= timeoutMs
    ? 'Command terminated after reaching the ' + timeoutMs + ' ms deadline (' + failure.signal + ')'
    : 'Command terminated by ' + failure.signal;
  else reason = failure?.message || 'Command failed';
  const preview = (value: unknown) => typeof value === 'string' ? value.slice(0, 2000) + (value.length > 2000 ? '…' : '') : '';
  return [preview(reason), failure?.stderr ? 'stderr: ' + preview(failure.stderr) : '',
    failure?.stdout ? 'stdout: ' + preview(failure.stdout) : ''].filter(Boolean).join('\n');
}

// ─── Bash Tool ────────────────────────────────────────────────

export function createBashTool() {
  const { defaultMs, maxMs } = getBashTimeouts();
  return {
    name: 'bash',
    description: 'Execute shell commands. For recursive file discovery or content search, prefer native glob/grep tools with per-candidate Read policy. Raw recursive shell traversal may require approval. For Git: 1. NEVER update git config. 2. NEVER skip hooks (--no-verify) unless requested. 3. ALWAYS create NEW commits, NEVER --amend. 4. DO NOT commit secrets (.env). 5. Avoid interactive commands.',
    requiresApproval: true, // 本地执行 shell 前需用户在对话窗口批准（对齐 Codex trust 模型）
    inputSchema: z.object({
      command: z.string().describe('The shell command to execute'),
      description: z.string().max(200).optional().describe('Short human-readable title for what this command does, in the user language (e.g. "Run the unit tests"). Shown as the activity title; never affects permission.'),
      timeout_ms: z.number().int().min(1).max(maxMs).optional().describe(`Command timeout in milliseconds (default ${defaultMs}, maximum ${maxMs})`),
      cwd: z.string().optional().describe('Working directory (defaults to context cwd)'),
    }),
    async execute(input: { command: string; description?: string; cwd?: string; timeout_ms?: number }, ctx: ToolContext): Promise<ToolResult> {
      const timeoutMs = input.timeout_ms ?? defaultMs;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxMs) {
        return { data: null, error: `Invalid timeout_ms: use an integer between 1 and ${maxMs} milliseconds.` };
      }
      const security = new SecurityEngine(ctx.cwd, ctx.getAdditionalWorkingRoots?.() ?? ctx.additionalWorkingRoots);
      let workDir: string;
      try {
        workDir = await security.resolveWorkspacePath(input.cwd || '.');
      } catch (error) {
        return { data: null, error: (error as Error).message };
      }
      const verdict = security.auditCommand(input.command);
      if (!verdict.allowed) return { data: null, error: verdict.reason ?? 'Command blocked by security policy' };
      const verifyTemplatePaths = async () => {
        const local = new SecurityEngine(workDir);
        for (const file of security.environmentTemplateDiffPaths(input.command)) await local.resolveReadablePath(file);
      };
      try { await verifyTemplatePaths(); }
      catch (error) { return { data: null, error: (error as Error).message }; }

      const started = Date.now();
      const diagnosticToken = debugCaptureToken();
      try {
        ctx.verifyCheckpointPolicy?.();
        if (await new SecurityEngine(ctx.cwd, ctx.getAdditionalWorkingRoots?.() ?? ctx.additionalWorkingRoots).resolveWorkspacePath(input.cwd || '.') !== workDir) throw new Error('Shell working directory changed.');
        const getSandbox = () => ctx.getSandboxPolicy?.(workDir) ?? new PermissionPolicy(ctx.cwd, undefined, {
          settings: ctx.commandPermissionSettings, sources: ctx.permissionSources, additionalDirectories: ctx.commandAdditionalDirectories,
          verifyWorkspaceTrust: ctx.verifyWorkspaceTrust,
          sessionId: ctx.getSessionId ?? ctx.sessionId, mode: ctx.getPermissionMode ?? ctx.permissionMode, autoPolicies: ctx.getAutoPolicies ?? ctx.autoPolicies,
        }).getSandboxPolicy(workDir);
        const sandbox = getSandbox();
        await verifyTemplatePaths();
        const verifySandbox = () => {
          ctx.verifyCheckpointPolicy?.();
          if (JSON.stringify(getSandbox()) !== JSON.stringify(sandbox)) throw new Error('Sandbox policy changed before dispatch');
        };
        const options = { cwd: workDir, timeout: timeoutMs, maxBuffer: 1024 * 1024 * 5, signal: ctx.signal };
        // The literal read-only subset never needs repository-configured Git
        // helpers. Keep those helpers disabled even in trusted workspaces.
        const command = hardenedBashCommand(input);
        const observeGit = beginGitObservation(input.command, 'bash');
        const progress = ctx.onShellProgress && ctx.toolCallId ? (value: import('./shellProgress.js').ShellProgress) => ctx.onShellProgress!(ctx.toolCallId!, 'bash', value) : undefined;
        const { stdout, stderr } = shouldUseSandbox(input, sandbox)
          ? await wrapWithSandbox(command, sandbox, options, verifySandbox, progress)
          : (verifySandbox(), await observeShellProgress(execAsync(command, options), progress));
        
        recordShellSettlement(diagnosticToken, 'bash', ctx.toolCallId, 0, { stdout, stderr });
        const gitOperation = observeGit(stdout, stderr);
        const output = stderr ? `${stdout}\n[stderr]\n${stderr}` : stdout;
        
        return {
          data: { stdout, stderr, exitCode: 0, ...(gitOperation ? { gitOperation } : {}) },
          ui: createUIKit({
            version: 2,
            uiType: 'code_block',
            props: {
              command: input.command,
              output: output.trim(),
              status: stderr ? 'warning' as const : 'success' as const,
              language: 'bash',
            },
          }),
        };
      } catch (err: any) {
        recordShellSettlement(diagnosticToken, 'bash', ctx.toolCallId, err?.code, { stdout: err?.stdout, stderr: err?.stderr });
        const error = describeShellFailure(err, ctx.signal?.aborted === true, timeoutMs, Date.now() - started);
        return {
          data: null,
          error,
          ui: createUIKit({
            version: 2,
            uiType: 'code_block',
            props: {
              command: input.command,
              output: error,
              status: 'error' as const,
              language: 'bash',
            },
          }),
        };
      }
    },
  };
}

// ─── File Write Tool ──────────────────────────────────────────

export function createFileWriteTool(stateFor: ReadFileStateFor = createReadFileStateScope()) {
  return {
    name: 'file_write',
    description: 'Create a new file or overwrite an existing file. Use with caution as this will overwrite without warning.',
    requiresApproval: true,
    inputSchema: z.object({
      path: z.string().describe('Absolute or relative path to the file'),
      content: z.string().describe('Content to write'),
    }),
    async execute(input: { path: string; content: string }, ctx: ToolContext): Promise<ToolResult> {
      let filePath: string;
      try {
        filePath = await new SecurityEngine(ctx.cwd, ctx.getAdditionalWorkingRoots?.() ?? ctx.additionalWorkingRoots, ctx.authorizeExternalEdit).resolveWorkspacePath(input.path);
      } catch (err) {
        return { data: null, error: (err as Error).message };
      }

      try {
        // The checkpoint writer creates parents after its authorization and journal checks.
        ctx.verifyCheckpointPolicy?.();
        throwIfAborted(ctx);
        const state = stateFor(ctx);
        const expectedBefore = await observedWriteBaseline(state, filePath);
        const checkpointId = await changeWithCheckpoint(ctx, [{ path: filePath, content: input.content, expectedBefore }]);
        await refreshWrittenFileState(state, filePath, input.content);
        
        return {
          data: { checkpointId, path: filePath, bytesWritten: input.content.length },
          ui: createUIKit({
            version: 2,
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: input.content,
              status: 'success' as const,
              action: 'created' as const,
            },
          }),
        };
      } catch (err: any) {
        return {
          data: null,
          error: err.message,
          ui: createUIKit({
            version: 2,
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: '',
              status: 'error' as const,
              error: err.message,
            },
          }),
        };
      }
    },
  };
}

// ─── File Edit Tool ───────────────────────────────────────────

export function createFileEditTool(stateFor: ReadFileStateFor = createReadFileStateScope()) {
  return {
    name: 'file_edit',
    description: 'Edit an existing file by replacing specific text. Requires exact match of the old_string.',
    requiresApproval: true,
    inputSchema: z.object({
      path: z.string().describe('Absolute or relative path to the file'),
      old_string: z.string().min(1).describe('Exact text to find and replace (must match exactly)'),
      new_string: z.string().describe('New text to replace with'),
      replace_all: z.boolean().optional().describe('Replace all occurrences (default: false)'),
    }),
    async execute(input: { path: string; old_string: string; new_string: string; replace_all?: boolean }, ctx: ToolContext): Promise<ToolResult> {
      let filePath: string;
      try {
        throwIfAborted(ctx);
        filePath = await new SecurityEngine(ctx.cwd, ctx.getAdditionalWorkingRoots?.() ?? ctx.additionalWorkingRoots, ctx.authorizeExternalEdit).resolveReadablePath(input.path);
      } catch (err) {
        return { data: null, error: (err as Error).message };
      }

      try {
        const state = stateFor(ctx);
        await assertObservedFileUnchanged(state, filePath);
        const content = await fs.readFile(filePath, 'utf-8');
        
        const occurrences = content.split(input.old_string).length - 1;
        if (occurrences === 0) {
          return {
            data: null,
            error: `String not found in ${filePath}`,
            ui: createUIKit({
              version: 2,
              uiType: 'file_preview',
              props: {
                path: filePath,
                content: '',
                status: 'error' as const,
                error: `The exact string to replace was not found in the file.`,
              },
            }),
          };
        }
        if (!input.replace_all && occurrences > 1) {
          return { data: null, error: `Match is ambiguous (${occurrences} occurrences). Provide a larger unique old_string or set replace_all.` };
        }

        const newContent = input.replace_all
          ? content.split(input.old_string).join(input.new_string)
          : content.replace(input.old_string, () => input.new_string);

        throwIfAborted(ctx);
        await assertObservedFileUnchanged(state, filePath);
        const checkpointId = await changeWithCheckpoint(ctx, [{ path: filePath, content: newContent, expectedBefore: content }]);
        await refreshWrittenFileState(state, filePath, newContent);

        return {
          data: { checkpointId, path: filePath, replaced: true },
          ui: createUIKit({
            version: 2,
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: newContent,
              status: 'success' as const,
              action: 'edited' as const,
              structuredDiff: buildStructuredToolDiff(content, newContent),
            },
          }),
        };
      } catch (err: any) {
        return {
          data: null,
          error: err.message,
          ui: createUIKit({
            version: 2,
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: '',
              status: 'error' as const,
              error: err.message,
            },
          }),
        };
      }
    },
  };
}

// ─── Exact Multi-Edit Tool ────────────────────────────────────

export function createFilePatchTool(stateFor: ReadFileStateFor = createReadFileStateScope()) {
  return {
    name: 'file_patch',
    description: 'Apply multiple exact, non-overlapping edits to one workspace file atomically.',
    requiresApproval: true,
    inputSchema: z.object({
      path: z.string().describe('Workspace-relative file path'),
      edits: z.array(z.object({
        old_string: z.string().min(1),
        new_string: z.string(),
      })).min(1).max(100).describe('Exact replacements; every old_string must occur exactly once'),
    }),
    async execute(input: {
      path: string;
      edits: Array<{ old_string: string; new_string: string }>;
    }, ctx: ToolContext): Promise<ToolResult> {
      let filePath: string;
      try {
        throwIfAborted(ctx);
        filePath = await new SecurityEngine(ctx.cwd, ctx.getAdditionalWorkingRoots?.() ?? ctx.additionalWorkingRoots, ctx.authorizeExternalEdit).resolveReadablePath(input.path);
      } catch (error) {
        return { data: null, error: (error as Error).message };
      }

      try {
        const state = stateFor(ctx);
        await assertObservedFileUnchanged(state, filePath);
        const original = await fs.readFile(filePath, 'utf-8');
        const matches = input.edits.map((edit) => {
          let offset = original.indexOf(edit.old_string);
          if (offset < 0) throw new Error(`Patch anchor not found in ${input.path}`);
          if (original.indexOf(edit.old_string, offset + 1) >= 0) {
            throw new Error(`Patch anchor is ambiguous in ${input.path}`);
          }
          return { start: offset, end: offset + edit.old_string.length, ...edit };
        }).sort((a, b) => a.start - b.start);

        for (let index = 1; index < matches.length; index += 1) {
          if (matches[index].start < matches[index - 1].end) {
            throw new Error('Patch edits overlap; split them into separate calls.');
          }
        }

        let updated = original;
        for (const match of matches.reverse()) {
          updated = updated.slice(0, match.start) + match.new_string + updated.slice(match.end);
        }
        throwIfAborted(ctx);
        await assertObservedFileUnchanged(state, filePath);
        const checkpointId = await changeWithCheckpoint(ctx, [{ path: filePath, content: updated, expectedBefore: original }]);
        await refreshWrittenFileState(state, filePath, updated);
        return {
          data: { checkpointId, path: filePath, appliedEdits: matches.length },
          ui: createUIKit({
            version: 2,
            uiType: 'diff_viewer',
            props: {
              fileName: filePath,
              structuredDiff: buildStructuredToolDiff(original, updated),
              diff: input.edits.flatMap(({ old_string, new_string }, index) => [
                { lineNumber: index + 1, type: 'deletion' as const, content: old_string },
                { lineNumber: index + 1, type: 'addition' as const, content: new_string },
              ]),
            },
          }),
        };
      } catch (error) {
        return { data: null, error: (error as Error).message };
      }
    },
  };
}


// Stable Host module entry; the Read implementation lives only in FileReadTool.
export { createFileReadTool, createNotebookReadTool } from './FileReadTool/FileReadTool.js';
