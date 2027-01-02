import {
  applyLocalTitleOverlay,
  type LocalSessionSearchHit,
  type LocalSessionSummary,
  type LocalUnreadableFile,
} from './local-session';
import type { ConversationSummary } from './useConversations';

/**
 * Session reliability merge rules (docs/specs/session-reliability.md): the server row
 * wins for a shared id, a local-only session joins the same list,
 * archived rows split out of the main list, and search hits merge
 * server + local by id with snippets. Pure logic; the hook owns
 * fetching and failure state.
 */

export interface ConversationSearchHit extends ConversationSummary {
  snippet: string;
  matchIn: 'title' | 'body';
}

function localRow(summary: LocalSessionSummary): ConversationSummary {
  return {
    id: summary.id,
    title: summary.title,
    channel: 'local',
    status: summary.archivedAt ? 'archived' : 'active',
    workspacePath: summary.workspacePath,
    messageCount: summary.messageCount,
    updatedAt: summary.updatedAt,
    createdAt: summary.createdAt,
    pinned: summary.pinned,
    executionEnvironment: 'local',
    source: 'local',
    archivedAt: summary.archivedAt,
  };
}

const byUpdatedDesc = (
  a: ConversationSummary,
  b: ConversationSummary,
): number =>
  b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

const DEFAULT_SESSION_TITLES = new Set(['New Chat', '新对话', 'New session']);

/**
 * Merge server rows (active + archived) with the local scan.
 * The server row wins a shared id (§3) — with one title
 * exception, so the sidebar, the header and the document title
 * all read the same merged title: while the server title is
 * still the default and the session executes locally, the
 * local auto title (first-message overlay) or the stored local
 * file title names the row. A manual rename (non-default
 * server title) always wins over both.
 */
export function mergeConversationLists(
  serverRows: readonly ConversationSummary[],
  localRows: readonly LocalSessionSummary[],
  localTitles: Record<string, string> = {},
): { active: ConversationSummary[]; archived: ConversationSummary[] } {
  const serverIds = new Set(serverRows.map((row) => row.id));
  // Stored local file titles first, first-message overlay on
  // top; applyLocalTitleOverlay holds the one replacement rule.
  const titles: Record<string, string> = {};
  for (const row of localRows) {
    if (!DEFAULT_SESSION_TITLES.has(row.title)) titles[row.id] = row.title;
  }
  Object.assign(titles, localTitles);
  const merged = [
    ...applyLocalTitleOverlay(serverRows, titles)
      .map((row) => ({ ...row, source: 'server' as const })),
    ...localRows
      .filter((row) => !serverIds.has(row.id))
      .map(localRow),
  ].sort(byUpdatedDesc);
  return {
    active: merged.filter((row) => row.status !== 'archived'),
    archived: merged.filter((row) => row.status === 'archived'),
  };
}

/** Merge search hits by id; the server hit wins a shared id.
 * Truncation on either side, or at the merge cap, marks the
 * result incomplete instead of presenting a partial set as full. */
export function mergeSearchHits(
  serverHits: readonly ConversationSearchHit[],
  localHits: readonly LocalSessionSearchHit[],
  sidesTruncated = false,
): { hits: ConversationSearchHit[]; truncated: boolean } {
  const serverIds = new Set(serverHits.map((hit) => hit.id));
  const merged: ConversationSearchHit[] = [
    ...serverHits.map((hit) => ({ ...hit, source: 'server' as const })),
    ...localHits
      .filter((hit) => !serverIds.has(hit.id))
      .map((hit) => ({
        ...localRow(hit),
        snippet: hit.snippet,
        matchIn: hit.matchIn,
      })),
  ];
  merged.sort(byUpdatedDesc);
  return {
    hits: merged.slice(0, 50),
    truncated: sidesTruncated || merged.length > 50,
  };
}

/** Drop deleted ids from a held search result (AllChats delete
 * refresh): the list refresh alone never rewrites search hits. */
