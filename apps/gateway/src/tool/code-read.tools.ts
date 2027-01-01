/**
 * code-read.tools.ts —— Cloud 只读代码工具 code.read/grep/glob/diff。
 *
 * 数据源：会话绑定（cloud）的 CodeRepository.path 指向的服务端可读
 * 目录（git 工作区或裸仓均可）。url-only 仓库（path 为空）返回结构化
 * 错误 REPOSITORY_NOT_MATERIALIZED，不自动 clone（clone 是新执行面）。
 *
 * 安全边界：
 * - 只读 git 子命令白名单（show/grep/ls-tree/diff/rev-parse），参数
 *   数组传参（execFile，无 shell 拼接），`--` 分隔 pathspec 防选项注入；
 * - branch/ref 过 contracts branch 正则；path 相对仓库根，拒绝绝对
 *   路径与 `..` 穿越；
 * - 工具不接受 repository 参数：目标仓库只能来自当前会话绑定
 *   （run → metadata.sessionId → Session 绑定，与 checkpoint/device
 *   工具同一机制），执行时复查仓库 space 成员资格；
 * - 输出上限：read 256KB、grep 200 命中、glob 500 路径、diff patch
 *   512KB / 单文件 200 行 / 50 文件带 hunks，超限标 truncated。
 *
 * code.diff 结果即 diff 卡片数据（contracts diffCardSchema），并落一条
 * CodeDiff 记录拿到 diffId，供卡片审阅挂 CodeReview
 * （POST /api/code/diffs/:id/reviews 既有接口）。
 */
import { execFile } from 'node:child_process';
import {
  assembleFileSearchResult,
  diffCardSchema,
  gitChangesSnapshot,
  GitignoreMatcher,
  isSearchPackageDirName,
  workspaceBindingBranchSchema,
  type DiffCard,
  type GitChangesScope,
  type GitChangesSnapshot,
  type DiffFile,
  type DiffHunk,
  type DiffLine,
  type FileSearchEntry,
  type FileSearchRequest,
  type FileSearchResult,
} from '@ocean/contracts';
import { z } from 'zod';
import type { Tool, ToolContext } from './tool.types';

export const CODE_READ_MAX_BYTES = 256 * 1024;
export const CODE_GREP_MAX_HITS = 200;
export const CODE_GLOB_MAX_PATHS = 500;
export const CODE_DIFF_MAX_PATCH_BYTES = 512 * 1024;
export const CODE_DIFF_MAX_FILE_LINES = 200;
export const CODE_DIFF_MAX_FILES_WITH_HUNKS = 50;
/** Files 页签图片预览上限，与 Desktop 本地读取同一口径。 */
export const BOUND_IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Files 页签永不展示的系统条目（docs/specs/workspace-panels.md）：操作系统元数据
 * 与版本控制内部目录。点文件是项目配置、照常展示（前端开关控制），
 * 此过滤是硬下限，与 Desktop 本地列举一致。
 */
const BOUND_SYSTEM_ENTRY_NAMES = new Set([
  '.ds_store', 'thumbs.db', 'ehthumbs.db', 'desktop.ini',
  '.spotlight-v100', '.trashes', '.fseventsd', '.appledouble',
  '.apdisk', '.documentrevisions-v100', '.temporaryitems',
  '$recycle.bin', 'system volume information',
  '.git', '.hg', '.svn',
]);

export function isBoundSystemEntryName(name: string): boolean {
  const lower = name.toLowerCase();
  return BOUND_SYSTEM_ENTRY_NAMES.has(lower)
    || lower.startsWith('._')
    || lower.startsWith('.ocean-save-');
}

const BOUND_IMAGE_MEDIA_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  tif: 'image/tiff', tiff: 'image/tiff',
};

export function boundImageMediaType(name: string): string | undefined {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return undefined;
  return BOUND_IMAGE_MEDIA_TYPES[name.slice(dot + 1).toLowerCase()];
}

const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  'show',
  'grep',
  'ls-tree',
  'diff',
  'rev-parse',
  'merge-base',
  'symbolic-ref',
]);

export interface CodeToolError {
  error: { code: string; message: string };
}

function toolError(code: string, message: string): CodeToolError {
  return { error: { code, message } };
}

/** 相对仓库根的安全路径：拒绝绝对路径、盘符、`..` 穿越与 NUL。 */
export function isSafeRepoPath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 4096 &&
    !path.includes('\0') &&
    !path.includes('\\') &&
    !path.startsWith('/') &&
    !/^[a-z]:/i.test(path) &&
    !path.split('/').includes('..') &&
    !path.split('/').includes('')
  );
}

export function isSafeBranchName(branch: string): boolean {
  return workspaceBindingBranchSchema.safeParse(branch).success;
}

const branchInput = z.string().max(255).optional();
const repoPathInput = z.string().min(1).max(4096);

const readSchema = z
  .object({ path: repoPathInput, branch: branchInput })
  .strict();
const grepSchema = z
  .object({
    pattern: z.string().min(1).max(1000),
    branch: branchInput,
    path: repoPathInput.optional(),
  })
  .strict();
const globSchema = z
  .object({ pattern: z.string().min(1).max(1000), branch: branchInput })
  .strict();
const diffSchema = z
  .object({ baseRef: branchInput, headRef: branchInput })
  .strict();
const editSchema = z
  .object({
    path: repoPathInput,
    oldText: z.string().min(1).max(100_000),
    newText: z.string().max(100_000),
  })
  .strict();

