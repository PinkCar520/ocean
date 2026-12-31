import { z } from 'zod';
import { BUILTIN_TOOL_NAMES } from './tool-names.js';

/** Cross-process method profile for the restricted Desktop / Remote Workspace Host. */
export const workspaceHostMethodSchema = z.enum([
  BUILTIN_TOOL_NAMES.NotebookRead, BUILTIN_TOOL_NAMES.NotebookEdit, 'file_read', 'file_write', 'file_edit', 'file_patch', 'lsp', 'preview',
]);
export type WorkspaceHostMethod = z.infer<typeof workspaceHostMethodSchema>;

const localPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => !path.includes('\0'), 'Path must not contain a null byte');

const relativePathSchema = z
  .string()
  .max(4096)
  .refine((path) => !path.includes('\0'), 'Path must not contain a null byte')
  .refine(
    (path) =>
      !/^[\\/]/.test(path) &&
      !/^[a-z]:[\\/]/i.test(path) &&
      !path.split(/[\\/]/).includes('..'),
    'CWD must stay within its workspace root',
  );

export const workspaceRootSchema = z
  .object({
    id: z.string().uuid(),
    label: z.string().min(1).max(128),
    path: localPathSchema,
    role: z.enum(['primary', 'additional']),
    access: z.enum(['read_only', 'read_write']),
  })
  .strict();

export type WorkspaceRoot = z.infer<typeof workspaceRootSchema>;

const workspaceConfigurationBaseSchema = z
  .object({
    name: z.string().trim().min(1).max(128),
    hostId: z.string().uuid(),
    platform: z.enum(['darwin', 'win32', 'linux']),
    roots: z.array(workspaceRootSchema).min(1).max(32),
    cwd: z
      .object({
        rootId: z.string().uuid(),
        relativePath: relativePathSchema,
      })
      .strict(),
    worktree: z
      .object({
        enabled: z.boolean(),
        rootId: z.string().uuid().optional(),
      })
      .strict(),
  })
  .strict();

type WorkspaceConfigurationShape = z.infer<
  typeof workspaceConfigurationBaseSchema
>;

function validateWorkspaceConfiguration(
  configuration: WorkspaceConfigurationShape,
  context: z.RefinementCtx,
): void {
  const rootIds = new Set<string>();
  let primaryCount = 0;

  configuration.roots.forEach((root, index) => {
    if (rootIds.has(root.id)) {
      context.addIssue({
        code: 'custom',
        message: `Duplicate workspace root id: ${root.id}`,
        path: ['roots', index, 'id'],
      });
    }
    rootIds.add(root.id);
    if (root.role === 'primary') primaryCount += 1;
    const isAbsolute =
      configuration.platform === 'win32'
        ? /^[a-z]:[\\/]/i.test(root.path) ||
          /^\\\\[^\\]+\\[^\\]+/.test(root.path)
        : root.path.startsWith('/');
    if (!isAbsolute) {
      context.addIssue({
        code: 'custom',
        message: `Workspace root path must be absolute for ${configuration.platform}`,
        path: ['roots', index, 'path'],
      });
    }
  });

  if (primaryCount !== 1) {
    context.addIssue({
      code: 'custom',
      message: 'A workspace must have exactly one primary root',
      path: ['roots'],
    });
  }

  if (!rootIds.has(configuration.cwd.rootId)) {
    context.addIssue({
      code: 'custom',
      message: 'CWD must reference a workspace root',
      path: ['cwd', 'rootId'],
    });
  }

  if (configuration.worktree.enabled) {
    const primaryRoot = configuration.roots.find(
      (root) => root.role === 'primary',
    );
    if (!primaryRoot || configuration.worktree.rootId !== primaryRoot.id) {
      context.addIssue({
        code: 'custom',
        message: 'A worktree may only be enabled for the primary root',
        path: ['worktree', 'rootId'],
      });
    } else if (primaryRoot.access !== 'read_write') {
      context.addIssue({
        code: 'custom',
        message: 'A Worktree requires write access to the primary root',
        path: ['roots'],
      });
    }
  } else if (configuration.worktree.rootId !== undefined) {
    context.addIssue({
      code: 'custom',
      message: 'A disabled worktree must not specify a root',
      path: ['worktree', 'rootId'],
    });
  }
}

export const workspaceConfigurationSchema =
  workspaceConfigurationBaseSchema.superRefine(validateWorkspaceConfiguration);

