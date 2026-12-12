import { debugCaptureToken, recordShellSettlement } from '../observability/debugLog.js';
import { hardenedBashCommand } from './bash-approval.js';
import { beginGitObservation } from './gitOperationTracking.js';
import { getBashTimeouts } from '../utils/timeouts.js';
import { Checkpoints } from '../utils/checkpoints.js';
// Core tool implementations

import { z } from 'zod';
import type { ToolContext, ToolResult } from '../types.js';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { exec } from 'node:child_process';
import { observeShellProgress } from './shellProgress.js';
import { buildStructuredToolDiff } from './structuredToolDiff.js';
import { promisify } from 'node:util';
import { glob as globFn } from 'glob';
import ignore from 'ignore';
import { SecurityEngine } from '../utils/security.js';
import { PermissionPolicy } from '../utils/permission-policy.js';
import { wrapWithSandbox } from '../utils/sandbox/sandboxAdapter.js';
import { shouldUseSandbox } from '../utils/sandbox/shouldUseSandbox.js';
import { readLargeTextRange } from '../utils/read-large-text.js';
import { imageMediaType } from '../utils/image-formats.js';
import { readNotebook } from '../utils/read-notebook.js';
import { notebookDigest, type NotebookSnapshots } from '../utils/notebook-snapshots.js';

const execAsync = promisify(exec);
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_READ_LINES = 1_000;
const MAX_READ_CHARS = 100_000;
const MAX_GREP_LINE_CHARS = 500;
const MAX_GLOB_RESULTS = 100;
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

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
      timeout_ms: z.number().int().min(1).max(maxMs).optional().describe(`Command timeout in milliseconds (default ${defaultMs}, maximum ${maxMs})`),
      cwd: z.string().optional().describe('Working directory (defaults to context cwd)'),
    }),
    async execute(input: { command: string; cwd?: string; timeout_ms?: number }, ctx: ToolContext): Promise<ToolResult> {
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
          sessionId: ctx.getSessionId ?? ctx.sessionId, mode: ctx.getPermissionMode ?? ctx.permissionMode,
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
          ui: {
            uiType: 'code_block',
            props: {
              command: input.command,
              output: output.trim(),
              status: stderr ? 'warning' as const : 'success' as const,
              language: 'bash',
            },
          },
        };
      } catch (err: any) {
        recordShellSettlement(diagnosticToken, 'bash', ctx.toolCallId, err?.code, { stdout: err?.stdout, stderr: err?.stderr });
        const error = describeShellFailure(err, ctx.signal?.aborted === true, timeoutMs, Date.now() - started);
        return {
          data: null,
          error,
          ui: {
            uiType: 'code_block',
            props: {
              command: input.command,
              output: error,
              status: 'error' as const,
              language: 'bash',
            },
          },
        };
      }
    },
  };
}

// ─── File Read Tool ───────────────────────────────────────────

