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
import { SecurityEngine } from '../utils/security.js';
import { PermissionPolicy } from '../utils/permission-policy.js';
import { wrapWithSandbox } from '../utils/sandbox/sandboxAdapter.js';
import { shouldUseSandbox } from '../utils/sandbox/shouldUseSandbox.js';
import { FileTooLargeError, readFileInRange } from '../utils/readFileInRange.js';
import { createReadFileStateScope, assertObservedFileUnchanged, observedWriteBaseline, refreshWrittenFileState, type ReadFileStateFor } from '../utils/fileStateScope.js';
import { getDefaultFileReadingLimits, validateContentTokens } from './FileReadTool/limits.js';
import { formatFileSize } from '../utils/format.js';
import { hasBinaryExtension } from '../constants/files.js';
import { semanticNumber } from '../utils/semanticNumber.js';
import { resizeImageForHost, createImageMetadataText } from '../utils/imageResizer.js';
import { readPDFPagesForHost } from '../utils/pdf.js';
import { isPDFExtension } from '../utils/pdfUtils.js';
import { readNotebookForHost } from '../utils/notebook.js';
import { notebookDigest, type NotebookSnapshots } from '../utils/notebook-snapshots.js';

const execAsync = promisify(exec);
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_READ_LINES = 1_000;
const MAX_READ_CHARS = 100_000;
const MAX_IMAGE_INPUT_BYTES = 20 * 1024 * 1024;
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

