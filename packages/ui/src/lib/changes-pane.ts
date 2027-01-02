import type {
  GitChangeFile, GitChangesSnapshot,
} from '@ocean/contracts';
import {
  diffCardFromToolResult,
  type DiffCardData, type DiffFile, type DiffLine,
} from './diff-card';

/**
 * Changes 页签纯逻辑：会话内 diff 卡（本会话范围）与 git 现场
 * 快照（Working tree / 分支范围，contracts git-changes）统一成
 * 同一文件行形态渲染。
 */

export interface ChangesCardEntry {
  /** Stable id within the session (tool call id). */
  id: string;
  card: DiffCardData;
  /** Local checkpoint for rewind, when the write tool recorded one. */
  checkpointId?: string;
}

export interface ChangesFileEntry {
  /** Aggregation key: the file path. */
  key: string;
  path: string;
  previousPath?: string;
  status: DiffFile['status'];
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
  /** Hunks from the most recent card touching this file. */
  file: DiffFile;
  /** How many cards in scope touched this file. */
  occurrences: number;
  /** Checkpoint of the most recent card touching this file. */
  checkpointId?: string;
}

export type ChangesScope = 'all' | string; // 'all' or a card entry id

export function changesScopeLabel(
  entry: ChangesCardEntry, index: number,
): string {
  const { card } = entry;
  if (card.baseRef && card.headRef) return `${card.baseRef} → ${card.headRef}`;
  const first = card.files[0]?.path;
  return first ? `#${index + 1} ${baseName(first)}` : `#${index + 1}`;
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function dirName(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index > 0 ? normalized.slice(0, index) : '';
}

/** Aggregate the files of the cards in scope, latest card wins per path. */
export function aggregateChangesFiles(
  entries: ChangesCardEntry[], scope: ChangesScope,
): ChangesFileEntry[] {
  const scoped = scope === 'all'
    ? entries
    : entries.filter((entry) => entry.id === scope);
  const byPath = new Map<string, ChangesFileEntry>();
  for (const entry of scoped) {
    for (const file of entry.card.files) {
      const existing = byPath.get(file.path);
      if (existing) {
        existing.additions += file.additions;
        existing.deletions += file.deletions;
        existing.occurrences += 1;
        existing.status = file.status;
        existing.previousPath = file.previousPath;
        existing.binary = file.binary === true;
        existing.truncated = file.truncated;
        existing.file = file;
        existing.checkpointId = entry.checkpointId;
      } else {
        byPath.set(file.path, {
          key: file.path,
          path: file.path,
          previousPath: file.previousPath,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          binary: file.binary === true,
          truncated: file.truncated,
          file,
          occurrences: 1,
          checkpointId: entry.checkpointId,
        });
      }
    }
  }
  return [...byPath.values()];
}

export const STATUS_LETTER: Record<DiffFile['status'], string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
};

export interface NumberedDiffLine {
  line: DiffLine;
  oldLine: number | null;
  newLine: number | null;
}

/**
 * Dual line numbers. Producers that know both sides fill
 * oldLineNumber/newLineNumber; older cards derive them from the
 * hunk header (@@ -a,b +c,d @@), falling back to the single
 * lineNumber on the side the line type belongs to.
 */
export function numberDiffLines(file: DiffFile): NumberedDiffLine[] {
  const numbered: NumberedDiffLine[] = [];
  for (const hunk of file.hunks) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(hunk.header);
    let oldCursor = header ? Number(header[1]) : null;
    let newCursor = header ? Number(header[2]) : null;
    for (const line of hunk.lines) {
      const oldLine = line.oldLineNumber
        ?? (line.type === 'addition' ? null : oldCursor ?? line.lineNumber);
      const newLine = line.newLineNumber
        ?? (line.type === 'deletion' ? null : newCursor ?? line.lineNumber);
      numbered.push({ line, oldLine, newLine });
      if (oldCursor !== null && line.type !== 'addition') oldCursor += 1;
      if (newCursor !== null && line.type !== 'deletion') newCursor += 1;
    }
  }
  return numbered;
}