export function createFileReadTool(notebookSnapshots?: NotebookSnapshots, notebookOnly = false) {
  return {
    name: 'file_read',
    description: `Read a workspace UTF-8 text file, Jupyter notebook, or PNG, JPEG, GIF, or WebP image. offset is a 0-based text line number; limit is at most ${MAX_READ_LINES} lines. For text files over ${MAX_READ_BYTES / 1024 / 1024} MB, supply an explicit limit. Images and notebooks have a ${MAX_READ_BYTES / 1024 / 1024} MB limit. Text output is capped at ${MAX_READ_CHARS} characters.`,
    inputSchema: z.object({
      path: z.string().describe('Absolute or relative path to the file'),
      offset: z.number().int().min(0).max(1_000_000).optional().describe('Starting line number (0-based)'),
      limit: z.number().int().min(1).max(MAX_READ_LINES).optional().describe(`Maximum number of lines to read (up to ${MAX_READ_LINES})`),
    }),
    toModelOutput({ output }: { output: ToolResult }) {
      if (output?.data?.kind === 'notebook') {
        if (output.data.parts.length === 0) return { type: 'text' as const, value: 'Notebook contains no cells.' };
        return { type: 'content' as const, value: output.data.parts.map((part: any) => part.type === 'text'
          ? { type: 'text' as const, text: part.text }
          : { type: 'file' as const, mediaType: part.mediaType, data: { type: 'data' as const, data: part.base64 } }) };
      }
      if (output?.data?.kind === 'image') {
        return {
          type: 'content' as const,
          value: [
            { type: 'text' as const, text: `Image: ${output.data.path}` },
            { type: 'file' as const, mediaType: output.data.mediaType, data: { type: 'data' as const, data: output.data.base64 } },
          ],
        };
      }
      return { type: 'json' as const, value: output as any };
    },
    async execute(input: { path: string; offset?: number; limit?: number }, ctx: ToolContext): Promise<ToolResult> {
      let filePath = input.path;
      try {
        throwIfAborted(ctx);
        const security = new SecurityEngine(ctx.cwd, ctx.getAdditionalWorkingRoots?.() ?? ctx.additionalWorkingRoots);
        try { filePath = await security.resolveReadablePath(input.path); }
        catch (error) {
          const lexical = path.resolve(await fs.realpath(ctx.cwd), input.path);
          const resolved = await security.resolvePathForPermissionCheck(input.path);
          if (!ctx.authorizeExternalRead?.(lexical, resolved)) throw error;
          security.assertReadablePath(lexical);
          security.assertReadablePath(resolved);
          filePath = resolved;
        }
        if (notebookOnly && (path.extname(input.path).toLowerCase() !== '.ipynb' || path.extname(filePath).toLowerCase() !== '.ipynb')) {
          throw new Error('Notebook path must end in .ipynb.');
        }
        ctx.verifyCheckpointPolicy?.();
        const handle = await fs.open(filePath, 'r');
        let bytes: Buffer;
        try {
          const info = await handle.stat();
          if (!info.isFile()) throw new Error('Path is not a regular file.');
          if (info.size > MAX_READ_BYTES) {
            if (!IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase()) && path.extname(filePath).toLowerCase() !== '.ipynb' && input.limit !== undefined) {
              const data = await readLargeTextRange(handle, input.offset ?? 0, input.limit, MAX_READ_CHARS, ctx.signal);
              return {
                data: { ...data, path: filePath },
                ui: { uiType: 'file_preview', props: { path: filePath, content: data.content, status: 'success' } },
              };
            }
            throw new Error(`File exceeds the ${MAX_READ_BYTES / 1024 / 1024} MB text read limit; split or narrow the file before reading.`);
          }

          // Bound the actual read as well as the initial stat, in case a file grows while being read.
          const boundedBytes = Buffer.alloc(MAX_READ_BYTES + 1);
          let bytesRead = 0;
          while (bytesRead < boundedBytes.length) {
            throwIfAborted(ctx);
            const result = await handle.read(boundedBytes, bytesRead, boundedBytes.length - bytesRead, bytesRead);
            if (result.bytesRead === 0) break;
            bytesRead += result.bytesRead;
          }
          if (bytesRead > MAX_READ_BYTES) {
            throw new Error(`File exceeds the ${MAX_READ_BYTES / 1024 / 1024} MB text read limit; split or narrow the file before reading.`);
          }
          bytes = boundedBytes.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
        throwIfAborted(ctx);
        if (IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
          if (input.offset !== undefined || input.limit !== undefined) throw new Error('Line ranges cannot be used with images.');
          const mediaType = imageMediaType(bytes);
          if (!mediaType) throw new Error('Unsupported or invalid image format.');
          return {
            data: { kind: 'image', path: filePath, mediaType, size: bytes.length, base64: bytes.toString('base64') },
            ui: { uiType: 'file_preview', props: { path: filePath, content: `[${mediaType} image, ${bytes.length} bytes]`, status: 'success' } },
          };
        }
        if (bytes.includes(0)) throw new Error('Binary files cannot be read as text.');

        let decoded: string;
        try {
          decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          throw new Error('File is not valid UTF-8 text.');
        }
        if (path.extname(filePath).toLowerCase() === '.ipynb') {
          if (input.offset !== undefined || input.limit !== undefined) throw new Error('Line ranges cannot be used with notebooks.');
          const data = { ...readNotebook(decoded, MAX_READ_CHARS), path: filePath };
          notebookSnapshots?.set(ctx.sessionId, filePath, notebookDigest(bytes));
          return { data, ui: { uiType: 'file_preview', props: { path: filePath, content: `[Notebook: ${data.cellCount} cells]`, status: 'success' } } };
        }
        const allLines = decoded.split(/\r?\n/);
        const start = input.offset ?? 0;
        const requestedCount = input.limit ?? MAX_READ_LINES;
        const end = Math.min(start + requestedCount, allLines.length);
        let content = allLines.slice(start, end).join('\n');
        const characterTruncated = content.length > MAX_READ_CHARS;
        if (characterTruncated) content = content.slice(0, MAX_READ_CHARS);
        const truncated = end < allLines.length || characterTruncated;

        return {
          data: { content, path: filePath, offset: start, linesRead: Math.max(0, Math.min(end - start, requestedCount)), totalLines: allLines.length, truncated: start > 0 || truncated },
          ui: {
            uiType: 'file_preview',
            props: {
              path: filePath,
              content,
              status: 'success' as const,
            },
          },
        };
      } catch (err: any) {
        return {
          data: null,
          error: err.message,
          ui: {
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: '',
              status: 'error' as const,
              error: err.message,
            },
          },
        };
      }
    },
  };
}