/** 工具所需的最小 DB 面（PrismaClient 结构满足；测试可注入假实现）。 */
export interface CodeReadDb {
  agentRun: {
    findUnique(args: {
      where: { id: string };
      select: { userId: true; metadata: true };
    }): Promise<{ userId: string; metadata: unknown } | null>;
  };
  session: {
    findFirst(args: {
      where: { id: string; userId: string };
      select: {
        bindingEnvironment: true;
        bindingBranch: true;
        bindingRepository: {
          select: {
            id: true;
            name: true;
            path: true;
            defaultBranch: true;
            spaceId: true;
          };
        };
      };
    }): Promise<{
      bindingEnvironment: string | null;
      bindingBranch: string | null;
      bindingRepository: {
        id: string;
        name: string;
        path: string | null;
        defaultBranch: string;
        spaceId: string;
      } | null;
    } | null>;
  };
  membership: {
    findUnique(args: {
      where: { spaceId_userId: { spaceId: string; userId: string } };
      select: { id: true; status: true };
    }): Promise<{ id: string; status: string } | null>;
  };
  codeRepository: {
    findUnique(args: {
      where: { id: string };
      select: {
        id: true;
        name: true;
        path: true;
        defaultBranch: true;
        spaceId: true;
      };
    }): Promise<{
      id: string;
      name: string;
      path: string | null;
      defaultBranch: string;
      spaceId: string;
    } | null>;
  };
  codeDiff: {
    create(args: {
      data: {
        repositoryId: string;
        baseRef: string;
        headRef: string;
        filesChanged: number;
        additions: number;
        deletions: number;
      };
      select: { id: true };
    }): Promise<{ id: string }>;
  };
}

interface BoundRepository {
  id: string;
  name: string;
  path: string;
  defaultBranch: string;
  branch: string;
}

type GitResult = { code: number; stdout: Buffer; stderr: string };
export type GitRunner = (
  repoPath: string,
  subcommand: string,
  args: string[],
  signal?: AbortSignal,
) => Promise<GitResult>;

const defaultGitRunner: GitRunner = (repoPath, subcommand, args, signal) =>
  new Promise((resolve) => {
    execFile(
      'git',
      ['-C', repoPath, '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', subcommand, ...args],
      {
        encoding: 'buffer',
        maxBuffer: 32 * 1024 * 1024,
        timeout: 30_000,
        signal,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code as number)
            : error
              ? 1
              : 0;
        resolve({
          code,
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ''),
          stderr: Buffer.isBuffer(stderr)
            ? stderr.toString('utf8')
            : String(stderr ?? ''),
        });
      },
    );
  });