const stripWhitespace = (text: string) => text.replace(/\s+/g, '');

/**
 * Hide-whitespace: drop +/- line pairs whose content differs only
 * in whitespace (paired in order within each run of deletions
 * followed by additions).
 */
export function hideWhitespaceOnlyLines(
  lines: NumberedDiffLine[],
): NumberedDiffLine[] {
  const kept: NumberedDiffLine[] = [];
  let index = 0;
  while (index < lines.length) {
    if (lines[index].line.type !== 'deletion') {
      kept.push(lines[index]);
      index += 1;
      continue;
    }
    const deletions: NumberedDiffLine[] = [];
    while (index < lines.length && lines[index].line.type === 'deletion') {
      deletions.push(lines[index]);
      index += 1;
    }
    const additions: NumberedDiffLine[] = [];
    while (index < lines.length && lines[index].line.type === 'addition') {
      additions.push(lines[index]);
      index += 1;
    }
    const pairedAdditions = new Set<number>();
    for (const deletion of deletions) {
      const match = additions.findIndex((addition, additionIndex) =>
        !pairedAdditions.has(additionIndex)
        && stripWhitespace(addition.line.content)
          === stripWhitespace(deletion.line.content));
      if (match >= 0) pairedAdditions.add(match);
      else kept.push(deletion);
    }
    additions.forEach((addition, additionIndex) => {
      if (!pairedAdditions.has(additionIndex)) kept.push(addition);
    });
  }
  return kept;
}

export interface SideBySideRow {
  left: NumberedDiffLine | null;
  right: NumberedDiffLine | null;
}