// ─── File Write Tool ──────────────────────────────────────────

export function createFileWriteTool() {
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
        const checkpointId = await new Checkpoints(ctx).change([{ path: filePath, content: input.content }]);
        
        return {
          data: { checkpointId, path: filePath, bytesWritten: input.content.length },
          ui: {
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: input.content,
              status: 'success' as const,
              action: 'created' as const,
            },
          },
        };
      } catch (err: any) {
        return {
          data: null,
          error: err.message,
          ui: {
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: '',
              status: 'error' as const,
              error: err.message,
            },
          },
        };
      }
    },
  };
}

// ─── File Edit Tool ───────────────────────────────────────────

export function createFileEditTool() {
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
        const content = await fs.readFile(filePath, 'utf-8');
        
        const occurrences = content.split(input.old_string).length - 1;
        if (occurrences === 0) {
          return {
            data: null,
            error: `String not found in ${filePath}`,
            ui: {
              uiType: 'file_preview',
              props: {
                path: filePath,
                content: '',
                status: 'error' as const,
                error: `The exact string to replace was not found in the file.`,
              },
            },
          };
        }
        if (!input.replace_all && occurrences > 1) {
          return { data: null, error: `Match is ambiguous (${occurrences} occurrences). Provide a larger unique old_string or set replace_all.` };
        }

        const newContent = input.replace_all
          ? content.split(input.old_string).join(input.new_string)
          : content.replace(input.old_string, () => input.new_string);

        throwIfAborted(ctx);
        const checkpointId = await new Checkpoints(ctx).change([{ path: filePath, content: newContent, expectedBefore: content }]);

        return {
          data: { checkpointId, path: filePath, replaced: true },
          ui: {
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: newContent,
              status: 'success' as const,
              action: 'edited' as const,
              structuredDiff: buildStructuredToolDiff(content, newContent),
            },
          },
        };
      } catch (err: any) {
        return {
          data: null,
          error: err.message,
          ui: {
            uiType: 'file_preview',
            props: {
              path: filePath,
              content: '',
              status: 'error' as const,
              error: err.message,
            },
          },
        };
      }
    },
  };
}

// ─── Exact Multi-Edit Tool ────────────────────────────────────

export function createFilePatchTool() {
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
        const checkpointId = await new Checkpoints(ctx).change([{ path: filePath, content: updated, expectedBefore: original }]);
        return {
          data: { checkpointId, path: filePath, appliedEdits: matches.length },
          ui: {
            uiType: 'diff_viewer',
            props: {
              path: filePath,
              structuredDiff: buildStructuredToolDiff(original, updated),
              diff: input.edits.flatMap(({ old_string, new_string }) => [
                { type: 'deletion', content: old_string },
                { type: 'addition', content: new_string },
              ]),
              status: 'success',
            },
          },
        };
      } catch (error) {
        return { data: null, error: (error as Error).message };
      }
    },
  };
}

// External search uses a call-bound Read rule, not a working directory.
// Until the reference glob walker is ported, conservatively limit its
// pattern grammar so a pattern cannot initiate a traversal above the
// approved search root (including through brace expansion).
function assertExternalSearchPattern(pattern: string, context: ToolContext): void {
  if (!context.authorizeExternalRead) return;
  if (path.isAbsolute(pattern) || /^[a-z]:/i.test(pattern) || pattern.includes('..') || /[{}\\\\]/.test(pattern)) {
    throw new Error('External search requires a relative glob without parent traversal, braces or backslashes.');
  }
}