function createCodeReadCore(
  db: CodeReadDb,
  git: GitRunner = defaultGitRunner,
) {
  async function runGit(
    repo: BoundRepository,
    subcommand: string,
    args: string[],
    signal?: AbortSignal,
  ): Promise<GitResult> {
    if (!READ_ONLY_GIT_SUBCOMMANDS.has(subcommand)) {
      throw new Error(`git subcommand not allowlisted: ${subcommand}`);
    }
    return git(repo.path, subcommand, args, signal);
  }

  /** run → session → cloud 绑定 → 仓库；任一环缺失返回结构化错误。 */
  async function resolveBoundRepository(
    ctx?: ToolContext,
  ): Promise<BoundRepository | CodeToolError> {
    if (!ctx?.runId || !ctx.userId) {
      return toolError(
        'NO_RUN_CONTEXT',
        'Code tools require an authenticated Run context.',
      );
    }
    const run = await db.agentRun.findUnique({
      where: { id: ctx.runId },
      select: { userId: true, metadata: true },
    });
    if (!run || run.userId !== ctx.userId) {
      return toolError('NO_RUN_CONTEXT', 'Run not found for this user.');
    }
    const sessionId = (run.metadata as { sessionId?: unknown } | null)
      ?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) {
      return toolError(
        'NO_CLOUD_BINDING',
        'Code tools require a conversation session bound to a cloud repository.',
      );
    }
    return resolveBoundRepositoryForSession(ctx.userId, sessionId);
  }

  /** session → cloud 绑定 → 仓库（用户面只读文件树与 agent 工具共用）。 */
  async function resolveBoundRepositoryForSession(
    userId: string,
    sessionId: string,
  ): Promise<BoundRepository | CodeToolError> {
    const session = await db.session.findFirst({
      where: { id: sessionId, userId },
      select: {
        bindingEnvironment: true,
        bindingBranch: true,
        bindingRepository: {
          select: {
            id: true,
            name: true,
            path: true,
            defaultBranch: true,
            spaceId: true,
          },
        },
      },
    });
    const repository = session?.bindingRepository;
    if (session?.bindingEnvironment !== 'cloud' || !repository) {
      return toolError(
        'NO_CLOUD_BINDING',
        'This session is not bound to a cloud repository (or the binding is stale).',
      );
    }
    return resolveRepositoryAccess(
      userId, repository,
      session.bindingBranch ?? repository.defaultBranch,
    );
  }

  /**
   * repository → 仓库（草稿选仓只读面）：会话尚未创建、绑定还没落
   * 行时按仓库 id 解析；成员复查、materialized 与分支校验和会话
   * 绑定面同一实现，不开第二条权限口径。
   */
  async function resolveRepositoryForUser(
    userId: string,
    repositoryId: string,
    branch?: string,
  ): Promise<BoundRepository | CodeToolError> {
    const branchError = validateBranchInput(branch);
    if (branchError) return branchError;
    const repository = await db.codeRepository.findUnique({
      where: { id: repositoryId },
      select: {
        id: true, name: true, path: true, defaultBranch: true,
        spaceId: true,
      },
    });
    if (!repository) {
      return toolError(
        'REPOSITORY_NOT_FOUND', `Repository ${repositoryId} not found.`,
      );
    }
    return resolveRepositoryAccess(
      userId, repository, branch ?? repository.defaultBranch,
    );
  }

  async function resolveRepositoryAccess(
    userId: string,
    repository: {
      id: string; name: string; path: string | null;
      defaultBranch: string; spaceId: string;
    },
    branch: string,
  ): Promise<BoundRepository | CodeToolError> {
    // 绑定/选仓时已校验成员资格；读取时复查，防权限被回收后仍可读。
    const membership = await db.membership.findUnique({
      where: {
        spaceId_userId: { spaceId: repository.spaceId, userId },
      },
      select: { id: true, status: true },
    });
    if (!membership || membership.status !== 'active') {
      return toolError(
        'SPACE_ACCESS_DENIED',
        'User no longer has access to the bound repository space.',
      );
    }
    if (!repository.path) {
      return toolError(
        'REPOSITORY_NOT_MATERIALIZED',
        `Repository ${repository.name} has no server-side checkout (url-only); code tools cannot read it.`,
      );
    }
    return {
      id: repository.id,
      name: repository.name,
      path: repository.path,
      defaultBranch: repository.defaultBranch,
      branch,
    };
  }

  async function verifyBranch(
    repo: BoundRepository,
    branch: string,
    signal?: AbortSignal,
  ): Promise<CodeToolError | null> {
    const result = await runGit(
      repo,
      'rev-parse',
      ['--verify', '--quiet', `${branch}^{commit}`],
      signal,
    );
    if (result.code !== 0) {
      return toolError(
        'BRANCH_NOT_FOUND',
        `Branch or ref not found in bound repository: ${branch}`,
      );
    }
    return null;
  }

  function validateBranchInput(
    branch: string | undefined,
  ): CodeToolError | null {
    if (branch !== undefined && !isSafeBranchName(branch)) {
      return toolError('INVALID_BRANCH', `Invalid branch name: ${branch}`);
    }
    return null;
  }

  const readTool: Tool = {
    name: 'code.read',
    description:
      'Read a file from the cloud repository bound to this session (read-only). Path is relative to the repository root; branch defaults to the bound branch.',
    effect: 'read',
    inputSchema: readSchema,
    async execute(input, ctx) {
      const parsed = readSchema.safeParse(input);
      if (!parsed.success) {
        return toolError('INVALID_INPUT', parsed.error.issues[0].message);
      }
      if (!isSafeRepoPath(parsed.data.path)) {
        return toolError(
          'INVALID_PATH',
          `Path must stay within the repository: ${parsed.data.path}`,
        );
      }
      const branchError = validateBranchInput(parsed.data.branch);
      if (branchError) return branchError;
      const repo = await resolveBoundRepository(ctx);
      if ('error' in repo) return repo;
      const branch = parsed.data.branch ?? repo.branch;
      const missing = await verifyBranch(repo, branch, ctx?.signal);
      if (missing) return missing;
      const result = await runGit(
        repo,
        'show',
        [`${branch}:${parsed.data.path}`],
        ctx?.signal,
      );
      if (result.code !== 0) {
        return toolError(
          'PATH_NOT_FOUND',
          `Path not found at ${branch}: ${parsed.data.path}`,
        );
      }
      const bytes = result.stdout;
      const binary = bytes.subarray(0, 8192).includes(0);
      if (binary) {
        return {
          path: parsed.data.path,
          branch,
          binary: true,
          sizeBytes: bytes.length,
          truncated: false,
        };
      }
      const truncated = bytes.length > CODE_READ_MAX_BYTES;
      return {
        path: parsed.data.path,
        branch,
        content: new TextDecoder().decode(
          truncated ? bytes.subarray(0, CODE_READ_MAX_BYTES) : bytes,
        ),
        sizeBytes: bytes.length,
        truncated,
      };
    },
  };

  const grepTool: Tool = {
    name: 'code.grep',
    description:
      'Search file contents in the cloud repository bound to this session (read-only, fixed-string match). Returns at most 200 hits.',
    effect: 'read',
    inputSchema: grepSchema,
    async execute(input, ctx) {
      const parsed = grepSchema.safeParse(input);
      if (!parsed.success) {
        return toolError('INVALID_INPUT', parsed.error.issues[0].message);
      }
      if (parsed.data.path !== undefined && !isSafeRepoPath(parsed.data.path)) {
        return toolError(
          'INVALID_PATH',
          `Path must stay within the repository: ${parsed.data.path}`,
        );
      }
      const branchError = validateBranchInput(parsed.data.branch);
      if (branchError) return branchError;
      const repo = await resolveBoundRepository(ctx);
      if ('error' in repo) return repo;
      const branch = parsed.data.branch ?? repo.branch;
      const missing = await verifyBranch(repo, branch, ctx?.signal);
      if (missing) return missing;
      const args = ['-n', '-I', '-F', '-e', parsed.data.pattern, branch, '--'];
      if (parsed.data.path) args.push(`:(literal)${parsed.data.path}`);
      const result = await runGit(repo, 'grep', args, ctx?.signal);
      if (result.code === 1) {
        return { pattern: parsed.data.pattern, branch, hits: [], truncated: false };
      }
      if (result.code !== 0) {
        return toolError('GIT_FAILED', `git grep failed: ${result.stderr.trim()}`);
      }
      const lines = result.stdout.toString('utf8').split('\n').filter(Boolean);
      const hits = lines.slice(0, CODE_GREP_MAX_HITS).map((line) => {
        // 形如 <branch>:<path>:<lineNumber>:<content>
        const match = line.match(/^.*?:(.+):(\d+):(.*)$/);
        return match
          ? {
              path: match[1],
              lineNumber: Number(match[2]),
              content: match[3].slice(0, 2000),
            }
          : { path: '', lineNumber: 0, content: line.slice(0, 2000) };
      });
      return {
        pattern: parsed.data.pattern,
        branch,
        hits,
        truncated: lines.length > CODE_GREP_MAX_HITS,
      };
    },
  };

  const globTool: Tool = {
    name: 'code.glob',
    description:
      'List file paths in the cloud repository bound to this session matching a glob pattern (read-only, e.g. "src/**/*.ts"). Returns at most 500 paths.',
    effect: 'read',
    inputSchema: globSchema,
    async execute(input, ctx) {
      const parsed = globSchema.safeParse(input);
      if (!parsed.success) {
        return toolError('INVALID_INPUT', parsed.error.issues[0].message);
      }
      const branchError = validateBranchInput(parsed.data.branch);
      if (branchError) return branchError;
      const repo = await resolveBoundRepository(ctx);
      if ('error' in repo) return repo;
      const branch = parsed.data.branch ?? repo.branch;
      const missing = await verifyBranch(repo, branch, ctx?.signal);
      if (missing) return missing;
      const result = await runGit(
        repo,
        'ls-tree',
        ['-r', '-z', '--name-only', branch, '--'],
        ctx?.signal,
      );
      if (result.code !== 0) {
        return toolError(
          'GIT_FAILED',
          `git ls-tree failed: ${result.stderr.trim()}`,
        );
      }
      const paths = result.stdout
        .toString('utf8')
        .split('\0')
        .filter(Boolean);
      const matcher = globMatcher(parsed.data.pattern);
      const matched = paths.filter(matcher);
      return {
        pattern: parsed.data.pattern,
        branch,
        paths: matched.slice(0, CODE_GLOB_MAX_PATHS),
        truncated: matched.length > CODE_GLOB_MAX_PATHS,
      };
    },
  };

  const diffTool: Tool = {
    name: 'code.diff',
    description:
      'Diff two refs in the cloud repository bound to this session (read-only). Defaults: baseRef = repository default branch, headRef = bound branch. Returns structured diff card data and persists a reviewable diff record.',
    effect: 'read',
    inputSchema: diffSchema,
    async execute(input, ctx) {
      const parsed = diffSchema.safeParse(input);
      if (!parsed.success) {
        return toolError('INVALID_INPUT', parsed.error.issues[0].message);
      }
      for (const ref of [parsed.data.baseRef, parsed.data.headRef]) {
        const refError = validateBranchInput(ref);
        if (refError) return refError;
      }
      const repo = await resolveBoundRepository(ctx);
      if ('error' in repo) return repo;
      const baseRef = parsed.data.baseRef ?? repo.defaultBranch;
      const headRef = parsed.data.headRef ?? repo.branch;
      for (const ref of [baseRef, headRef]) {
        const missing = await verifyBranch(repo, ref, ctx?.signal);
        if (missing) return missing;
      }

      const [numstat, nameStatus, patch] = await Promise.all([
        runGit(
          repo,
          'diff',
          ['--numstat', '-z', '--find-renames', baseRef, headRef, '--'],
          ctx?.signal,
        ),
        runGit(
          repo,
          'diff',
          ['--name-status', '-z', '--find-renames', baseRef, headRef, '--'],
          ctx?.signal,
        ),
        runGit(
          repo,
          'diff',
          ['--find-renames', '--no-color', baseRef, headRef, '--'],
          ctx?.signal,
        ),
      ]);
      if (numstat.code !== 0 || nameStatus.code !== 0) {
        return toolError(
          'GIT_FAILED',
          `git diff failed: ${(numstat.stderr || nameStatus.stderr).trim()}`,
        );
      }

      const card = buildDiffCard({
        repositoryLabel: repo.name,
        branch: repo.branch,
        baseRef,
        headRef,
        numstat: numstat.stdout.toString('utf8'),
        nameStatus: nameStatus.stdout.toString('utf8'),
        patch: patch.code === 0 ? patch.stdout.toString('utf8') : null,
      });

      const record = await db.codeDiff.create({
        data: {
          repositoryId: repo.id,
          baseRef,
          headRef,
          filesChanged: card.files.length,
          additions: card.totalAdditions,
          deletions: card.totalDeletions,
        },
        select: { id: true },
      });
      return diffCardSchema.parse({ ...card, diffId: record.id });
    },
  };

  /**
   * 用户面只读文件树（A7 Web 云端）：与 code.read 同一绑定解析与
   * 安全边界，ls-tree 非递归列一层，show 读文件；无写面。
   */
  async function listBoundFiles(
    userId: string,
    sessionId: string,
    dirPath: string,
  ): Promise<BoundFileListing | CodeToolError> {
    const repo = await resolveBoundRepositoryForSession(userId, sessionId);
    if ('error' in repo) return repo;
    return listRepositoryFiles(repo, dirPath);
  }

  /** 草稿选仓只读文件树：无会话、按仓库 id + 所选分支读。 */
  async function listDraftRepositoryFiles(
    userId: string,
    repositoryId: string,
    branch: string | undefined,
    dirPath: string,
  ): Promise<BoundFileListing | CodeToolError> {
    const repo = await resolveRepositoryForUser(userId, repositoryId, branch);
    if ('error' in repo) return repo;
    return listRepositoryFiles(repo, dirPath);
  }

  async function listRepositoryFiles(
    repo: BoundRepository,
    dirPath: string,
  ): Promise<BoundFileListing | CodeToolError> {
    if (dirPath !== '' && !isSafeRepoPath(dirPath)) {
      return toolError('INVALID_PATH', `Path must stay within the repository: ${dirPath}`);
    }
    const missing = await verifyBranch(repo, repo.branch);
    if (missing) return missing;
    const treeish = dirPath ? `${repo.branch}:${dirPath}` : repo.branch;
    const result = await runGit(repo, 'ls-tree', [
      '-z', '--format=%(objecttype)%x09%(objectsize)%x09%(path)', treeish, '--',
    ]);
    if (result.code !== 0) {
      return toolError('PATH_NOT_FOUND', `Path not found at ${repo.branch}: ${dirPath || '.'}`);
    }
    const rows = result.stdout.toString('utf8').split('\0').filter(Boolean)
      .filter((row) => !isBoundSystemEntryName(row.split('\t')[2] ?? ''));
    const entries = rows.slice(0, CODE_GLOB_MAX_PATHS).map((row) => {
      const [type, size, name] = row.split('\t');
      const path = dirPath ? `${dirPath}/${name}` : name;
      return {
        name,
        path,
        kind: type === 'tree' ? ('directory' as const) : ('file' as const),
        ...(type === 'blob' && /^\d+$/.test(size ?? '')
          ? { sizeBytes: Number(size) }
          : {}),
      };
    });
    entries.sort((a, b) =>
      (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1)
      || a.name.localeCompare(b.name, undefined, {
        numeric: true, sensitivity: 'base',
      })
      || a.name.localeCompare(b.name));
    return {
      path: dirPath,
      branch: repo.branch,
      repository: repo.name,
      entries,
      truncated: rows.length > CODE_GLOB_MAX_PATHS,
    };
  }

  /** Files 搜索（会话绑定）：全量 ls-tree 后只返命中，与本地同一口径。 */
  async function searchBoundFiles(
    userId: string,
    sessionId: string,
    request: FileSearchRequest,
    signal?: AbortSignal,
  ): Promise<FileSearchResult | CodeToolError> {
    const repo = await resolveBoundRepositoryForSession(userId, sessionId);
    if ('error' in repo) return repo;
    return searchRepositoryFiles(repo, request, signal);
  }

  /** Files 搜索（草稿选仓）：同上，按仓库 id + 所选分支读。 */
  async function searchDraftRepositoryFiles(
    userId: string,
    repositoryId: string,
    branch: string | undefined,
    request: FileSearchRequest,
    signal?: AbortSignal,
  ): Promise<FileSearchResult | CodeToolError> {
    const repo = await resolveRepositoryForUser(userId, repositoryId, branch);
    if ('error' in repo) return repo;
    return searchRepositoryFiles(repo, request, signal);
  }

  async function searchRepositoryFiles(
    repo: BoundRepository,
    request: FileSearchRequest,
    signal?: AbortSignal,
  ): Promise<FileSearchResult | CodeToolError> {
    const needle = request.query.trim().toLowerCase();
    if (!needle) {
      return {
        query: request.query, entries: [], matchCount: 0,
        truncated: false, unreadableDirs: 0,
      };
    }
    const missing = await verifyBranch(repo, repo.branch, signal);
    if (missing) return missing;
    const result = await runGit(repo, 'ls-tree', [
      '-r', '-z',
      '--format=%(objectmode)%x09%(objecttype)%x09%(objectsize)%x09%(path)',
      repo.branch, '--',
    ], signal);
    if (result.code !== 0) {
      return toolError(
        'GIT_FAILED',
        `git ls-tree failed: ${result.stderr.trim()}`,
      );
    }
    interface Row { mode: string; type: string; size: string; path: string }
    const rows: Row[] = result.stdout.toString('utf8')
      .split('\0').filter(Boolean).map((row) => {
        const [mode, type, size, ...rest] = row.split('\t');
        return { mode, type, size, path: rest.join('\t') };
      })
      .filter((row) => row.path
        && !row.path.split('/').some((segment) =>
          isBoundSystemEntryName(segment)));
    const matcher = request.respectIgnore ? new GitignoreMatcher() : null;
    let unreadableDirs = 0;
    if (matcher) {
      const gitignores = rows
        .filter((row) => row.type === 'blob'
          && (row.path === '.gitignore'
            || row.path.endsWith('/.gitignore')))
        .sort((a, b) => a.path.split('/').length - b.path.split('/').length
          || a.path.localeCompare(b.path));
      // Shallow rules first so deeper files override; batch the shows.
      for (let i = 0; i < gitignores.length; i += 16) {
        const batch = gitignores.slice(i, i + 16);
        const contents = await Promise.all(batch.map(async (row) => {
          const shown = await runGit(
            repo, 'show', [`${repo.branch}:${row.path}`], signal);
          return shown.code === 0 ? shown.stdout.toString('utf8') : null;
        }));
        batch.forEach((row, index) => {
          const content = contents[index];
          if (content === null) {
            unreadableDirs += 1;
            return;
          }
          const base = row.path === '.gitignore'
            ? '' : row.path.slice(0, -'/.gitignore'.length);
          matcher.addFile(base, content);
        });
      }
    }
    const visible = (path: string, isDirectory: boolean): boolean => {
      if (!request.showDotFiles
        && path.split('/').some((segment) => segment.startsWith('.'))) {
        return false;
      }
      return !matcher?.isIgnored(path, isDirectory);
    };
    const dirs = new Map<string, FileSearchEntry>();
    const files: FileSearchEntry[] = [];
    for (const row of rows) {
      const parts = row.path.split('/');
      for (let i = 1; i < parts.length; i += 1) {
        const dirPath = parts.slice(0, i).join('/');
        if (!dirs.has(dirPath) && visible(dirPath, true)) {
          dirs.set(dirPath, {
            name: parts[i - 1], path: dirPath, kind: 'directory',
          });
        }
      }
      if (!visible(row.path, false)) continue;
      // Package directories are leaves on both surfaces: their
      // internals never surface in search.
      if (parts.slice(0, -1).some((segment) =>
        isSearchPackageDirName(segment))) continue;
      files.push({
        name: parts[parts.length - 1],
        path: row.path,
        kind: row.mode === '120000' ? 'symlink'
          : row.type === 'blob' ? 'file' : 'other',
        ...(/^\d+$/.test(row.size ?? '')
          ? { sizeBytes: Number(row.size) } : {}),
      });
    }
    const matchedDirs = [...dirs.values()]
      .filter((entry) => entry.name.toLowerCase().includes(needle)
        && !isSearchPackageDirName(entry.name))
      .map((entry) => entry.path);
    const candidates: FileSearchEntry[] = [
      ...dirs.values(),
      ...files.filter((entry) =>
        entry.name.toLowerCase().includes(needle)
        || matchedDirs.some((dir) => entry.path.startsWith(`${dir}/`))),
    ];
    return assembleFileSearchResult(request.query, candidates, unreadableDirs);
  }

  async function readBoundFile(
    userId: string,
    sessionId: string,
    filePath: string,
  ): Promise<BoundFileContent | CodeToolError> {
    const repo = await resolveBoundRepositoryForSession(userId, sessionId);
    if ('error' in repo) return repo;
    return readRepositoryFile(repo, filePath);
  }

  /** 草稿选仓只读文件预览：无会话、按仓库 id + 所选分支读。 */
  async function readDraftRepositoryFile(
    userId: string,
    repositoryId: string,
    branch: string | undefined,
    filePath: string,
  ): Promise<BoundFileContent | CodeToolError> {
    const repo = await resolveRepositoryForUser(userId, repositoryId, branch);
    if ('error' in repo) return repo;
    return readRepositoryFile(repo, filePath);
  }

  async function readRepositoryFile(
    repo: BoundRepository,
    filePath: string,
  ): Promise<BoundFileContent | CodeToolError> {
    if (!isSafeRepoPath(filePath)) {
      return toolError('INVALID_PATH', `Path must stay within the repository: ${filePath}`);
    }
    const missing = await verifyBranch(repo, repo.branch);
    if (missing) return missing;
    const result = await runGit(repo, 'show', [`${repo.branch}:${filePath}`]);
    if (result.code !== 0) {
      return toolError('PATH_NOT_FOUND', `Path not found at ${repo.branch}: ${filePath}`);
    }
    const bytes = result.stdout;
    const binary = bytes.subarray(0, 8192).includes(0);
    const mediaType = boundImageMediaType(filePath);
    const imagePreview = mediaType
      && bytes.length <= BOUND_IMAGE_PREVIEW_MAX_BYTES
      ? {
          dataUrl: `data:${mediaType};base64,${bytes.toString('base64')}`,
          mediaType,
        }
      : {};
    const truncated = mediaType
      ? bytes.length > BOUND_IMAGE_PREVIEW_MAX_BYTES
      : bytes.length > CODE_READ_MAX_BYTES;
    return {
      path: filePath,
      branch: repo.branch,
      content: binary ? '' : new TextDecoder().decode(
        bytes.length > CODE_READ_MAX_BYTES
          ? bytes.subarray(0, CODE_READ_MAX_BYTES) : bytes,
      ),
      binary,
      sizeBytes: bytes.length,
      mtimeMs: 0,
      truncated,
      ...imagePreview,
    };
  }

  /**
   * 编号 7 code.edit：云端绑定仓库的修改入口。共享仓库只读 git 面
   * 没有安全的工作树写面（并发/身份/PR 流程都是新执行面），所以
   * 这里只校验绑定分支原文、生成待审 diff 提案并落 CodeDiff 记录，
   * 卡片明示提案未应用；真正应用走后续明确的分支/PR 提交动作。
   * effect 为写类（落记录），走既有审批/分类器链。
   */
  const editTool: Tool = {
    name: 'code.edit',
    description:
      'Propose an exact-text edit to a file in the cloud repository bound to this session. This does NOT modify the repository: it validates oldText against the bound branch, persists a reviewable diff proposal, and returns diff card data marked as a proposal. Applying the change requires a later explicit branch/PR submission. oldText must occur exactly once.',
    effect: 'non-idempotent-write',
    inputSchema: editSchema,
    async execute(input, ctx) {
      const parsed = editSchema.safeParse(input);
      if (!parsed.success) {
        return toolError('INVALID_INPUT', parsed.error.issues[0].message);
      }
      const { path: filePath, oldText, newText } = parsed.data;
      if (!isSafeRepoPath(filePath)) {
        return toolError(
          'INVALID_PATH',
          `Path must stay within the repository: ${filePath}`,
        );
      }
      if (oldText === newText) {
        return toolError('NO_CHANGE', 'oldText and newText are identical.');
      }
      const repo = await resolveBoundRepository(ctx);
      if ('error' in repo) return repo;
      const missing = await verifyBranch(repo, repo.branch, ctx?.signal);
      if (missing) return missing;
      const result = await runGit(
        repo, 'show', [`${repo.branch}:${filePath}`], ctx?.signal);
      if (result.code !== 0) {
        return toolError(
          'PATH_NOT_FOUND',
          `Path not found at ${repo.branch}: ${filePath}`,
        );
      }
      const bytes = result.stdout;
      if (bytes.subarray(0, 8192).includes(0)) {
        return toolError('BINARY_FILE', `Cannot propose a text edit for a binary file: ${filePath}`);
      }
      if (bytes.length > CODE_READ_MAX_BYTES) {
        return toolError(
          'FILE_TOO_LARGE',
          `File exceeds the ${CODE_READ_MAX_BYTES}-byte proposal limit: ${filePath}`,
        );
      }
      const content = new TextDecoder().decode(bytes);
      const occurrences = content.split(oldText).length - 1;
      if (occurrences === 0) {
        return toolError(
          'OLD_TEXT_NOT_FOUND',
          `oldText not found in ${filePath} at ${repo.branch}; re-read the file and retry with exact text.`,
        );
      }
      if (occurrences > 1) {
        return toolError(
          'OLD_TEXT_NOT_UNIQUE',
          `oldText occurs ${occurrences} times in ${filePath}; include more surrounding context.`,
        );
      }
      const updated = content.replace(oldText, newText);
      const file = buildProposalFile(filePath, content, updated);
      const record = await db.codeDiff.create({
        data: {
          repositoryId: repo.id,
          baseRef: repo.branch,
          headRef: repo.branch,
          filesChanged: 1,
          additions: file.additions,
          deletions: file.deletions,
        },
        select: { id: true },
      });
      return diffCardSchema.parse({
        diffId: record.id,
        repositoryLabel: repo.name,
        branch: repo.branch,
        baseRef: repo.branch,
        headRef: repo.branch,
        files: [file],
        totalAdditions: file.additions,
        totalDeletions: file.deletions,
        truncated: file.truncated,
        proposal: true,
      });
    },
  };

  /**
   * Changes 页签云端面（docs/specs/workspace-panels.md）：分支范围
   * 是绑定分支对 base branch 的真实对比；Working tree 无会话级
   * 工作树（共享只读 checkout），明示不可用，不读共享目录脏状态。
   */
  async function boundChanges(
    repo: BoundRepository,
    scope: GitChangesScope,
  ): Promise<GitChangesSnapshot | CodeToolError> {
    if (scope === 'working-tree') {
      return {
        git: true, reason: 'shared-checkout', branch: repo.branch,
        defaultBranch: repo.defaultBranch, scope, files: [],
        totalFiles: 0, truncated: false, fetchedAt: Date.now(),
      };
    }
    const missing = await verifyBranch(repo, repo.branch);
    if (missing) return missing;
    try {
      return await gitChangesSnapshot(
        async (args) => {
          const [subcommand, ...rest] = args;
          const result = await runGit(repo, subcommand, rest);
          return {
            code: result.code,
            stdout: result.stdout.toString('utf8'),
            stderr: result.stderr,
          };
        },
        {
          scope, expectedBranch: repo.branch,
          baseBranch: repo.defaultBranch,
        },
      );
    } catch (error) {
      return toolError(
        'GIT_FAILED',
        error instanceof Error ? error.message : 'git diff failed');
    }
  }

  async function listBoundChanges(
    userId: string, sessionId: string, scope: GitChangesScope,
  ): Promise<GitChangesSnapshot | CodeToolError> {
    const repo = await resolveBoundRepositoryForSession(userId, sessionId);
    if ('error' in repo) return repo;
    return boundChanges(repo, scope);
  }

  async function listDraftRepositoryChanges(
    userId: string, repositoryId: string,
    branch: string | undefined, scope: GitChangesScope,
  ): Promise<GitChangesSnapshot | CodeToolError> {
    const repo = await resolveRepositoryForUser(userId, repositoryId, branch);
    if ('error' in repo) return repo;
    return boundChanges(repo, scope);
  }

  /** 云端撤销：共享 checkout 无会话级改动可撤销，明示不可用。 */
  async function revertBoundChange(
    userId: string, sessionId: string,
  ): Promise<CodeToolError> {
    const repo = await resolveBoundRepositoryForSession(userId, sessionId);
    if ('error' in repo) return repo;
    return toolError(
      'REVERT_UNAVAILABLE',
      'Cloud repositories are shared and read-only; there is no session working tree to revert.');
  }

  return {
    tools: [readTool, grepTool, globTool, diffTool, editTool],
    listBoundFiles,
    readBoundFile,
    listDraftRepositoryFiles,
    readDraftRepositoryFile,
    searchBoundFiles,
    searchDraftRepositoryFiles,
    listBoundChanges,
    listDraftRepositoryChanges,
    revertBoundChange,
  };
}

