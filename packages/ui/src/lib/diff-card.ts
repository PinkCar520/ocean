import {
  diffCardSchema,
  type DiffCard as DiffCardData,
  type DiffFile,
  type DiffHunk,
  type DiffLine,
} from '@ocean/contracts';

export type { DiffCardData, DiffFile, DiffHunk, DiffLine };

/**
 * Diff 卡片纯逻辑：工具结果 → 卡片数据映射与截断判定。
 * 数据来源是工具结果本身（cloud 的 code.diff 结果即卡片数据；
 * local 写工具结果带 diff 字段），不做 git 实时计算。
 */

/** 单文件展开渲染上限，超出用「继续加载」逐段放行。 */
export const DIFF_CARD_FILE_LINE_LIMIT = 500;

export type DiffReviewDecision = 'approved' | 'rejected';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return asRecord(parsed);
    } catch {
      return null;
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function parseCard(value: unknown): DiffCardData | null {
  const parsed = diffCardSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * 工具结果 → 卡片数据。code.diff 的结果本身就是卡片数据；
 * 其他工具（NotebookEdit 等）结果带 diff 字段时取该字段。
 * 结构不合契约时返回 null，渲染处回落既有工具展示。
 */
export function diffCardFromToolResult(
  toolName: string,
  result: unknown,
): DiffCardData | null {
  const record = asRecord(result);
  if (!record) return null;
  // 流内工具名可能带 tool- 前缀或下划线形态，归一后判定。
  const normalized = toolName.replace(/^tool-/, '').replace(/_/g, '.');
  if (normalized === 'code.diff' || normalized === 'code.edit') {
    return parseCard(record);
  }
  if ('diff' in record) return parseCard(record.diff);
  return null;
}

/** 有已落库的 CodeDiff id 才能挂审阅记录；无 id 只展示。 */
export function canReviewDiff(card: DiffCardData): boolean {
  return typeof card.diffId === 'string' && card.diffId.length > 0;
}

export function diffReviewPath(diffId: string): string {
  return `/api/code/diffs/${encodeURIComponent(diffId)}/reviews`;
}

export function diffFileLineCount(file: DiffFile): number {
  return file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
}

/** 文件是否只给统计行（工具层截断或二进制），展开也无 hunk 内容。 */
export function isStatsOnlyFile(file: DiffFile): boolean {
  return file.binary === true || (file.truncated && file.hunks.length === 0);
}

/** 卡片是否含被截断内容（卡片级或任一文件级）。 */
export function isDiffCardTruncated(card: DiffCardData): boolean {
  return card.truncated || card.files.some((file) => file.truncated);
}

/**
 * 按行数上限截取 hunks（跨 hunk 累计），供单文件展开渲染；
 * remaining 为未放行的行数，大于零时展示「继续加载」。
 */
export function visibleDiffHunks(
  file: DiffFile,
  lineLimit: number,
): { hunks: DiffHunk[]; remaining: number } {
  const total = diffFileLineCount(file);
  if (total <= lineLimit) return { hunks: file.hunks, remaining: 0 };
  const hunks: DiffHunk[] = [];
  let budget = lineLimit;
  for (const hunk of file.hunks) {
    if (budget <= 0) break;
    if (hunk.lines.length <= budget) {
      hunks.push(hunk);
      budget -= hunk.lines.length;
    } else {
      hunks.push({ header: hunk.header, lines: hunk.lines.slice(0, budget) });
      budget = 0;
    }
  }
  return { hunks, remaining: total - lineLimit };
}

/** hunks 拍平为 DiffViewer 的行输入，hunk 头作为上下文行保留。 */
export function flattenDiffHunks(hunks: DiffHunk[]): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const hunk of hunks) {
    if (hunk.header) {
      lines.push({ lineNumber: 0, type: 'context', content: hunk.header });
    }
    lines.push(...hunk.lines);
  }
  return lines;
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  json: 'json',
  ipynb: 'json',
  md: 'markdown',
  py: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  css: 'css',
  html: 'html',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  sh: 'bash',
  sql: 'sql',
};

export function diffLanguageForPath(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  return LANGUAGE_BY_EXTENSION[extension] ?? 'text';
}