export type WorkspaceConfiguration = z.infer<
  typeof workspaceConfigurationSchema
>;

export const workspaceRecordSchema = workspaceConfigurationBaseSchema
  .extend({
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    status: z.enum(['active', 'archived']),
  })
  .strip()
  .superRefine(validateWorkspaceConfiguration);

export type WorkspaceRecord = z.infer<typeof workspaceRecordSchema>;

export const workspaceSnapshotSchema = workspaceConfigurationBaseSchema
  .extend({
    schemaVersion: z.literal(1),
    workspaceId: z.string().uuid(),
    workspaceRevision: z.number().int().positive(),
  })
  .strict()
  .superRefine(validateWorkspaceConfiguration);

export type WorkspaceSnapshot = z.infer<typeof workspaceSnapshotSchema>;

/**
 * 2.1 workspace 绑定：会话绑定的代码上下文。
 * local → Workspace（workspaceId），cloud → CodeRepository（repositoryId）。
 * 目标被删（FK SetNull）后绑定残留为 stale：无目标 id、无 label，
 * 工具加载按未绑定处理，用户解绑/换仓清除。
 */
export const workspaceBindingBranchSchema = z
  .string()
  .regex(/^[A-Za-z0-9._/-]{1,255}$/, 'Invalid branch name')
  .refine((branch) => !branch.includes('..'), 'Branch must not contain ..')
  .refine(
    (branch) => !branch.startsWith('/') && !branch.startsWith('-'),
    'Branch must not start with / or -',
  );

export type WorkspaceBindingBranch = z.infer<
  typeof workspaceBindingBranchSchema
>;

const workspaceBindingBaseShape = {
  branch: workspaceBindingBranchSchema,
  boundAt: z.string().datetime({ offset: true }),
  // 展示名（仓库名 / Workspace 名）；stale 时缺省。
  label: z.string().min(1).max(256).optional(),
  // local 分支由 host 上报核实结果；cloud 仅默认分支为 true。
  branchVerified: z.boolean().optional(),
  stale: z.boolean().optional(),
};

function validateWorkspaceBindingTarget(
  binding: { stale?: boolean; label?: string },
  targetId: string | undefined,
  context: z.RefinementCtx,
): void {
  if (binding.stale === true) {
    if (targetId !== undefined) {
      context.addIssue({
        code: 'custom',
        message: 'A stale binding must not carry a target id',
      });
    }
    return;
  }
  if (targetId === undefined) {
    context.addIssue({
      code: 'custom',
      message: 'A binding must carry its target id unless stale',
    });
  }
  if (binding.label === undefined) {
    context.addIssue({
      code: 'custom',
      message: 'A binding must carry a label unless stale',
    });
  }
}

export const workspaceBindingSchema = z.discriminatedUnion('environment', [
  z
    .object({
      environment: z.literal('local'),
      workspaceId: z.string().min(1).max(200).optional(),
      ...workspaceBindingBaseShape,
    })
    .strict()
    .superRefine((binding, context) =>
      validateWorkspaceBindingTarget(binding, binding.workspaceId, context),
    ),
  z
    .object({
      environment: z.literal('cloud'),
      repositoryId: z.string().min(1).max(200).optional(),
      ...workspaceBindingBaseShape,
    })
    .strict()
    .superRefine((binding, context) =>
      validateWorkspaceBindingTarget(binding, binding.repositoryId, context),
    ),
]);

export type WorkspaceBinding = z.infer<typeof workspaceBindingSchema>;
export type WorkspaceBindingEnvironment = WorkspaceBinding['environment'];

/** PUT /api/sessions/:id/workspace-binding 请求体（整体替换，幂等）。 */
export const workspaceBindingRequestSchema = z.discriminatedUnion(
  'environment',
  [
    z
      .object({
        environment: z.literal('local'),
        workspaceId: z.string().min(1).max(200),
        branch: workspaceBindingBranchSchema.optional(),
        // host 已核实 branch 为工作区真实分支时上报 true；缺省未核实。
        branchVerified: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        environment: z.literal('cloud'),
        repositoryId: z.string().min(1).max(200),
        branch: workspaceBindingBranchSchema.optional(),
      })
      .strict(),
  ],
);

export type WorkspaceBindingRequest = z.infer<
  typeof workspaceBindingRequestSchema
>;