export interface BoundFileEntry {
  name: string;
  path: string;
  kind: 'directory' | 'file';
  sizeBytes?: number;
}

export interface BoundFileListing {
  path: string;
  branch: string;
  repository: string;
  entries: BoundFileEntry[];
  truncated: boolean;
}

export interface BoundFileContent {
  path: string;
  branch: string;
  content: string;
  binary: boolean;
  sizeBytes: number;
  mtimeMs: number;
  truncated: boolean;
  dataUrl?: string;
  mediaType?: string;
}

export function createCodeReadTools(
  db: CodeReadDb,
  git: GitRunner = defaultGitRunner,
): Tool[] {
  return createCodeReadCore(db, git).tools;
}

/** 用户面只读面：会话绑定云端仓库的文件树/预览（A7）。 */
export function createBoundWorkspaceReader(
  db: CodeReadDb,
  git: GitRunner = defaultGitRunner,
) {
  const core = createCodeReadCore(db, git);
  return {
    listBoundFiles: core.listBoundFiles,
    readBoundFile: core.readBoundFile,
    listDraftRepositoryFiles: core.listDraftRepositoryFiles,
    readDraftRepositoryFile: core.readDraftRepositoryFile,
    searchBoundFiles: core.searchBoundFiles,
    searchDraftRepositoryFiles: core.searchDraftRepositoryFiles,
    listBoundChanges: core.listBoundChanges,
    listDraftRepositoryChanges: core.listDraftRepositoryChanges,
    revertBoundChange: core.revertBoundChange,
  };
}