export function pruneSearchHits<T extends { id: string }>(
  hits: readonly T[],
  deletedIds: ReadonlySet<string>,
): T[] {
  return hits.filter((hit) => !deletedIds.has(hit.id));
}

/** Node/folder late-arrival self-heal (docs/specs/session-reliability.md): re-read history
 * only when nothing is shown and no turn is running, so a late
 * node never overwrites displayed or in-flight messages. */
export function shouldSelfHealHistory(input: {
  sessionId: string | null;
  historyLoadedFor: string | null;
  historyTurnCount: number;
  historyError: boolean;
  turnMessageCount: number;
  running: boolean;
}): boolean {
  return Boolean(input.sessionId)
    && input.historyLoadedFor === input.sessionId
    && !input.running
    && input.turnMessageCount === 0
    && (input.historyError || input.historyTurnCount === 0);
}

/** Source gate for server session reads (docs/specs/session-reliability.md §6):
 * 'fetch' only when a server row proves the session exists
 * server-side, or a completed local scan proves it is not
 * local-only (Web has no local scan and fetches as before).
 * 'local' means local-only: never call the server session API.
 * 'wait' means the source is not known yet (scan pending or
 * failed); guessing cloud here is what turned a local CLI
 * session into messages/usage/session 404s. */
export type CloudSessionGate = 'fetch' | 'local' | 'wait';

export function cloudSessionGate(input: {
  hasServerRow: boolean;
  hasLocalRow: boolean;
  /** 'absent' = no local bridge (Web); 'ok' = scan completed. */
  localScan: 'absent' | 'pending' | 'ok' | 'failed';
}): CloudSessionGate {
  if (input.hasServerRow) return 'fetch';
  if (input.hasLocalRow) return 'local';
  if (input.localScan === 'absent' || input.localScan === 'ok') {
    return 'fetch';
  }
  return 'wait';
}

export interface RemovedRow {
  index: number;
  row: ConversationSummary;
}

/** Optimistic removal that remembers original positions. */
export function removeRows(
  rows: readonly ConversationSummary[],
  ids: ReadonlySet<string>,
): { next: ConversationSummary[]; removed: RemovedRow[] } {
  const next: ConversationSummary[] = [];
  const removed: RemovedRow[] = [];
  rows.forEach((row, index) => {
    if (ids.has(row.id)) removed.push({ index, row });
    else next.push(row);
  });
  return { next, removed };
}

/** Roll failed deletions back to their original positions; rows
 * already back (or never removed) are not duplicated. */
export function rollbackRows(
  rows: readonly ConversationSummary[],
  removed: readonly RemovedRow[],
  failedIds: ReadonlySet<string>,
): ConversationSummary[] {
  const present = new Set(rows.map((row) => row.id));
  const next = [...rows];
  const restoring = removed
    .filter(({ row }) => failedIds.has(row.id) && !present.has(row.id))
    .sort((a, b) => a.index - b.index);
  for (const { index, row } of restoring) {
    next.splice(Math.min(index, next.length), 0, row);
  }
  return next;
}

/** Which sides of a dual write failed, for the banner (docs/specs/session-reliability.md). */
export type FailedSide = 'server' | 'local';

export interface SessionActionError {
  kind: 'archive' | 'restore' | 'delete' | 'export' | 'rename' | 'pin'
    | 'project';
  failedSides: FailedSide[];
}

export interface SessionListError {
  serverFailed: boolean;
  localFailed: boolean;
  localUnreadableCount: number;
  /** Corrupt side-chat/subagent files, counted apart from main. */
  sideUnreadableCount: number;
  /** Each unreadable file with its reason (§2): named for manual
   *  handling, never presented as retryable. */
  unreadableFiles: LocalUnreadableFile[];
}

/** Download one exported Markdown file; empty content is a failure,
 * never a file that pretends the export worked. */
export function downloadMarkdownExport(input: {
  filename: string;
  markdown: string;
}): void {
  if (!input.markdown.trim()) {
    throw new Error('Export returned no content.');
  }
  const blob = new Blob([input.markdown], {
    type: 'text/markdown;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = input.filename || 'session.md';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}