// Read root and nested ignore files only within the authorized search
// scope. For a workspace subdirectory inherit rules from the workspace
// root; an external Read grant never authorizes its ancestors.
function searchIgnore(root: string, workspace: string, security: SecurityEngine, canRead?: (file: string) => boolean, signal?: AbortSignal) {
  const inside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
  };
  const base = inside(workspace, root) ? workspace : root;
  const cache = new Map<string, Promise<ReturnType<typeof ignore>>>();
  const readMatcher = (dir: string) => {
    const existing = cache.get(dir);
    if (existing) return existing;
    const pending = (async () => {
      const matcher = ignore();
      for (const name of ['.gitignore', '.ignore', '.rgignore']) {
        signal?.throwIfAborted();
        const lexical = path.join(dir, name);
        if (canRead && !canRead(lexical)) continue;
        try {
          security.assertReadablePath(lexical);
          const resolved = await security.resolveReadablePath(lexical);
          if (canRead && !canRead(resolved)) continue;
          const info = await fs.stat(resolved);
          if (!info.isFile() || info.size > 128 * 1024) continue;
          matcher.add(await fs.readFile(resolved, 'utf8'));
        } catch { /* absent or unauthorized ignore files are not read */ }
      }
      return matcher;
    })();
    cache.set(dir, pending);
    return pending;
  };
  return async (relative: string): Promise<boolean> => {
    signal?.throwIfAborted();
    if (!relative || path.isAbsolute(relative) || relative.split(path.sep).some(part => part === '..' || part === '.')) return false;
    const file = path.resolve(root, relative);
    if (!inside(root, file)) return false;
    const segments = path.relative(base, file).split(path.sep);
    const active: { dir: string; matcher: ReturnType<typeof ignore> }[] = [];
    const matches = (target: string, directory: boolean) => {
      let ignored = false;
      for (const { dir, matcher } of active) {
        const name = path.relative(dir, target).split(path.sep).join('/');
        if (!name || name.startsWith('../') || name === '..') continue;
        const result = matcher.test(name + (directory ? '/' : ''));
        if (result.ignored) ignored = true;
        else if (result.unignored) ignored = false;
      }
      return ignored;
    };
    let dir = base;
    active.push({ dir, matcher: await readMatcher(dir) });
    for (const segment of segments.slice(0, -1)) {
      signal?.throwIfAborted();
      dir = path.join(dir, segment);
      // A rule excluding a parent directory prevents descendant ignore
      // files from resurrecting it (Git/ripgrep-style pruning).
      if (matches(dir, true)) return true;
      active.push({ dir, matcher: await readMatcher(dir) });
    }
    return matches(file, false);
  };
}

// ─── Grep Tool ────────────────────────────────────────────────