/** glob → 路径匹配：`**` 跨目录、`*` 单段、`?` 单字符；无 `/` 时匹配 basename。 */
export function globMatcher(pattern: string): (path: string) => boolean {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 2;
        } else {
          source += '.*';
          i += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  const regex = new RegExp(`^${source}$`);
  const basenameOnly = !pattern.includes('/');
  return (path) =>
    regex.test(path) ||
    (basenameOnly && regex.test(path.split('/').at(-1) ?? path));
}

interface NumstatEntry {
  path: string;
  previousPath?: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

function parseNumstat(output: string): NumstatEntry[] {
  const tokens = output.split('\0');
  const entries: NumstatEntry[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const match = token.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
    if (!match) continue;
    const binary = match[1] === '-';
    const entry: NumstatEntry = {
      path: match[3],
      additions: binary ? 0 : Number(match[1]),
      deletions: binary ? 0 : Number(match[2]),
      binary,
    };
    if (!match[3]) {
      // rename：<add>\t<del>\t\0<old>\0<new>
      entry.previousPath = tokens[i + 1] ?? '';
      entry.path = tokens[i + 2] ?? '';
      i += 2;
    }
    entries.push(entry);
  }
  return entries;
}

function parseNameStatus(
  output: string,
): Map<string, { status: DiffFile['status']; previousPath?: string }> {
  const tokens = output.split('\0').filter(Boolean);
  const statuses = new Map<
    string,
    { status: DiffFile['status']; previousPath?: string }
  >();
  for (let i = 0; i < tokens.length; i += 1) {
    const code = tokens[i][0];
    if (code === 'R' || code === 'C') {
      const previousPath = tokens[i + 1];
      const path = tokens[i + 2];
      if (path) {
        statuses.set(path, {
          status: code === 'R' ? 'renamed' : 'added',
          previousPath,
        });
      }
      i += 2;
    } else {
      const path = tokens[i + 1];
      if (path) {
        statuses.set(path, {
          status:
            code === 'A'
              ? 'added'
              : code === 'D'
                ? 'deleted'
                : 'modified',
        });
      }
      i += 1;
    }
  }
  return statuses;
}

/** patch 文本 → 按新路径（deleted 时旧路径）索引的 hunks。 */
function parsePatchHunks(patch: string): Map<string, DiffHunk[]> {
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
        const path = line.slice(4).trim();
        if (path !== '/dev/null') oldPath = path.replace(/^a\//, '');
        continue;
      }
      if (line.startsWith('+++ ')) {
        const path = line.slice(4).trim();
        if (path !== '/dev/null') newPath = path.replace(/^b\//, '');
        continue;
      }
      const hunkHeader = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunkHeader) {
        oldLine = Number(hunkHeader[1]);
        newLine = Number(hunkHeader[2]);
        current = { header: line, lines: [] };
        hunks.push(current);
        continue;
      }
      if (!current) continue;
      const marker = line[0];
      if (marker === '+') {
        current.lines.push({
          lineNumber: newLine,
          newLineNumber: newLine,
          type: 'addition',
          content: line.slice(1),
        } satisfies DiffLine);
        newLine += 1;
      } else if (marker === '-') {
        current.lines.push({
          lineNumber: oldLine,
          oldLineNumber: oldLine,
          type: 'deletion',
          content: line.slice(1),
        } satisfies DiffLine);
        oldLine += 1;
      } else if (marker === ' ') {
        current.lines.push({
          lineNumber: newLine,
          oldLineNumber: oldLine,
          newLineNumber: newLine,
          type: 'context',
          content: line.slice(1),
        } satisfies DiffLine);
        oldLine += 1;
        newLine += 1;
      }
      // '\ No newline at end of file' 等行忽略。
    }
    const path = newPath ?? oldPath;
    if (path) byPath.set(path, hunks);
  }
  return byPath;
}