/** Pair deletions with following additions for side-by-side rendering. */
export function sideBySideRows(lines: NumberedDiffLine[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let index = 0;
  while (index < lines.length) {
    const current = lines[index];
    if (current.line.type === 'context') {
      rows.push({ left: current, right: current });
      index += 1;
      continue;
    }
    const deletions: NumberedDiffLine[] = [];
    while (index < lines.length && lines[index].line.type === 'deletion') {
      deletions.push(lines[index]);
      index += 1;
    }
    const additions: NumberedDiffLine[] = [];
    while (index < lines.length && lines[index].line.type === 'addition') {
      additions.push(lines[index]);
      index += 1;
    }
    const count = Math.max(deletions.length, additions.length);
    for (let offset = 0; offset < count; offset += 1) {
      rows.push({
        left: deletions[offset] ?? null,
        right: additions[offset] ?? null,
      });
    }
  }
  return rows;
}

/** Find-in-changes: keep files with a path or line-content match. */
export function fileMatchesQuery(entry: ChangesFileEntry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (entry.path.toLowerCase().includes(needle)) return true;
  return entry.file.hunks.some((hunk) => hunk.lines.some(
    (line) => line.content.toLowerCase().includes(needle)));
}

export function lineMatchesQuery(line: DiffLine, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle.length > 0 && line.content.toLowerCase().includes(needle);
}

/**
 * Path of a changed file relative to the bound workspace, for
 * opening it in the Files tab. Local write tools record absolute
 * paths; cloud cards already carry repository-relative paths.
 * Returns null when the file sits outside the workspace.
 */
export function workspaceRelativePath(
  path: string, workspacePath?: string,
): string | null {
  if (!path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(path)) return path;
  if (!workspacePath) return null;
  const normalizedPath = path.replace(/\\/g, '/');
  const normalizedWorkspace = workspacePath.replace(/\\/g, '/').replace(/\/$/, '');
  if (normalizedPath === normalizedWorkspace) return null;
  return normalizedPath.startsWith(`${normalizedWorkspace}/`)
    ? normalizedPath.slice(normalizedWorkspace.length + 1)
    : null;
}

interface MessagePartLike {
  type?: unknown;
  toolName?: unknown;
  toolCallId?: unknown;
  output?: unknown;
  result?: unknown;
}

interface MessageLike {
  id?: unknown;
  parts?: unknown;
  toolInvocations?: unknown;
}

function partEntries(
  messageId: string,
  parts: readonly MessagePartLike[],
): ChangesCardEntry[] {
  const entries: ChangesCardEntry[] = [];
  parts.forEach((part, index) => {
    if (!part || typeof part !== 'object') return;
    const type = typeof part.type === 'string' ? part.type : '';
    const isToolPart = type === 'tool-invocation' || type === 'dynamic-tool'
      || type.startsWith('tool-');
    if (!isToolPart && !part.toolName) return;
    const toolName = typeof part.toolName === 'string' && part.toolName
      ? part.toolName
      : type.replace(/^tool-/, '');
    const result = part.output ?? part.result;
    const card = diffCardFromToolResult(toolName, result);
    if (!card) return;
    const checkpointId = result && typeof result === 'object'
      && typeof (result as { checkpointId?: unknown }).checkpointId === 'string'
      ? (result as { checkpointId: string }).checkpointId
      : undefined;
    entries.push({
      id: typeof part.toolCallId === 'string' && part.toolCallId
        ? part.toolCallId
        : `${messageId}:${index}`,
      card,
      checkpointId,
    });
  });
  return entries;
}

/**
 * Diff cards recorded in the conversation itself, in message order.
 * This is the cloud source (code.diff / write-tool results ride the
 * message parts) and also covers local history, whose folded run
 * messages carry the same cards under the same tool call ids.
 * Duplicate tool call ids keep the first occurrence.
 */
export function diffCardEntriesFromMessages(
  messages: readonly MessageLike[],
): ChangesCardEntry[] {
  const seen = new Set<string>();
  const entries: ChangesCardEntry[] = [];
  messages.forEach((message, messageIndex) => {
    if (!message || typeof message !== 'object') return;
    const messageId = typeof message.id === 'string' && message.id
      ? message.id
      : `message-${messageIndex}`;
    const parts = [
      ...(Array.isArray(message.parts) ? message.parts : []),
      ...(Array.isArray(message.toolInvocations)
        ? message.toolInvocations : []),
    ] as MessagePartLike[];
    for (const entry of partEntries(messageId, parts)) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      entries.push(entry);
    }
  });
  return entries;
}

/**
 * One entry list for the Changes tab and every count derived from
 * it: message-recorded cards in conversation order, with live local
 * tool cards overlaid by tool call id (they carry the checkpoint)
 * and local cards not yet folded into a message appended.
 */
export function mergeChangesEntries(
  messageEntries: readonly ChangesCardEntry[],
  localEntries: readonly ChangesCardEntry[],
): ChangesCardEntry[] {
  const localById = new Map(localEntries.map((entry) => [entry.id, entry]));
  const merged = messageEntries.map((entry) => {
    const local = localById.get(entry.id);
    return local
      ? { ...entry, checkpointId: local.checkpointId ?? entry.checkpointId }
      : entry;
  });
  const known = new Set(merged.map((entry) => entry.id));
  for (const entry of localEntries) {
    if (!known.has(entry.id)) merged.push(entry);
  }
  return merged;
}

export interface ChangesTotals {
  /** Distinct files across every card in the session. */
  count: number;
  /** Line additions summed across every card, as the pane shows. */
  additions: number;
  deletions: number;
}

/**
 * The one count口径 behind the activity panel row, the workspace
 * entry/tab badges and the Changes pane header: aggregate the
 * all-session scope exactly like the pane does.
 */
