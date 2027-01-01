import { z } from 'zod';
import { diffFileSchema, type DiffHunk } from './diff.js';

/**
 * Git 现场改动契约（Changes 三范围中的 Working tree / 分支）：
 * Desktop 本地与 Gateway 云端共用同一快照形态与同一解析/组装
 * 逻辑，执行面只注入 git runner（execFile 参数数组，无 shell）。
 * 规格见 docs/specs/workspace-panels.md「Changes 三范围」。
 */

export const gitChangesScopeSchema = z.enum(['working-tree', 'branch']);
export type GitChangesScope = z.infer<typeof gitChangesScopeSchema>;

export const gitChangeGroupSchema = z.enum([
  'staged', 'unstaged', 'untracked', 'conflicted', 'branch',
]);
export type GitChangeGroup = z.infer<typeof gitChangeGroupSchema>;

export const gitChangeFileSchema = diffFileSchema.extend({
  group: gitChangeGroupSchema,
  kind: z.enum(['file', 'submodule', 'symlink']).default('file'),
  sizeBytes: z.number().int().min(0).optional(),
}).strict();
export type GitChangeFile = z.infer<typeof gitChangeFileSchema>;

export const gitChangesSnapshotSchema = z.object({
  /** False = 非 git 目录（明示原因，UI 落本会话范围）。 */
  git: z.boolean(),
  reason: z.enum([
    'not-git', 'bare', 'branch-mismatch', 'no-default-branch',
    'shared-checkout',
  ]).optional(),
  branch: z.string().max(255).nullable(),
  defaultBranch: z.string().max(255).nullable(),
  scope: gitChangesScopeSchema,
  files: z.array(gitChangeFileSchema).max(10_000),
  /** 截断前的文件总数；files 被上限截断时大于 files.length。 */
  totalFiles: z.number().int().min(0),
  truncated: z.boolean(),
  fetchedAt: z.number().int().min(0),
}).strict();
export type GitChangesSnapshot = z.infer<typeof gitChangesSnapshotSchema>;

/** 性能上限：超限明示 truncated，不静默丢弃。 */
export const GIT_CHANGES_MAX_FILES = 1_000;
export const GIT_CHANGES_MAX_FILES_WITH_HUNKS = 100;
export const GIT_CHANGES_MAX_FILE_LINES = 2_000;
export const GIT_CHANGES_MAX_PATCH_BYTES = 2 * 1024 * 1024;

export interface GitRunResult { code: number; stdout: string; stderr: string }
export type GitRunnerFn = (args: string[]) => Promise<GitRunResult>;

interface NumstatEntry {
  path: string; previousPath?: string;
  additions: number; deletions: number; binary: boolean;
}

export function parseGitNumstat(output: string): NumstatEntry[] {
  const tokens = output.split('\0');
  const entries: NumstatEntry[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const match = token.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
    if (!match) continue;
    const entry: NumstatEntry = {
      path: match[3],
      additions: match[1] === '-' ? 0 : Number(match[1]),
      deletions: match[2] === '-' ? 0 : Number(match[2]),
      binary: match[1] === '-',
    };
    if (!match[3]) {
      entry.previousPath = tokens[i + 1] ?? '';
      entry.path = tokens[i + 2] ?? '';
      i += 2;
    }
    if (entry.path) entries.push(entry);
  }
  return entries;
}

export function parseGitNameStatus(
  output: string,
): Map<string, { status: GitChangeFile['status']; previousPath?: string }> {
  const tokens = output.split('\0').filter(Boolean);
  const statuses = new Map<string, {
    status: GitChangeFile['status']; previousPath?: string;
  }>();
  for (let i = 0; i < tokens.length; i += 1) {
    const code = tokens[i][0];
    if (code === 'R' || code === 'C') {
      const previousPath = tokens[i + 1];
      const path = tokens[i + 2];
      if (path) {
        statuses.set(path, {
          status: code === 'R' ? 'renamed' : 'added', previousPath,
        });
      }
      i += 2;
    } else {
      const path = tokens[i + 1];
      if (path) {
        statuses.set(path, {
          status: code === 'A' ? 'added'
            : code === 'D' ? 'deleted' : 'modified',
        });
      }
      i += 1;
    }
  }
  return statuses;
}