/** 单文件精确替换 → diff 卡文件行（3 行上下文，超限只给统计）。 */
export function buildProposalFile(
  path: string, before: string, after: string,
): DiffFile {
  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  let start = 0;
  while (start < oldLines.length && start < newLines.length
      && oldLines[start] === newLines[start]) start += 1;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start
      && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  const deletions = oldEnd - start;
  const additions = newEnd - start;
  const truncated = deletions + additions > CODE_DIFF_MAX_FILE_LINES;
  const file: DiffFile = {
    path,
    status: 'modified',
    additions,
    deletions,
    hunks: [],
    truncated,
  };
  if (truncated) return file;
  const contextBefore = Math.min(3, start);
  const contextAfter = Math.min(3, oldLines.length - oldEnd);
  const lines: DiffLine[] = [];
  for (let i = start - contextBefore; i < start; i += 1) {
    lines.push({ lineNumber: i + 1, oldLineNumber: i + 1, newLineNumber: i + 1, type: 'context', content: oldLines[i] });
  }
  for (let i = start; i < oldEnd; i += 1) {
    lines.push({ lineNumber: i + 1, oldLineNumber: i + 1, type: 'deletion', content: oldLines[i] });
  }
  for (let i = start; i < newEnd; i += 1) {
    lines.push({ lineNumber: i + 1, newLineNumber: i + 1, type: 'addition', content: newLines[i] });
  }
  for (let i = 0; i < contextAfter; i += 1) {
    lines.push({
      lineNumber: newEnd + i + 1,
      oldLineNumber: oldEnd + i + 1,
      newLineNumber: newEnd + i + 1, type: 'context',
      content: newLines[newEnd + i],
    });
  }
  file.hunks = [{
    header: `@@ -${start - contextBefore + 1},${contextBefore + deletions + contextAfter} +${start - contextBefore + 1},${contextBefore + additions + contextAfter} @@`,
    lines,
  }];
  return file;
}