export function createGrepTool(canRead?: (file: string) => boolean) {
  return {
    name: 'grep',
    description: 'Search file contents using regex patterns. Defaults to matching filenames. Use output_mode content for matching lines or count for counts; head_limit/offset page results.',
    inputSchema: z.object({
      pattern: z.string().describe('Regex pattern to search for'),
      path: z.string().optional().describe('Directory or file to search in (defaults to cwd)'),
      glob: z.string().optional().describe('File glob pattern to filter (e.g. "*.ts")'),
      limit: z.number().optional().describe('Legacy result limit'),
      output_mode: z.enum(['content', 'files_with_matches', 'count']).optional(),
      head_limit: z.number().int().min(1).max(500).optional(),
      offset: z.number().int().min(0).optional(),
      '-i': z.boolean().optional(),
      '-n': z.boolean().optional(),
    }),
    async execute(input: { pattern: string; path?: string; glob?: string; limit?: number; output_mode?: 'content' | 'files_with_matches' | 'count'; head_limit?: number; offset?: number; '-i'?: boolean; '-n'?: boolean }, ctx: ToolContext): Promise<ToolResult> {
      const security = new SecurityEngine(ctx.cwd, ctx.additionalWorkingRoots, ctx.authorizeExternalRead);
      const limit = Math.min(Math.max(input.head_limit ?? input.limit ?? 250, 1), 500);
      const offset = input.offset ?? 0;
      // Reference Grep defaults to filenames. The old limit field retains
      // content mode for existing explicitly bounded calls.
      const mode = input.output_mode ?? (input.limit !== undefined ? 'content' : 'files_with_matches');
      try {
        const canonicalWorkspace = await fs.realpath(ctx.cwd);
        const lexicalSearchPath = path.resolve(canonicalWorkspace, input.path ?? '.');
        security.assertReadablePath(lexicalSearchPath);
        const searchPath = await security.resolveReadablePath(input.path ?? '.');
        if (canRead && (!canRead(lexicalSearchPath) || !canRead(searchPath))) throw new Error('Search path denied by active read policy.');
        // Reference Grep accepts multiple space/comma separated patterns;
        // a brace expression is one pattern. Validate each external pattern
        // before giving it to the traversal implementation.
        const patterns = (input.glob ?? '').split(/\s+/).flatMap(raw =>
          raw.includes('{') && raw.includes('}') ? [raw] : raw.split(',')).filter(Boolean);
        const positives: string[] = [];
        const ignore = ['**/.git/**', '**/node_modules/**', '**/.ocean/worktrees/**',
          '**/.svn/**', '**/.hg/**', '**/.bzr/**', '**/.jj/**', '**/.sl/**'];
        for (const raw of patterns) {
          const excluded = raw.startsWith('!');
          const pattern = excluded ? raw.slice(1) : raw;
          if (!pattern) throw new Error('Grep exclusion glob must not be empty.');
          assertExternalSearchPattern(pattern, ctx);
          // Like rg --glob, basename patterns match at every directory depth.
          const scoped = pattern.includes('/') ? pattern : '**/' + pattern;
          (excluded ? ignore : positives).push(scoped);
        }
        const include = positives.length ? positives : ['**/*'];
        const stat = await fs.stat(searchPath);
        const files = stat.isFile()
          ? [searchPath]
          : (await globFn(include, {
              cwd: searchPath,
              nodir: true,
              ignore,
            })).map((file) => path.join(searchPath, file));
        const matcher = new RegExp(input.pattern, input['-i'] ? 'i' : '');
        const ignored = stat.isFile() ? () => false : searchIgnore(lexicalSearchPath, canonicalWorkspace, security, canRead, ctx.signal);
        const matches: string[] = [];
        let seen = 0;
        let truncated = false;
        const push = (value: string) => {
          if (seen++ < offset) return;
          if (matches.length >= limit) { truncated = true; return; }
          matches.push(value);
        };
        for (const file of files.sort()) {
          throwIfAborted(ctx);
          if (truncated) break;
          if (await ignored(path.relative(searchPath, file))) continue;
          const lexicalFile = path.join(lexicalSearchPath, path.relative(searchPath, file));
          if (canRead && (!canRead(lexicalFile) || !canRead(file))) continue;
          try { security.assertReadablePath(lexicalFile); } catch { continue; }
          const safeFile = await security.resolveReadablePath(lexicalFile).catch(() => undefined);
          if (!safeFile) continue;
          if (canRead && !canRead(safeFile)) continue;
          const info = await fs.stat(safeFile);
          if (info.size > 1_000_000) continue;
          const text = await fs.readFile(safeFile, 'utf-8').catch(() => '');
          if (text.includes('\0')) continue;
          const displayPath = path.relative(ctx.cwd, safeFile);
          let matchedLines = 0;
          const lines = text.split(/\r?\n/);
          for (let index = 0; index < lines.length && !truncated; index++) {
            throwIfAborted(ctx);
            const line = lines[index];
            if (!matcher.test(line)) continue;
            matchedLines++;
            if (mode === 'files_with_matches') { push(displayPath); break; }
            if (mode === 'content') push(displayPath + ':' + (input['-n'] === false ? '' : (index + 1) + ':') +
              (line.length > MAX_GREP_LINE_CHARS ? '[Long matching line omitted; use Read for exact content]' : line));
          }
          if (mode === 'count' && matchedLines) push(displayPath + ':' + matchedLines);
        }

        return {
          data: { matches, count: matches.length, mode, ...(truncated ? { truncated: true, nextOffset: offset + matches.length } : {}) },
          ui: {
            uiType: 'code_block',
            props: {
              command: `grep ${JSON.stringify(input.pattern)} ${input.glob || ''}`,
              output: (matches.join('\n') || 'No matches found') + (truncated ? '\n[More results; use offset ' + (offset + matches.length) + ']' : ''),
              status: matches.length > 0 ? 'success' as const : 'warning' as const,
              language: 'text',
            },
          },
        };
      } catch (err: any) {
        return {
          data: null,
          error: err.message,
          ui: {
            uiType: 'code_block',
            props: {
              command: `grep "${input.pattern}"`,
              output: err.message,
              status: 'error' as const,
              language: 'text',
            },
          },
        };
      }
    },
  };
}