/** patch 文本 → 按新路径（deleted 时旧路径）索引的 hunks。 */
function unquoteGitPath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const body = path.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '\\' && i + 1 < body.length) {
      const next = body[i + 1];
      if (/[0-7]/.test(next)) {
        bytes.push(parseInt(body.slice(i + 1, i + 4), 8)); i += 3; continue;
      }
      const esc: Record<string, number> = { t: 9, n: 10, r: 13, '"': 34, '\\': 92 };
      bytes.push(esc[next] ?? next.charCodeAt(0)); i += 1; continue;
    }
    for (const b of new TextEncoder().encode(body[i])) bytes.push(b);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export function parseGitPatchHunks(patch: string): Map<string, DiffHunk[]> {
  const byPath = new Map<string, DiffHunk[]>();
  const sections = patch.split(/^diff --git /m).filter(Boolean);
  for (const section of sections) {
    const lines = section.split('\n');
    let newPath: string | undefined;
    let oldPath: string | undefined;
    const hunks: DiffHunk[] = [];
    let current: DiffHunk | null = null;
    let oldLine = 0;
    let newLine = 0;
    for (const line of lines) {
      if (line.startsWith('--- ')) {
        const path = unquoteGitPath(line.slice(4).trim());
        if (path !== '/dev/null') oldPath = path.replace(/^a\//, '');
        continue;
      }
      if (line.startsWith('+++ ')) {
        const path = unquoteGitPath(line.slice(4).trim());
        if (path !== '/dev/null') newPath = path.replace(/^b\//, '');
        continue;
      }
      const header = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (header) {
        oldLine = Number(header[1]);
        newLine = Number(header[2]);
        current = { header: line.slice(0, 1_000), lines: [] };
        hunks.push(current);
        continue;
      }
      if (!current) continue;
      const marker = line[0];
      if (marker === '+') {
        current.lines.push({
          lineNumber: newLine, newLineNumber: newLine,
          type: 'addition', content: line.slice(1, 100_001),
        });
        newLine += 1;
      } else if (marker === '-') {
        current.lines.push({
          lineNumber: oldLine, oldLineNumber: oldLine,
          type: 'deletion', content: line.slice(1, 100_001),
        });
        oldLine += 1;
      } else if (marker === ' ') {
        current.lines.push({
          lineNumber: newLine, oldLineNumber: oldLine,
          newLineNumber: newLine, type: 'context',
          content: line.slice(1, 100_001),
        });
        oldLine += 1;
        newLine += 1;
      }
    }
    const path = newPath ?? oldPath;
    if (path) byPath.set(path, hunks);
  }
  return byPath;
}

export interface GitStatusEntry {
  path: string;
  previousPath?: string;
  /** Index (staged) status letter, '.' = unchanged. */
  x: string;
  /** Worktree status letter, '.' = unchanged. */
  y: string;
  untracked: boolean;
  conflicted: boolean;
  submodule: boolean;
}

/** `git status --porcelain=v2 -z --untracked-files=all` 解析。 */
export function parseGitStatusV2(output: string): GitStatusEntry[] {
  const tokens = output.split('\0');
  const entries: GitStatusEntry[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const kind = token[0];
    if (kind === '?') {
      entries.push({
        path: token.slice(2), x: '?', y: '?',
        untracked: true, conflicted: false, submodule: false,
      });
      continue;
    }
    if (kind === '!') continue;
    const fields = token.split(' ');
    if (kind === '1' && fields.length >= 9) {
      entries.push({
        path: fields.slice(8).join(' '),
        x: fields[1][0], y: fields[1][1],
        untracked: false, conflicted: false,
        submodule: fields[2].startsWith('S'),
      });
    } else if (kind === '2' && fields.length >= 10) {
      entries.push({
        path: fields.slice(9).join(' '),
        previousPath: tokens[i + 1] ?? '',
        x: fields[1][0], y: fields[1][1],
        untracked: false, conflicted: false,
        submodule: fields[2].startsWith('S'),
      });
      i += 1;
    } else if (kind === 'u' && fields.length >= 11) {
      entries.push({
        path: fields.slice(10).join(' '),
        x: fields[1][0], y: fields[1][1],
        untracked: false, conflicted: true,
        submodule: fields[2].startsWith('S'),
      });
    }
  }
  return entries.filter((entry) => entry.path);
}

const DIFF_ARGS = ['--find-renames', '--no-color', '--no-ext-diff', '--no-textconv', '-U3'];

async function diffFiles(
  run: GitRunnerFn,
  group: GitChangeGroup,
  baseArgs: string[],
  budget: { hunksFiles: number; patchBytes: number },
): Promise<{ files: GitChangeFile[]; truncated: boolean }> {
  const [numstat, nameStatus, patch] = await Promise.all([
    run(['diff', '--numstat', '-z', '--no-ext-diff', '--no-textconv', ...baseArgs, '--']),
    run(['diff', '--name-status', '-z', '--no-ext-diff', '--no-textconv', ...baseArgs, '--']),
    run(['diff', ...DIFF_ARGS, ...baseArgs, '--']),
  ]);
  if (numstat.code !== 0) {
    throw new Error(
      `git diff failed: ${(numstat.stderr || nameStatus.stderr).trim()}`);
  }
  const seenPaths = new Set<string>();
  const stats = parseGitNumstat(numstat.stdout).filter((entry) => {
    if (seenPaths.has(entry.path)) return false;
    seenPaths.add(entry.path); return true;
  });
  const statuses = parseGitNameStatus(nameStatus.stdout);
  const hunksByPath = patch.code === 0
    ? parseGitPatchHunks(patch.stdout) : new Map<string, DiffHunk[]>();
  let truncated = patch.code !== 0 && stats.length > 0;
  const files = stats.map((entry) => {
    const statusInfo = statuses.get(entry.path);
    const file: GitChangeFile = {
      path: entry.path,
      ...(entry.previousPath || statusInfo?.previousPath
        ? { previousPath: entry.previousPath ?? statusInfo?.previousPath }
        : {}),
      status: statusInfo?.status ?? 'modified',
      additions: entry.additions,
      deletions: entry.deletions,
      hunks: [],
      truncated: false,
      ...(entry.binary ? { binary: true } : {}),
      group,
      kind: 'file',
    };
    if (entry.binary) return file;
    const hunks = hunksByPath.get(entry.path) ?? [];
    const lineCount = hunks.reduce((sum, h) => sum + h.lines.length, 0);
    const byteCount = hunks.reduce((sum, h) => sum + h.lines.reduce(
      (inner, line) => inner + line.content.length + 1, 0), 0);
    if (budget.hunksFiles >= GIT_CHANGES_MAX_FILES_WITH_HUNKS
      || lineCount > GIT_CHANGES_MAX_FILE_LINES
      || budget.patchBytes + byteCount > GIT_CHANGES_MAX_PATCH_BYTES
      || (patch.code !== 0 && entry.additions + entry.deletions > 0)) {
      file.truncated = true;
      truncated = true;
      return file;
    }
    budget.hunksFiles += 1;
    budget.patchBytes += byteCount;
    file.hunks = hunks;
    return file;
  });
  return { files, truncated };
}

export interface GitChangesOptions {
  scope: GitChangesScope;
  /** 云端绑定分支：Working tree 仅当 checkout 当前分支与之一致。 */
  expectedBranch?: string;
  /** 分支范围基线（云端 base branch）；缺省探测默认分支。 */
  baseBranch?: string;
  /** 未跟踪文件大小/类型（执行面 stat）；缺省不带 sizeBytes。 */
  statUntracked?: (path: string) => Promise<{
    sizeBytes: number; symlink: boolean;
  } | null>;
  now?: number;
}

export async function gitChangesSnapshot(
  run: GitRunnerFn,
  options: GitChangesOptions,
): Promise<GitChangesSnapshot> {
  const fetchedAt = options.now ?? Date.now();
  const empty = (
    git: boolean,
    reason: GitChangesSnapshot['reason'],
    branch: string | null,
    defaultBranch: string | null,
  ): GitChangesSnapshot => ({
    git, ...(reason ? { reason } : {}), branch, defaultBranch,
    scope: options.scope, files: [], totalFiles: 0,
    truncated: false, fetchedAt,
  });
  const inside = await run(['rev-parse', '--is-inside-work-tree']);
  let isBare = false;
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
    const bare = await run(['rev-parse', '--is-bare-repository']);
    if (bare.code === 0 && bare.stdout.trim() === 'true') {
      isBare = true;
      if (options.scope === 'working-tree') {
        return empty(true, 'bare', null, options.baseBranch ?? null);
      }
    } else {
      return empty(false, 'not-git', null, null);
    }
  }
  // Bound folder may be a repo subdirectory: git reports root-relative
  // paths; scope the snapshot to the bound prefix and strip it.
  let prefix = '';
  if (!isBare) {
    const prefixResult = await run(['rev-parse', '--show-prefix']);
    if (prefixResult.code === 0) prefix = prefixResult.stdout.trim();
  }
  const branchResult = await run(['symbolic-ref', '--short', '-q', 'HEAD']);
  const branch = branchResult.code === 0
    ? branchResult.stdout.trim() || null : null;
  let defaultBranch = options.baseBranch ?? null;
  if (!defaultBranch) {
    const originHead = await run(
      ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
    const originRef = originHead.code === 0
      ? originHead.stdout.trim() : '';
    const originExists = originRef
      ? (await run(['rev-parse', '--verify', '--quiet',
        `${originRef}^{commit}`])).code === 0 : false;
    if (originExists) {
      // Keep the resolvable ref (e.g. origin/develop): a local branch
      // of that name may not exist.
      defaultBranch = originRef;
    } else {
      for (const candidate of ['main', 'master', 'origin/main', 'origin/master']) {
        const exists = await run(
          ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]);
        if (exists.code === 0) { defaultBranch = candidate; break; }
      }
    }
  }
  const budget = { hunksFiles: 0, patchBytes: 0 };
  let files: GitChangeFile[] = [];
  let truncated = false;

  if (options.scope === 'branch') {
    const headRef = options.expectedBranch ?? branch ?? 'HEAD';
    if (!defaultBranch) {
      return empty(true, 'no-default-branch', branch, null);
    }
    const mergeBase = await run(
      ['merge-base', defaultBranch, headRef]);
    const base = mergeBase.code === 0 && mergeBase.stdout.trim()
      ? mergeBase.stdout.trim() : defaultBranch;
    // 本地：基点对工作区（含未提交）；云端 expectedBranch 时
    // 基点对绑定分支 ref（共享 checkout 的脏状态不算会话改动）。
    const target = options.expectedBranch || isBare ? [base, headRef] : [base];
    const result = await diffFiles(run, 'branch', target, budget);
    files = result.files;
    truncated = result.truncated;
    if (!options.expectedBranch && !isBare) {
      const status = await run(
        ['status', '--porcelain=v2', '-z', '--untracked-files=all']);
      const untracked = parseGitStatusV2(status.stdout)
        .filter((entry) => entry.untracked);
      const extra = await untrackedFiles(run, untracked, 'branch',
        budget, options, prefix);
      files = [...files, ...extra.files];
      truncated = truncated || extra.truncated;
    }
  } else {
    if (options.expectedBranch && branch !== options.expectedBranch) {
      return empty(true, 'branch-mismatch', branch, defaultBranch);
    }
    const status = await run(
      ['status', '--porcelain=v2', '-z', '--untracked-files=all']);
    if (status.code !== 0) {
      throw new Error(`git status failed: ${status.stderr.trim()}`);
    }
    const entries = parseGitStatusV2(status.stdout);
    const submodulePaths = new Set(
      entries.filter((entry) => entry.submodule).map((e) => e.path));
    const [staged, unstaged] = await Promise.all([
      diffFiles(run, 'staged', ['--cached'], budget),
      diffFiles(run, 'unstaged', [], budget),
    ]);
    const conflictedPaths = new Set(
      entries.filter((entry) => entry.conflicted).map((e) => e.path));
    const mark = (file: GitChangeFile): GitChangeFile => ({
      ...file,
      ...(conflictedPaths.has(file.path)
        ? { group: 'conflicted' as const } : {}),
      ...(submodulePaths.has(file.path)
        ? { kind: 'submodule' as const, hunks: [], truncated: false }
        : {}),
    });
    // 冲突文件在 unstaged diff 中出现；单独成组不重复计数。
    const unstagedFiles = unstaged.files.map(mark);
    const stagedFiles = staged.files
      .filter((file) => !conflictedPaths.has(file.path)).map(mark);
    const untracked = entries.filter((entry) => entry.untracked);
    const extra = await untrackedFiles(run, untracked, 'untracked',
      budget, options, prefix);
    files = [...stagedFiles, ...unstagedFiles, ...extra.files];
    truncated = staged.truncated || unstaged.truncated || extra.truncated;
  }

  if (prefix) {
    files = files
      .filter((file) => file.path.startsWith(prefix))
      .map((file) => ({
        ...file,
        path: file.path.slice(prefix.length),
        ...(file.previousPath?.startsWith(prefix)
          ? { previousPath: file.previousPath.slice(prefix.length) }
          : {}),
      }));
  }
  const totalFiles = files.length;
  if (files.length > GIT_CHANGES_MAX_FILES) {
    files = files.slice(0, GIT_CHANGES_MAX_FILES);
    truncated = true;
  }
  return {
    git: true, branch, defaultBranch, scope: options.scope,
    files, totalFiles, truncated, fetchedAt,
  };
}

async function untrackedFiles(
  run: GitRunnerFn,
  entries: GitStatusEntry[],
  group: GitChangeGroup,
  budget: { hunksFiles: number; patchBytes: number },
  options: GitChangesOptions,
  prefix = '',
): Promise<{ files: GitChangeFile[]; truncated: boolean }> {
  let truncated = false;
  const files: GitChangeFile[] = [];
  for (const entry of entries) {
    const relPath = prefix && entry.path.startsWith(prefix)
      ? entry.path.slice(prefix.length) : entry.path;
    const stat = options.statUntracked
      ? await options.statUntracked(relPath).catch(() => null) : null;
    const file: GitChangeFile = {
      path: entry.path, status: 'added', additions: 0, deletions: 0,
      hunks: [], truncated: false, group,
      kind: stat?.symlink ? 'symlink' : 'file',
      ...(stat ? { sizeBytes: stat.sizeBytes } : {}),
    };
    const oversized = Boolean(
      stat && stat.sizeBytes > GIT_CHANGES_MAX_PATCH_BYTES);
    const [numstat, patch] = await Promise.all([
      run(['diff', '--no-index', '--numstat', '-z',
        '--no-ext-diff', '--no-textconv', '--', '/dev/null', relPath]),
      oversized
        ? Promise.resolve({ code: 0, stdout: '', stderr: '' })
        : run(['diff', '--no-index', '--no-color', '--no-ext-diff',
          '--no-textconv', '-U3', '--', '/dev/null', relPath]),
    ]);
    if (oversized) { file.truncated = true; truncated = true; }
    const stats = parseGitNumstat(numstat.stdout)[0];
    if (stats) {
      file.additions = stats.additions;
      file.binary = stats.binary || undefined;
    }
    if (!file.binary && patch.stdout) {
      const hunks = [...parseGitPatchHunks(patch.stdout).values()][0] ?? [];
      const lineCount = hunks.reduce((sum, h) => sum + h.lines.length, 0);
      if (budget.hunksFiles >= GIT_CHANGES_MAX_FILES_WITH_HUNKS
        || lineCount > GIT_CHANGES_MAX_FILE_LINES
        || budget.patchBytes + patch.stdout.length
          > GIT_CHANGES_MAX_PATCH_BYTES) {
        file.truncated = true;
        truncated = true;
      } else {
        budget.hunksFiles += 1;
        budget.patchBytes += patch.stdout.length;
        file.hunks = hunks;
      }
    }
    files.push(file);
  }
  return { files, truncated };
}

/**
 * 撤销单文件的 git 命令（执行面逐条跑，任一失败即停并明示）。
 * untracked 无命令：执行面删除该文件本身。
 */
export function gitRevertCommands(
  group: GitChangeGroup,
  path: string,
  previousPath?: string,
): string[][] {
  if (group === 'unstaged') {
    return [['restore', '--worktree', '--', path]];
  }
  if (group === 'staged') {
    const paths = previousPath ? [path, previousPath] : [path];
    return [['restore', '--staged', '--worktree', '--', ...paths]];
  }
  return [];
}