export function buildDiffCard(input: {
  repositoryLabel: string;
  branch: string;
  baseRef: string;
  headRef: string;
  numstat: string;
  nameStatus: string;
  patch: string | null;
}): Omit<DiffCard, 'diffId'> {
  const stats = parseNumstat(input.numstat);
  const statuses = parseNameStatus(input.nameStatus);
  const hunksByPath =
    input.patch === null ? new Map<string, DiffHunk[]>() : parsePatchHunks(input.patch);

  let patchBytesUsed = 0;
  let truncated = input.patch === null && stats.length > 0;
  const files: DiffFile[] = stats.map((entry, index) => {
    const statusInfo = statuses.get(entry.path);
    const file: DiffFile = {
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
    };
    if (entry.binary) return file;

    const hunks = hunksByPath.get(entry.path) ?? [];
    const lineCount = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
    const byteCount = hunks.reduce(
      (sum, hunk) =>
        sum +
        hunk.lines.reduce(
          (inner, line) => inner + Buffer.byteLength(line.content, 'utf8') + 1,
          0,
        ),
      0,
    );
    const overLimit =
      index >= CODE_DIFF_MAX_FILES_WITH_HUNKS ||
      lineCount > CODE_DIFF_MAX_FILE_LINES ||
      patchBytesUsed + byteCount > CODE_DIFF_MAX_PATCH_BYTES ||
      (input.patch === null && lineCount === 0 && entry.additions + entry.deletions > 0);
    if (overLimit) {
      // 超限文件只给统计行（path/+n/−n），卡片明示已截断。
      file.truncated = true;
      truncated = true;
      return file;
    }
    patchBytesUsed += byteCount;
    file.hunks = hunks;
    return file;
  });

  return {
    repositoryLabel: input.repositoryLabel,
    branch: input.branch,
    baseRef: input.baseRef,
    headRef: input.headRef,
    files,
    totalAdditions: stats.reduce((sum, entry) => sum + entry.additions, 0),
    totalDeletions: stats.reduce((sum, entry) => sum + entry.deletions, 0),
    truncated,
  };
}
