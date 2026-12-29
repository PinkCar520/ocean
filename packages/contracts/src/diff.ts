import { z } from 'zod';

/**
 * Diff 卡片数据契约：工具结果即卡片数据源（cloud 的 code.diff 产出，
 * local 写工具结果的 diff 字段同构）。DiffLine 与 UI DiffViewer 的
 * 既有类型同构，UI 类型从此处引，避免两处定义漂移。
 */

export const diffLineSchema = z
  .object({
    lineNumber: z.number().int().min(0),
    // 双行号：知道两侧行号的生产者填写（云端 patch 解析、本地
    // structured diff）；缺省时 UI 按 hunk 头推导。
    oldLineNumber: z.number().int().min(0).optional(),
    newLineNumber: z.number().int().min(0).optional(),
    type: z.enum(['context', 'addition', 'deletion']),
    content: z.string().max(100_000),
  })
  .strict();

export type DiffLine = z.infer<typeof diffLineSchema>;

export const diffHunkSchema = z
  .object({
    header: z.string().max(1_000),
    lines: z.array(diffLineSchema).max(10_000),
  })
  .strict();

export type DiffHunk = z.infer<typeof diffHunkSchema>;

export const diffFileStatusSchema = z.enum([
  'added',
  'modified',
  'deleted',
  'renamed',
]);

export type DiffFileStatus = z.infer<typeof diffFileStatusSchema>;

export const diffFileSchema = z
  .object({
    path: z.string().min(1).max(4_096),
    // renamed 时的旧路径。
    previousPath: z.string().min(1).max(4_096).optional(),
    status: diffFileStatusSchema,
    additions: z.number().int().min(0),
    deletions: z.number().int().min(0),
    hunks: z.array(diffHunkSchema).max(1_000),
    // 超限（patch 总量/单文件行数/文件数）时只给统计行，hunks 为空。
    truncated: z.boolean(),
    // 二进制文件只给统计行：hunks 空且 binary 为 true。
    binary: z.boolean().optional(),
  })
  .strict();

export type DiffFile = z.infer<typeof diffFileSchema>;

export const diffCardSchema = z
  .object({
    // 已落库的 CodeDiff 记录 id；有 id 才能挂审阅（批准/驳回），
    // local 工具结果无记录时缺省，卡片只展示。
    diffId: z.string().min(1).max(200).optional(),
    repositoryLabel: z.string().min(1).max(256).optional(),
    branch: z.string().min(1).max(255).optional(),
    baseRef: z.string().min(1).max(255).optional(),
    headRef: z.string().min(1).max(255).optional(),
    files: z.array(diffFileSchema).max(10_000),
    totalAdditions: z.number().int().min(0),
    totalDeletions: z.number().int().min(0),
    truncated: z.boolean(),
    // 编号 7 code.edit 提案：尚未应用到仓库，卡片必须明示。
    proposal: z.boolean().optional(),
  })
  .strict();

export type DiffCard = z.infer<typeof diffCardSchema>;
