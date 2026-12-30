import type { DiffCardData, DiffFile, DiffLine } from './diff-card';

/**
 * Changes 页签纯逻辑。数据只有会话内的 diff 卡（本地写工具 /
 * 云端 code.diff 结果）；没有 working-tree 实时 git 数据，
 * 范围选择只列数据能支撑的范围：全部会话改动 / 单张卡。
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