export function changesTotals(
  entries: readonly ChangesCardEntry[],
): ChangesTotals {
  const files = aggregateChangesFiles([...entries], 'all');
  return {
    count: files.length,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}


/** Git 现场文件 → Changes 页签统一文件行（分组/类型/大小保留）。 */
export interface GitChangesFileEntry extends ChangesFileEntry {
  group: GitChangeFile['group'];
  kind: GitChangeFile['kind'];
  sizeBytes?: number;
}

export function gitSnapshotFiles(
  snapshot: GitChangesSnapshot | null | undefined,
): GitChangesFileEntry[] {
  if (!snapshot) return [];
  return snapshot.files.map((file) => ({
    key: `${file.group}:${file.path}`,
    path: file.path,
    previousPath: file.previousPath,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    binary: file.binary === true,
    truncated: file.truncated,
    file,
    occurrences: 1,
    group: file.group,
    kind: file.kind,
    sizeBytes: file.sizeBytes,
  }));
}

export function gitSnapshotTotals(
  snapshot: GitChangesSnapshot | null | undefined,
): ChangesTotals | null {
  if (!snapshot || !snapshot.git || snapshot.reason) return null;
  const paths = new Set(snapshot.files.map((file) => file.path));
  return {
    count: paths.size,
    additions: snapshot.files.reduce((sum, f) => sum + f.additions, 0),
    deletions: snapshot.files.reduce((sum, f) => sum + f.deletions, 0),
  };
}

/** 评论锚点：路径+行号+该行内容，内容变了即失效不静默错挂。 */
export interface ChangesComment {
  id: string;
  path: string;
  oldLine: number | null;
  newLine: number | null;
  lineContent: string;
  text: string;
  createdAt: number;
}

export function commentAnchorKey(comment: {
  path: string; oldLine: number | null; newLine: number | null;
  lineContent: string;
}): string {
  return [comment.path, comment.oldLine ?? '', comment.newLine ?? '',
    comment.lineContent].join('|');
}

export function loadChangesComments(
  storage: Pick<Storage, 'getItem'> | undefined,
  scopeKey: string,
): { comments: ChangesComment[]; draft: { key: string; text: string } | null } {
  try {
    const raw = storage?.getItem(`ocean.changes-comments.${scopeKey}`);
    if (!raw) return { comments: [], draft: null };
    const parsed = JSON.parse(raw) as {
      comments?: unknown; draft?: unknown;
    };
    const comments = Array.isArray(parsed.comments)
      ? parsed.comments.filter((item): item is ChangesComment =>
        Boolean(item) && typeof item === 'object'
        && typeof (item as ChangesComment).id === 'string'
        && typeof (item as ChangesComment).path === 'string'
        && typeof (item as ChangesComment).text === 'string'
        && typeof (item as ChangesComment).lineContent === 'string')
      : [];
    const draft = parsed.draft && typeof parsed.draft === 'object'
      && typeof (parsed.draft as { key?: unknown }).key === 'string'
      && typeof (parsed.draft as { text?: unknown }).text === 'string'
      ? parsed.draft as { key: string; text: string } : null;
    return { comments, draft };
  } catch {
    return { comments: [], draft: null };
  }
}

export function saveChangesComments(
  storage: Pick<Storage, 'setItem'> | undefined,
  scopeKey: string,
  state: {
    comments: ChangesComment[];
    draft: { key: string; text: string } | null;
  },
): void {
  try {
    storage?.setItem(
      `ocean.changes-comments.${scopeKey}`, JSON.stringify(state));
  } catch {
    // Storage unavailable: comments still hold in component state.
  }
}

/**
 * 轮询快照身份稳定化：内容未变的文件复用上一轮对象，
 * 全部未变时复用整个数组，卡片记忆化据此跳过重渲染；
 * 单文件变化只换该文件对象。比较以序列化内容为准。
 */
export function stabilizeChangesFiles<T extends ChangesFileEntry>(
  previous: readonly T[], next: readonly T[],
): readonly T[] {
  if (previous === next) return previous;
  const byKey = new Map(previous.map((file) => [file.key, file]));
  let identical = previous.length === next.length;
  const stabilized = next.map((file, index) => {
    const prior = byKey.get(file.key);
    if (prior && (prior === file
      || JSON.stringify(prior) === JSON.stringify(file))) {
      if (previous[index] !== prior) identical = false;
      return prior;
    }
    identical = false;
    return file;
  });
  return identical ? previous : stabilized;
}

/** 评论按锚点与按路径预建索引，渲染逐行查表不遍历全部评论。 */
export interface ChangesCommentIndex {
  byPath: Map<string, ChangesComment[]>;
  /** 每路径一份锚点索引，卡片只拿自己那份。 */
  anchorsByPath: Map<string, Map<string, ChangesComment[]>>;
}

export function indexChangesComments(
  comments: readonly ChangesComment[],
): ChangesCommentIndex {
  const byPath = new Map<string, ChangesComment[]>();
  const anchorsByPath = new Map<string, Map<string, ChangesComment[]>>();
  for (const comment of comments) {
    const pathed = byPath.get(comment.path);
    if (pathed) pathed.push(comment);
    else byPath.set(comment.path, [comment]);
    let anchors = anchorsByPath.get(comment.path);
    if (!anchors) {
      anchors = new Map();
      anchorsByPath.set(comment.path, anchors);
    }
    const anchor = commentAnchorKey(comment);
    const anchored = anchors.get(anchor);
    if (anchored) anchored.push(comment);
    else anchors.set(anchor, [comment]);
  }
  return { byPath, anchorsByPath };
}

const EMPTY_ANCHORS = new Map<string, ChangesComment[]>();

export function anchorsForPath(
  index: ChangesCommentIndex, path: string,
): Map<string, ChangesComment[]> {
  return index.anchorsByPath.get(path) ?? EMPTY_ANCHORS;
}

/**
 * 评论索引身份稳定化：某路径评论未变时复用其数组与锚点
 * Map，增删一处评论只重渲染该文件卡片，不击穿全部 memo。
 */
export function stabilizeCommentIndex(
  previous: ChangesCommentIndex, next: ChangesCommentIndex,
): ChangesCommentIndex {
  if (previous === next) return previous;
  const byPath = new Map<string, ChangesComment[]>();
  const anchorsByPath = new Map<string, Map<string, ChangesComment[]>>();
  for (const [path, comments] of next.byPath) {
    const prior = previous.byPath.get(path);
    if (prior && JSON.stringify(prior) === JSON.stringify(comments)) {
      byPath.set(path, prior);
      anchorsByPath.set(
        path, previous.anchorsByPath.get(path) ?? EMPTY_ANCHORS);
    } else {
      byPath.set(path, comments);
      anchorsByPath.set(
        path, next.anchorsByPath.get(path) ?? EMPTY_ANCHORS);
    }
  }
  return { byPath, anchorsByPath };
}

const EMPTY_COMMENTS: ChangesComment[] = [];

/** 单文件评论（无评论时共享空数组，保持引用稳定）。 */
export function commentsForPath(
  byPath: Map<string, ChangesComment[]>, path: string,
): ChangesComment[] {
  return byPath.get(path) ?? EMPTY_COMMENTS;
}

/**
 * 屏外卡片占位高度估算（content-visibility）：文件头约 37px，
 * diff 行高约 22px（leading-5 加行内边距），评论块每块约
 * 64px，另加边框与内边距。折叠只剩文件头；统计型卡片
 * （无逐行 diff）约 70px。
 */
export function estimateChangesCardHeight(options: {
  expanded: boolean;
  visibleLines: number;
  statsOnly?: boolean;
  hasLoadMore?: boolean;
  commentBlocks?: number;
}): number {
  if (!options.expanded) return 37;
  if (options.statsOnly) return 72;
  return 37 + 9 + options.visibleLines * 22
    + (options.commentBlocks ?? 0) * 64
    + (options.hasLoadMore ? 44 : 0);
}