export function createFileReadTool(notebookSnapshots?: NotebookSnapshots, notebookOnly = false, stateFor: ReadFileStateFor = createReadFileStateScope()) {
  const limits = getDefaultFileReadingLimits();
  return {
    name: 'file_read',
    description: `Read a workspace UTF-8 text file, Jupyter notebook, PDF page range, or PNG, JPEG, GIF, or WebP image. offset is a 0-based text line number; limit is at most ${MAX_READ_LINES} lines. For text files over ${formatFileSize(limits.maxSizeBytes)}, supply an explicit limit. Images have a ${MAX_IMAGE_INPUT_BYTES / 1024 / 1024} MB source limit; notebooks have a ${MAX_READ_BYTES / 1024 / 1024} MB limit. Text output is capped at ${MAX_READ_CHARS} UTF-8 bytes on complete line boundaries and ${limits.maxTokens} estimated tokens.`,
    inputSchema: z.object({
      path: z.string().describe('Absolute or relative path to the file'),
      offset: semanticNumber(z.number().int().min(0).max(1_000_000).optional()).describe('Starting line number (0-based)'),
      limit: semanticNumber(z.number().int().min(1).max(MAX_READ_LINES).optional()).describe(`Maximum number of lines to read (up to ${MAX_READ_LINES})`),
      pages: z.string().max(32).optional().describe('PDF page range, one-based, at most 20 pages (e.g. 1-5)'),
    }),
    toModelOutput({ output }: { output: ToolResult }) {
      if (output?.data?.kind === 'notebook') {
        if (output.data.parts.length === 0) return { type: 'text' as const, value: 'Notebook contains no cells.' };
        return { type: 'content' as const, value: output.data.parts.map((part: any) => part.type === 'text'
          ? { type: 'text' as const, text: part.text }
          : { type: 'file' as const, mediaType: part.mediaType, data: { type: 'data' as const, data: part.base64 } }) };
      }
      if (output?.data?.kind === 'pdf_pages') {
        return { type: 'content' as const, value: [
          { type: 'text' as const, text: `PDF pages ${output.data.firstPage}-${output.data.lastPage} of ${output.data.totalPages}: ${output.data.path}` },
          ...output.data.parts.map((part: { mediaType: string; base64: string }) => ({ type: 'file' as const, mediaType: part.mediaType, data: { type: 'data' as const, data: part.base64 } })),
        ] };
      }
      if (output?.data?.kind === 'image') {
        return {
          type: 'content' as const,
          value: [
            { type: 'text' as const, text: output.data.dimensions ? createImageMetadataText(output.data.dimensions, output.data.path) ?? `Image: ${output.data.path}` : `Image: ${output.data.path}` },
            { type: 'file' as const, mediaType: output.data.mediaType, data: { type: 'data' as const, data: output.data.base64 } },
          ],
        };
      }
      return { type: 'json' as const, value: output as any };
    },
    async execute(input: { path: string; offset?: number; limit?: number; pages?: string }, ctx: ToolContext): Promise<ToolResult> {
      let filePath = input.path;
      const state = stateFor(ctx);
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
          const ext = path.extname(filePath).toLowerCase();
          if (isPDFExtension(ext)) {
            if (input.offset !== undefined || input.limit !== undefined) throw new Error('Line ranges cannot be used with PDFs; use pages.');
            const data = { ...await readPDFPagesForHost(handle, input.pages, ctx.signal), path: filePath };
            ctx.verifyCheckpointPolicy?.();
            return { data, ui: { uiType: 'file_preview', props: { path: filePath, content: `[PDF: pages ${data.firstPage}-${data.lastPage} of ${data.totalPages}]`, status: 'success' } } };
          }
          if (input.pages !== undefined) throw new Error('pages is only valid for PDFs.');
          if (!IMAGE_EXTENSIONS.has(ext) && ext !== '.ipynb') {
            if (hasBinaryExtension(filePath)) throw new Error('Binary files cannot be read as text.');
            if (info.size > limits.maxSizeBytes && input.limit === undefined) {
              throw new FileTooLargeError(info.size, limits.maxSizeBytes);
            }
            const start = input.offset ?? 0;
            const range = await readFileInRange(handle, start, input.limit ?? MAX_READ_LINES, MAX_READ_CHARS, ctx.signal, { truncateOnByteLimit: true });
            if (input.limit === undefined && range.totalBytes > limits.maxSizeBytes) throw new FileTooLargeError(range.totalBytes, limits.maxSizeBytes);
            validateContentTokens(range.content, limits.maxTokens, ext.slice(1));
            const data = { content: range.content, path: filePath, offset: start, linesRead: range.lineCount, totalLines: range.totalLines, truncated: start > 0 || start + range.lineCount < range.totalLines || !!range.truncatedByBytes };
            state.set(filePath, { content: range.content, timestamp: range.mtimeMs, offset: input.offset, limit: input.limit, isPartialView: data.truncated });
            return { data, ui: { uiType: 'file_preview', props: { path: filePath, content: data.content, status: 'success' } } };
          }
          const maxBytes = IMAGE_EXTENSIONS.has(ext) ? MAX_IMAGE_INPUT_BYTES : MAX_READ_BYTES;
          if (info.size > maxBytes) {
            throw new Error(`File exceeds the ${maxBytes / 1024 / 1024} MB read limit; split or narrow the file before reading.`);
          }

          // Bound the actual read as well as the initial stat, in case a file grows while being read.
          const boundedBytes = Buffer.alloc(maxBytes + 1);
          let bytesRead = 0;
          while (bytesRead < boundedBytes.length) {
            throwIfAborted(ctx);
            const result = await handle.read(boundedBytes, bytesRead, boundedBytes.length - bytesRead, bytesRead);
            if (result.bytesRead === 0) break;
            bytesRead += result.bytesRead;
          }
          if (bytesRead > maxBytes) {
            throw new Error(`File exceeds the ${maxBytes / 1024 / 1024} MB read limit; split or narrow the file before reading.`);
          }
          bytes = boundedBytes.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
        throwIfAborted(ctx);
        if (IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
          if (input.offset !== undefined || input.limit !== undefined) throw new Error('Line ranges cannot be used with images.');
          const resized = await resizeImageForHost(bytes, ctx.signal);
          const mediaType = resized.mediaType;
          ctx.verifyCheckpointPolicy?.();
          return {
            data: { kind: 'image', path: filePath, mediaType, size: resized.buffer.length, originalSize: bytes.length, dimensions: resized.dimensions, base64: resized.buffer.toString('base64') },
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
          const data = { ...readNotebookForHost(decoded, MAX_READ_CHARS), path: filePath };
          validateContentTokens(data.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'), limits.maxTokens, 'ipynb');
          notebookSnapshots?.set(ctx.sessionId, filePath, notebookDigest(bytes));
          return { data, ui: { uiType: 'file_preview', props: { path: filePath, content: `[Notebook: ${data.cellCount} cells]`, status: 'success' } } };
        }
        throw new Error('Unexpected non-notebook file type.');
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
        const checkpointId = await new Checkpoints(ctx).change([{ path: filePath, content: input.content, expectedBefore }]);
        await refreshWrittenFileState(state, filePath, input.content);
        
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
        await assertObservedFileUnchanged(state, filePath);
        const checkpointId = await new Checkpoints(ctx).change([{ path: filePath, content: newContent, expectedBefore: content }]);
        await refreshWrittenFileState(state, filePath, newContent);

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
        const checkpointId = await new Checkpoints(ctx).change([{ path: filePath, content: updated, expectedBefore: original }]);
        await refreshWrittenFileState(state, filePath, updated);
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

/** Explicit notebook tool sharing the bounded Read executor and session snapshot. */
export function createNotebookReadTool(snapshots: NotebookSnapshots, stateFor: ReadFileStateFor = createReadFileStateScope()) {
  return {
    ...createFileReadTool(snapshots, true, stateFor),
    name: 'NotebookRead',
    description: 'Read a Jupyter notebook (.ipynb), including bounded cell content and outputs. Use this before NotebookEdit in the same session.',
    inputSchema: z.object({ path: z.string().min(1).max(4096).refine(value => /\.ipynb$/i.test(value), 'Notebook path must end in .ipynb.') }).strict(),
  };
}
