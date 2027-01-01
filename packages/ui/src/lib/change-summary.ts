import { diffCardFromToolResult } from './diff-card';

export interface ChangedFile {
  path: string;
  additions: number;
  deletions: number;
}

export interface TurnChangeSummary {
  files: ChangedFile[];
  totalAdditions: number;
  totalDeletions: number;
}

/**
 * Files one turn changed, read from the diff cards its tool calls carry.
 * One row per path: a file touched twice in the same turn stays one entry
 * with the summed delta, so the end-of-turn list matches what the user sees
 * in the changed-file pane instead of repeating the same file.
 */
export function summarizeTurnChanges(parts: readonly any[]): TurnChangeSummary {
  const byPath = new Map<string, ChangedFile>();
  for (const part of parts ?? []) {
    const name = String(
      part?.toolName ?? part?.type?.replace(/^tool-/, '') ?? '');
    const card = diffCardFromToolResult(name, part?.output ?? part?.result);
    if (!card) continue;
    for (const file of card.files) {
      const existing = byPath.get(file.path);
      if (existing) {
        existing.additions += file.additions;
        existing.deletions += file.deletions;
      } else {
        byPath.set(file.path, {
          path: file.path,
          additions: file.additions,
          deletions: file.deletions,
        });
      }
    }
  }
  const files = [...byPath.values()];
  return {
    files,
    totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
    totalDeletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}