// ─── Glob Tool ────────────────────────────────────────────────

export function createGlobTool(canRead?: (file: string) => boolean) {
  return {
    name: 'glob',
    description: 'Fast file pattern matching. Similar to glob "*.ts" or "**/*.tsx".',
    inputSchema: z.object({
      pattern: z.string().describe('Glob pattern (e.g. "**/*.ts")'),
      path: z.string().optional().describe('Directory to search in (defaults to cwd)'),
    }),
    async execute(input: { pattern: string; path?: string }, ctx: ToolContext): Promise<ToolResult> {
      try {
        const security = new SecurityEngine(ctx.cwd, ctx.additionalWorkingRoots, ctx.authorizeExternalRead);
        const lexicalSearchPath = path.resolve(await fs.realpath(ctx.cwd), input.path ?? '.');
        security.assertReadablePath(lexicalSearchPath);
        const searchPath = await security.resolveReadablePath(input.path ?? '.');
        if (canRead && (!canRead(lexicalSearchPath) || !canRead(searchPath))) throw new Error('Search path denied by active read policy.');
        assertExternalSearchPattern(input.pattern, ctx);
        const matches = await globFn(input.pattern, {
          cwd: searchPath,
          nodir: true,
          ignore: ['**/.git/**', '**/node_modules/**', '**/.ocean/worktrees/**'],
        });
        const safeMatches: string[] = [];
        let truncated = false;
        // Reference Glob deliberately ignores repository ignore rules by
        // default; unlike Grep it is a filename discovery tool. Read policy
        // and the existing protected-directory exclusions remain mandatory.
        for (const match of matches.sort()) {
          throwIfAborted(ctx);
          try {
            const file = path.join(searchPath, match);
            const lexicalFile = path.join(lexicalSearchPath, match);
            if (canRead && (!canRead(lexicalFile) || !canRead(file))) continue;
            security.assertReadablePath(lexicalFile);
            const safeFile = await security.resolveReadablePath(lexicalFile);
            if (canRead && !canRead(safeFile)) continue;
            if (!ctx.referenceDiscovery && safeMatches.length >= MAX_GLOB_RESULTS) { truncated = true; break; }
            safeMatches.push(match);
          } catch {
            // Ignore symlinks that resolve outside the workspace.
          }
        }

        return {
          data: { files: safeMatches, count: safeMatches.length, ...(truncated && { truncated: true, message: 'More files matched; narrow the glob pattern or search path.' }) },
          ui: {
            uiType: 'code_block',
            props: {
              command: `glob "${input.pattern}"`,
              output: safeMatches.length > 0
                ? safeMatches.map(f => `- ${f}`).join('\n') + (truncated ? '\n[More files matched; narrow the glob pattern or search path.]' : '')
                : 'No files matched the pattern',
              status: safeMatches.length > 0 ? 'success' as const : 'warning' as const,
              language: 'text',
            },
          },
        };
      } catch (err: any) {
        return {
          data: null,
          error: err.message,
          ui: {
            uiType: 'code_block',
            props: {
              command: `glob "${input.pattern}"`,
              output: err.message,
              status: 'error' as const,
              language: 'text',
            },
          },
        };
      }
    },
  };
}

/** Explicit notebook tool sharing the bounded Read executor and session snapshot. */
export function createNotebookReadTool(snapshots: NotebookSnapshots) {
  return {
    ...createFileReadTool(snapshots, true),
    name: 'NotebookRead',
    description: 'Read a Jupyter notebook (.ipynb), including bounded cell content and outputs. Use this before NotebookEdit in the same session.',
    inputSchema: z.object({ path: z.string().min(1).max(4096).refine(value => /\.ipynb$/i.test(value), 'Notebook path must end in .ipynb.') }).strict(),
  };
}
