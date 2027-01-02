import type { Compaction, TokenUsageSnapshot } from '../llm/compaction.js';
import * as fs from 'node:fs/promises';
import { constants as fsConstants, lstatSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { resolveResumeSession, resumableSessions, currentGitBranch } from './resumeSessions.js';
import { advanceMessageChain, assertMessageChain, type MessageChain } from './messageChain.js';
import { hydrateSessionTranscript, recordTranscript, type TranscriptPointer } from './sessionTranscript.js';
import { isValidCompaction, isValidSessionMemory, type CompactBoundary } from './compactBoundary.js';
import { journalOrigin, recoverOrphanedParallelToolResults, type TerminalJournal } from './recoveryProjection.js';
import { atomicWriteFile, acquireProcessLock } from './file-system.js';
import { todoSnapshotSchema, type TodoSnapshot } from '@ocean/contracts';

/** One todo system: contracts snapshot + legacy planning restriction. */
export interface SessionTodoState {
  revision: number;
  mode: 'auto' | 'plan';
  todo: TodoSnapshot | null;
}
import { maybePersistLargeToolResult, toolResultResourceForPath, projectSettledToolBatches } from './permissions/toolResultStorage.js';
import { getSessionMemoryPath, persistSessionMemory, sessionMemoryResourceForPath } from './permissions/sessionMemory.js';
import { PlanFile } from './permissions/planFile.js';
import { bindSessionPermissionState, readDurablePlanning } from '@ocean/local-tools/utils/permissions/sessionContext.js';

const SESSION_VERSION = 1;
const MAX_SESSION_BYTES = 20 * 1024 * 1024;

export interface CoreFinalTextReceipt {
  version: 1;
  runId: string;
  runtimeRevision: number;
  messageIndex: number;
  transcriptDigest: string;
  checks: readonly string[];
}
type CoreFinalWrite = {
  runId: string; runtimeRevision: number; checks: readonly string[];
  previous: readonly ModelMessage[];
};
export type CoreStopFeedbackReceipt = Omit<CoreFinalTextReceipt, 'checks'>;
type CoreStopFeedbackWrite = Omit<CoreFinalWrite, 'checks'>;
const transcriptDigest = (messages: readonly ModelMessage[]) =>
  createHash('sha256').update(JSON.stringify(messages)).digest('hex');

/** Final/Stop assistant messages contain visible text and optionally opaque
 * provider reasoning. Tool calls, results and other content are not final
 * replies. Keep the exact full message under the existing transcript digest. */
export function coreReplyText(message: ModelMessage | undefined): string | undefined {
  if (message?.role !== 'assistant') return undefined;
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return undefined;
  let text = '', hasText = false;
  for (const part of message.content) {
    if (!part || (part.type !== 'text' && part.type !== 'reasoning') || typeof part.text !== 'string') return undefined;
    if (part.type === 'text') { hasText = true; text += part.text; }
  }
  return hasText ? text : undefined;
}

export function readCoreFinalText(session: StoredSession, runId: string):
  { text: string; receipt: CoreFinalTextReceipt } | undefined {
  const receipt = session.coreTurn?.finalText;
  if (receipt === undefined) return;
  const invalid = () => new Error('Saved Core final reply receipt is inconsistent; manual recovery is required.');
  if (!receipt || receipt.version !== 1 || receipt.runId !== runId || session.coreTurn?.runId !== runId ||
      !Number.isSafeInteger(receipt.runtimeRevision) || receipt.runtimeRevision < 1 ||
      !Number.isSafeInteger(receipt.messageIndex) || receipt.messageIndex !== session.messages.length - 1 ||
      receipt.messageIndex <= (session.coreTurn.promptIndex ?? -1) ||
      receipt.transcriptDigest !== transcriptDigest(session.messages) ||
      !Array.isArray(receipt.checks) || !receipt.checks.length ||
      receipt.checks.some(check => typeof check !== 'string' || !check.trim()))
    throw invalid();
  const item = session.messages[receipt.messageIndex];
  const text = coreReplyText(item);
  if (text === undefined) throw invalid();
  return { text, receipt };
}

export function readCoreStopFeedback(session: StoredSession, runId: string, requireTail: boolean):
  CoreStopFeedbackReceipt | undefined {
  const receipt = session.coreTurn?.stopFeedback;
  if (receipt === undefined) return;
  const invalid = () => new Error('Saved Core Stop feedback receipt is inconsistent; manual recovery is required.');
  if (!receipt || receipt.version !== 1 || receipt.runId !== runId || session.coreTurn?.runId !== runId ||
      !Number.isSafeInteger(receipt.runtimeRevision) || receipt.runtimeRevision < 1 ||
      !Number.isSafeInteger(receipt.messageIndex) || receipt.messageIndex <= (session.coreTurn.promptIndex ?? -1) ||
      receipt.messageIndex > session.messages.length - 2 ||
      (requireTail && receipt.messageIndex !== session.messages.length - 2) ||
      coreReplyText(session.messages[receipt.messageIndex]) === undefined ||
      session.messages[receipt.messageIndex + 1]?.role !== 'user' ||
      receipt.transcriptDigest !== transcriptDigest(session.messages.slice(0, receipt.messageIndex + 2)))
    throw invalid();
  return receipt;
}

export interface StoredSession {
  version: 1;
  revision?: number;
  id: string;
  workspace: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ModelMessage[];
  /** Stable identity for durable messages, outside the provider message schema. */
  messageChain?: MessageChain;
  /** Committed JSONL boundary; messages are hydrated on load. */
  transcript?: TranscriptPointer;
  coreTurn?: { runId: string; restrictedPlanning?: boolean; ownerPid?: number; promptIndex?: number; promptCount?: number; finalText?: CoreFinalTextReceipt; stopFeedback?: CoreStopFeedbackReceipt };
  subagent?: { ownerPid?: number; updatedAt?: string; parentSessionId: string; toolCallId: string; agent: string; inputDigest: string; status: 'prepared' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'; result?: unknown; error?: string };
  plan?: SessionTodoState;
  /** Private document generation; /clear rotates identity without deleting history files. */
  planGeneration?: string;
  compaction?: Compaction;
  /** Validated proactive summary candidate; not an active transcript boundary. */
  sessionMemory?: Compaction;
  /** Hydrated JSONL boundary, separate from provider message history. */
  compactBoundary?: CompactBoundary;
  /** Provider-reported context size for the saved transcript. */
  usage?: TokenUsageSnapshot;
  worktree?: { path: string; branch: string; runId?: string; createdBy?: 'EnterWorktree'; originalHead?: string };
  /**
   * CLI session sync opt-in (2.7). Absent means off: the session is never
   * reported to the Gateway and stays invisible in the unified list.
   * Only an explicit per-session enable (`/sync on` or
   * `ocean sessions sync on <id>`) sets enabled=true; disabling removes
   * Gateway visibility and deletes the synced copy there.
   */
  sync?: {
    enabled: boolean;
    spaceId?: string;
    gatewaySessionId?: string;
    lastSyncedAt?: string;
  };
  gitBranch?: string;
  tag?: string;
  /** False only for a Desktop session first saved with no bound
   *  folder: `workspace` then records the host default root for
   *  identity, but must not be shown as a bound folder (docs/specs/session-reliability.md).
   *  Absent means bound (CLI sessions run in their workspace). */
  workspaceBound?: boolean;
  /** Sidebar pin for a local-only session (docs/specs/session-reliability.md); server rows pin
   *  on the server row instead. */
  pinned?: boolean;
  /** Archive stamp (docs/specs/session-reliability.md); absent/null = active. Archived
   *  sessions leave the main list and stay restorable. */
  archivedAt?: string | null;
  /**
   * Side chat ownership (docs/specs/workspace-panels.md): present only on a side
   * chat session, pointing at its main session. Side chats are
   * independent persisted sessions: they never enter the resume
   * catalog, cannot be forked/renamed/tagged/synced as root
   * sessions, and are listed/deleted only through their parent.
   */
  sideChat?: {
    parentSessionId: string;
    /** Extra folders added in the side chat; restored on reopen. */
    additionalDirectories?: string[];
  };
  /** Composer skill pick per stored message index (null = none),
   *  parallel to `messages`: edit/retry after a reload resends
   *  with the original skill, main and side chat alike. Absent
   *  on sessions saved before picks were recorded. */
  turnSkills?: Array<string | null>;
}

/** Local main-session summary for the Desktop sidebar merge (docs/specs/session-reliability.md). */
export interface LocalSessionSummary {
  id: string;
  title: string;
  /** Stored workspace; null when the session was never folder-bound. */
  workspacePath: string | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  pinned: boolean;
  archivedAt: string | null;
}

/** Sidebar scan result: readable rows plus how many session files
 *  could not be read, so a partial list is never shown as complete.
 *  Counts split main vs child (side chat / subagent): a corrupt
 *  child file must not inflate the main list's unreadable count,
 *  and a file too corrupt to classify counts as main (unknown). */
/** Why one local session file could not be read
 *  (docs/specs/session-reliability.md §2): the banner names the
 *  file and this category; retrying the read fixes none of them,
 *  so the file needs manual handling. */
export type LocalSessionUnreadableReason =
  | 'too-large-or-unsafe'
  | 'invalid-json'
  | 'invalid-format'
  | 'invalid-record';

export interface LocalSessionUnreadableFile {
  fileName: string;
  reason: LocalSessionUnreadableReason;
  /** Side chat / subagent file, counted apart from main. */
  child: boolean;
}

/** Read failure carrying its §2 reason category; message and
 *  ENOENT behaviour stay as before for existing callers. */
export class SessionFileUnreadableError extends Error {
  constructor(
    message: string,
    readonly reason: LocalSessionUnreadableReason,
  ) {
    super(message);
    this.name = 'SessionFileUnreadableError';
  }
}

export function unreadableReasonOf(
  error: unknown,
): LocalSessionUnreadableReason {
  if (error instanceof SessionFileUnreadableError) return error.reason;
  if (error instanceof SyntaxError) return 'invalid-json';
  return 'invalid-record';
}

export interface LocalSessionScan {
  sessions: LocalSessionSummary[];
  unreadableCount: number;
  sideUnreadableCount: number;
  unreadableFiles: LocalSessionUnreadableFile[];
}

export interface LocalSessionSearchResult {
  hits: LocalSessionSearchHit[];
  unreadableCount: number;
  sideUnreadableCount: number;
  unreadableFiles: LocalSessionUnreadableFile[];
  /** More hits matched than the limit returned; never present a
   *  truncated result as the complete set. */
  truncated: boolean;
}

/**
 * A local history save that failed (docs/specs/session-reliability.md), persisted beside the
 * session files so the unsaved turns and the failure banner
 * survive an app restart instead of vanishing with the process.
 * The latest complete turn sequence wins; metadata applied while
 * only the pending record exists (archive/pin/rename) rides here
 * and lands on the session file when a save finally succeeds.
 */
export interface PendingHistoryRecord {
  version: 1;
  sessionId: string;
  workspace: string;
  workspaceBound: boolean;
  sideChat?: {
    parentSessionId: string;
    additionalDirectories?: string[];
  };
  turns: Array<{
    role: 'user' | 'assistant'; content: string; skillName?: string;
    /** Display parts of a rich turn, carried for reopen display. */
    parts?: unknown[];
  }>;
  /** Full transcript behind turns (docs/specs/session-reliability.md §5): retrying
   *  the save stores this whole, never a plain-text downgrade. */
  messages?: ModelMessage[];
  /** Skill pick per message index, parallel to messages. */
  messageSkills?: Array<string | null>;
  message: string;
  title?: string;
  archivedAt?: string | null;
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LocalSessionSearchHit extends LocalSessionSummary {
  snippet: string;
  matchIn: 'title' | 'body';
}

/** Plain text of one stored message: string content, else text parts. */
export function sessionMessageText(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content
    .filter((part): part is Extract<typeof part, { type: 'text' }> =>
      part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n');
}

/** Excerpt around the first case-insensitive match, whitespace folded. */
export function searchSnippet(text: string, query: string): string {
  const folded = text.replace(/\s+/g, ' ').trim();
  const at = folded.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return folded.slice(0, 160);
  const start = Math.max(0, at - 60);
  const end = Math.min(folded.length, at + query.length + 100);
  return `${start > 0 ? '…' : ''}${folded.slice(start, end)}${end < folded.length ? '…' : ''}`;
}

/** Single-session Markdown export (docs/specs/session-reliability.md), same shape local and cloud. */
export function sessionExportMarkdown(input: {
  id: string; title: string; createdAt: string; updatedAt: string;
  messages: ReadonlyArray<{ role: string; content: string }>;
}): string {
  const lines = [
    `# ${input.title || 'New Chat'}`, '',
    `- Session: ${input.id}`,
    `- Created: ${input.createdAt}`,
    `- Updated: ${input.updatedAt}`, '',
  ];
  for (const message of input.messages) {
    const role = message.role === 'user' ? 'User'
      : message.role === 'assistant' ? 'Assistant' : message.role;
    lines.push(`## ${role}`, '', message.content, '');
  }
  return lines.join('\n');
}

export function sessionExportFilename(title: string, id: string): string {
  const slug = title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'session';
  return `${slug}-${id.slice(0, 8)}.md`;
}

/** Read-only picker projection. Foreign project transcripts are never returned. */
export type ResumeCatalogEntry = Pick<StoredSession, 'id' | 'workspace' | 'title' | 'updatedAt' | 'worktree' | 'gitBranch' | 'tag'> & {
  messageCount: number;
  messages?: ModelMessage[];
};

export class SessionStore {
  private readonly journalRetentionMs: number;
  /** Empty sessions built in memory and not yet written to disk. */
  private readonly drafts = new Map<string, StoredSession>();
  constructor(private readonly rootDir = path.join(os.homedir(), '.ocean', 'sessions'), options: { journalRetentionMs?: number } = {}) {
    this.journalRetentionMs = options.journalRetentionMs ?? Number(process.env.OCEAN_TOOL_JOURNAL_RETENTION_MS ?? 7 * 86400000);
    if (!Number.isSafeInteger(this.journalRetentionMs) || this.journalRetentionMs < 0) throw new Error('Invalid journal retention');
  }

  /** Called by the interactive host before any policy lookup. */
  async bindPermissionState(session:StoredSession):Promise<void>{
    if(session.subagent)throw new Error('Root planning state is unavailable to child sessions.');
    await this.ensureDirectory();
    bindSessionPermissionState(this.rootDir,session.workspace,session.id,session.planGeneration);
  }

  async hasDurablePlanning(session:StoredSession):Promise<boolean>{
    if(session.subagent)return false;
    await this.ensureDirectory();
    return readDurablePlanning(this.rootDir,session.workspace,session.id,session.planGeneration);
  }

  /** Bind a separate plan file to the verified session and workspace. */
  async openPlanFile(id:string,workspace:string):Promise<PlanFile>{
    const session=await this.loadPersisted(id,workspace);
    if(session.subagent)throw new Error('Root plan files are unavailable to child sessions.');
    await this.ensureDirectory();
    return new PlanFile(this.rootDir,id,workspace,session.planGeneration);
  }

  /** Expose only the current validated summary, never the raw session record. */
  sessionMemoryResource(id: string, workspace: string, lexical: string, resolved: string) {
    return sessionMemoryResourceForPath(this.rootDir, id, workspace, lexical, resolved);
  }

  sessionMemoryPath(id: string, workspace: string): string | undefined {
    try {
      const file = getSessionMemoryPath(this.rootDir, id, workspace);
      return this.sessionMemoryResource(id, workspace, file, file) ? file : undefined;
    } catch { return undefined; }
  }

  /** Host-owned read-only binding for an existing terminal tool result. */
  toolResultResource(id: string, workspace: string, lexical: string, resolved: string) {
    return toolResultResourceForPath(this.rootDir, id, workspace, lexical, resolved);
  }

  /** Only model-facing projection: never modify terminal evidence. */
  projectToolBatches(id: string, workspace: string, messages: ModelMessage[], signal?: AbortSignal): Promise<ModelMessage[]> {
    return projectSettledToolBatches(this.rootDir, id, workspace, messages, signal);
  }

  async executeToolCall(id: string, workspace: string, toolCallId: string, toolName: string, input: unknown, execute: () => Promise<any>, normalizeResult?: (result: unknown) => unknown): Promise<any> {
    const durable = await this.loadPersisted(id, workspace);
    if (!toolCallId) throw new Error('Persistent tool execution requires a toolCallId');
    const inputDigest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const key = createHash('sha256').update(JSON.stringify([id, toolCallId])).digest('hex');
    const file = path.join(this.rootDir, `journal-${key}.json`);
    const record: any = {
      version: 1,
      sessionId: id,
      workspace: path.resolve(workspace),
      toolCallId,
      toolName,
      inputDigest,
      input: safeJournalInput(input),
      origin: journalOrigin(durable),
      createdAt: new Date().toISOString(),
      state: 'prepared',
    };
    // Exclusive creation is the cross-process claim; an interrupted claim is never replayed.
    let handle;
    try { handle = await fs.open(file, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SESSION_BYTES) throw new Error('Unsafe tool journal');
      const previous = JSON.parse(await fs.readFile(file, 'utf8'));
      if (previous.sessionId !== id || previous.toolCallId !== toolCallId || previous.toolName !== toolName || previous.inputDigest !== inputDigest) throw new Error('Tool journal identity mismatch');
      if (previous.state === 'succeeded' || previous.state === 'failed') {
        // A terminal result is only reusable when its persisted evidence is intact.
        // Never replay the side effect when the journal is corrupt or incomplete.
        if (previous.version !== 1 || previous.workspace !== path.resolve(workspace)
          || !hasTerminalToolReceipt(previous, true)) {
          throw new Error('Invalid terminal tool journal; automatic replay is prohibited');
        }
        return previous.output;
      }
      throw new Error('Tool execution outcome unknown; automatic replay is prohibited');
    }
    try { await handle.writeFile(JSON.stringify(record)); await handle.sync(); } finally { await handle.close(); }
    const save = () => atomicWriteFile(file, JSON.stringify(record), { defaultMode: 0o600 });
    record.state = 'executing'; await save();
    let output;
    try {
      const result = await execute();
      const persisted = await maybePersistLargeToolResult(this.rootDir, id, workspace, toolCallId, toolName, result);
      output = normalizeResult ? normalizeResult(persisted) : persisted;
    }
    catch (error) { record.state = 'unknown'; record.error = String(error); await save(); throw error; }
    record.state = output?.error ? 'failed' : 'succeeded'; record.output = output;
    await save();
    return output;
  }

  /** Query-only reconciliation: adapters must verify the external outcome, never re-execute. */
  async reconcileToolCall(id: string, workspace: string, toolCallId: string,
    query: (identity: { sessionId: string; toolCallId: string; toolName: string; inputDigest: string }) => Promise<{ sessionId: string; toolCallId: string; toolName: string; inputDigest: string; state: 'unknown' | 'succeeded' | 'failed'; output?: unknown }>): Promise<boolean> {
    await this.load(id, workspace);
    const key = createHash('sha256').update(JSON.stringify([id, toolCallId])).digest('hex');
    const file = path.join(this.rootDir, `journal-${key}.json`);
    const lock = `${file}.reconcile-lock`;
    const release = await acquireProcessLock(lock);
    try {
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SESSION_BYTES) throw new Error('Unsafe tool journal');
      const record = JSON.parse(await fs.readFile(file, 'utf8'));
      if (record.sessionId !== id || record.toolCallId !== toolCallId || record.workspace !== path.resolve(workspace)) throw new Error('Tool journal identity mismatch');
      if (record.state !== 'unknown') return false;
      const identity = { sessionId: id, toolCallId, toolName: record.toolName as string, inputDigest: record.inputDigest as string };
      const result = await query(Object.freeze(identity));
      if (Object.entries(identity).some(([key, value]) => result[key as keyof typeof identity] !== value)) throw new Error('Reconciliation identity mismatch');
      if (result.state === 'unknown') return false;
      if (!['succeeded', 'failed'].includes(result.state) || !Object.hasOwn(result, 'output')) throw new Error('Invalid reconciliation result');
      await atomicWriteFile(file, JSON.stringify({ ...record, state: result.state, output: result.output, reconciledAt: new Date().toISOString() }), { defaultMode: 0o600 });
      return true;
    } finally { await release(); }
  }

  /**
   * Rebuild the transcript from a completed tool journal when the process died
   * after the side effect but before the turn snapshot was saved. Both successful and
   * failed terminal outcomes are durable. Unknown or
   * still-executing journals are never turned into a result.
   */
  private async recoverCompletedToolCalls(session: StoredSession): Promise<void> {
    await this.ensureDirectory();
    const entries = await fs.readdir(this.rootDir, { withFileTypes: true });
    const journals: Array<TerminalJournal & { createdAt?: string }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.startsWith('journal-') || !entry.name.endsWith('.json')) continue;
      try {
        const file = path.join(this.rootDir, entry.name);
        const info = await fs.lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SESSION_BYTES) continue;
        const value = JSON.parse(await fs.readFile(file, 'utf8'));
        if (value?.version === 1 && value?.sessionId === session.id && value?.workspace === session.workspace
          && (value?.state === 'succeeded' || value?.state === 'failed') && typeof value.toolCallId === 'string'
          && typeof value.toolName === 'string' && value.input !== undefined
          && typeof value.inputDigest === 'string' && Object.hasOwn(value, 'output')
          && createHash('sha256').update(JSON.stringify(value.input)).digest('hex') === value.inputDigest
          && entry.name === `journal-${createHash('sha256').update(JSON.stringify([session.id, value.toolCallId])).digest('hex')}.json`) journals.push(value);
      } catch {
        // Corrupt journals are ignored; they cannot prove an outcome.
      }
    }
    journals.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
    session.messages = recoverOrphanedParallelToolResults(session, journals);
  }

  /** Remove terminal journal entries after the retention window; unknown entries stay. */
  async pruneJournal(maxAgeMs = this.journalRetentionMs): Promise<number> {
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0) throw new Error('Invalid journal retention');
    await this.ensureDirectory();
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    for (const entry of await fs.readdir(this.rootDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith('journal-') || !entry.name.endsWith('.json')) continue;
      try {
        const file = path.join(this.rootDir, entry.name);
        const value = JSON.parse(await fs.readFile(file, 'utf8'));
        if (value?.state === 'succeeded' || value?.state === 'failed') {
          const info = await fs.lstat(file);
          if (info.mtimeMs < cutoff) { await fs.unlink(file); removed += 1; }
        }
      } catch { /* ignore corrupt or concurrently removed journals */ }
    }
    return removed;
  }

  async list(workspace: string): Promise<StoredSession[]> {
    return this.scanSessions(session => session.workspace === path.resolve(workspace));
  }

  /**
   * Read one session by identity alone (docs/specs/session-reliability.md): the stored workspace
   * is the session's home workspace, never a filter the caller guesses. A
   * missing file rejects with ENOENT (empty history); a corrupt or
   * unsupported file rejects with its real cause.
   */
  async loadById(id: string): Promise<StoredSession> {
    const draft = this.drafts.get(id);
    if (draft) return structuredClone(draft);
    await this.ensureDirectory();
    return structuredClone(await this.readFile(this.filePath(id)));
  }

  /** Every local main session for the sidebar merge (docs/specs/session-reliability.md), active
   *  and archived. Side chats and subagent sessions never enter. */
  async listLocalMainSessions(): Promise<LocalSessionScan> {
    const { sessions, unreadableCount, sideUnreadableCount, unreadableFiles } =
      await this.scanSessionsDetailed(
        session => !session.sideChat && !session.subagent);
    return {
      sessions: sessions.map(localSessionSummary),
      unreadableCount,
      sideUnreadableCount,
      unreadableFiles,
    };
  }

  /** Title + body search over local main sessions (docs/specs/session-reliability.md), archived
   *  included. Runs entirely on this machine; only snippets leave. */
  async searchLocalMainSessions(
    query: string, limit = 50,
  ): Promise<LocalSessionSearchResult> {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return {
        hits: [], unreadableCount: 0, sideUnreadableCount: 0,
        unreadableFiles: [], truncated: false,
      };
    }
    const { sessions, unreadableCount, sideUnreadableCount, unreadableFiles } =
      await this.scanSessionsDetailed(
        session => !session.sideChat && !session.subagent);
    const hits: LocalSessionSearchHit[] = [];
    for (const session of sessions) {
      if (session.title.toLowerCase().includes(needle)) {
        hits.push({
          ...localSessionSummary(session),
          snippet: searchSnippet(session.title, query.trim()),
          matchIn: 'title',
        });
        continue;
      }
      const body = session.messages
        .map(message => sessionMessageText(message))
        .find(text => text.toLowerCase().includes(needle));
      if (body !== undefined) {
        hits.push({
          ...localSessionSummary(session),
          snippet: searchSnippet(body, query.trim()),
          matchIn: 'body',
        });
      }
    }
    const cap = Math.max(0, limit);
    return {
      hits: hits.slice(0, cap),
      unreadableCount,
      sideUnreadableCount,
      unreadableFiles,
      truncated: hits.length > cap,
    };
  }

  /** Archive or restore one local main session (docs/specs/session-reliability.md). A missing
   *  file is already in the requested state for dual-write callers
   *  (returns false); side chats/subagents are refused. */
  async setLocalArchived(id: string, archived: boolean): Promise<boolean> {
    const session = await this.loadMainForUpdate(id, 'archive');
    if (!session) return false;
    session.archivedAt = archived ? new Date().toISOString() : null;
    await this.write(session);
    return true;
  }

  async setLocalPinned(id: string, pinned: boolean): Promise<boolean> {
    const session = await this.loadMainForUpdate(id, 'pin');
    if (!session) return false;
    session.pinned = pinned;
    await this.write(session);
    return true;
  }

  async renameLocalMain(id: string, title: string): Promise<boolean> {
    const value = title.trim();
    if (!value || value.length > 200 || /[\x00-\x1f\x7f-\x9f]/.test(value)) {
      throw new Error('Invalid session title.');
    }
    const session = await this.loadMainForUpdate(id, 'rename');
    if (!session) return false;
    session.title = value;
    await this.write(session);
    return true;
  }

  /** Delete one local main session, manifest and transcript body
   *  together (docs/specs/session-reliability.md), with its local side chats: a side chat never
   *  outlives its main session on this machine. Missing main is
   *  already-deleted (false) unless orphaned side chats remain
   *  from a partial delete, which this call finishes. Side
   *  chats/subagents as the target are refused so this path can
   *  never remove a child session out from under its parent. */
  async deleteLocalMain(id: string): Promise<boolean> {
    await this.ensureDirectory();
    const file = this.filePath(id);
    let session: StoredSession | null = null;
    try {
      session = await this.readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (session) {
      assertMainSession(session, 'delete');
      assertNoActiveTurn(session, 'delete');
    }
    const children = await this.listSideChats(id);
    for (const child of children) assertNoActiveTurn(child, 'delete');
    if (!session && children.length === 0) {
      this.drafts.delete(id);
      return false;
    }
    // Children first: a failure leaves the main session in place
    // and the whole delete retryable; nothing is half-orphaned.
    for (const child of children) {
      await this.deleteSessionFiles(child.id);
      await this.clearPendingHistory(child.id).catch(() => undefined);
    }
    if (session) await this.deleteSessionFiles(id);
    this.drafts.delete(id);
    return true;
  }

  /** Remove one session's manifest + transcript under its writer
   *  lock, re-validating identity inside the lock. */
  private async deleteSessionFiles(id: string): Promise<void> {
    const file = this.filePath(id);
    const release = await acquireProcessLock(`${file}.lock`).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('Session is being written; retry after the turn ends.');
      }
      throw error;
    });
    try {
      let current: StoredSession;
      try {
        current = await this.readFile(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      assertNoActiveTurn(current, 'delete');
      // Rename both files out of the catalog first, then unlink:
      // a failure mid-way never leaves a readable manifest whose
      // transcript body is gone, or vice versa.
      const stamp = `.delete-${randomUUID()}`;
      const manifestTrash = `${file}${stamp}`;
      const transcriptTrash = `${file}l${stamp}`;
      await fs.rename(file, manifestTrash);
      let transcriptMoved = false;
      try {
        await fs.rename(`${file}l`, transcriptTrash);
        transcriptMoved = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          await fs.rename(manifestTrash, file).catch(() => undefined);
          throw error;
        }
      }
      await fs.unlink(manifestTrash);
      if (transcriptMoved) await fs.unlink(transcriptTrash);
      this.drafts.delete(id);
    } finally {
      await release();
    }
  }

  /** Load a main session for a metadata update; null when absent. */
  private async loadMainForUpdate(
    id: string, action: string,
  ): Promise<StoredSession | null> {
    await this.ensureDirectory();
    let session: StoredSession;
    try {
      session = await this.readFile(this.filePath(id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    assertMainSession(session, action);
    assertNoActiveTurn(session, action);
    return session;
  }

  /** Whether a session file is persisted (an in-memory draft
   * does not count). */
  async hasSessionFile(id: string): Promise<boolean> {
    await this.ensureDirectory();
    try {
      const stats = await fs.lstat(this.filePath(id));
      return stats.isFile() && !stats.isSymbolicLink();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  private pendingPath(id: string): string {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      throw new Error('Invalid session id.');
    }
    return path.join(this.rootDir, `${id}.pending.json`);
  }

  /** Persist a failed history save (docs/specs/session-reliability.md) so it survives restart. */
  async writePendingHistory(record: PendingHistoryRecord): Promise<void> {
    await this.ensureDirectory();
    const serialized = JSON.stringify(record);
    if (Buffer.byteLength(serialized, 'utf-8') > MAX_SESSION_BYTES) {
      throw new Error('Pending history exceeds local storage limit.');
    }
    await atomicWriteFile(this.pendingPath(record.sessionId), serialized, {
      defaultMode: 0o600,
    });
  }

  /** One pending record; null when none, throws when corrupt so
   *  the failure surfaces instead of reading as "nothing pending". */
  async readPendingHistory(
    id: string,
  ): Promise<PendingHistoryRecord | null> {
    await this.ensureDirectory();
    const file = this.pendingPath(id);
    let raw: string;
    try {
      raw = await readBoundedTextFile(
        file, 'Pending history file is unsafe or too large.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    return parsePendingHistory(raw, id);
  }

  async clearPendingHistory(id: string): Promise<boolean> {
    await this.ensureDirectory();
    try {
      await fs.unlink(this.pendingPath(id));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  /** Every pending record (restart recovery) plus how many pending
   *  files were corrupt, so recovery never silently drops one. */
  async listPendingHistory(): Promise<{
    records: PendingHistoryRecord[];
    unreadableCount: number;
    unreadableFiles: LocalSessionUnreadableFile[];
  }> {
    await this.ensureDirectory();
    const entries = await fs.readdir(this.rootDir, { withFileTypes: true });
    const records: PendingHistoryRecord[] = [];
    const unreadableFiles: LocalSessionUnreadableFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.pending.json')) continue;
      const id = entry.name.slice(0, -'.pending.json'.length);
      try {
        const record = await this.readPendingHistory(id);
        if (record) records.push(record);
      } catch (error) {
        unreadableFiles.push({
          fileName: entry.name,
          reason: unreadableReasonOf(error),
          child: false,
        });
      }
    }
    records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    unreadableFiles.sort((a, b) => a.fileName.localeCompare(b.fileName));
    return {
      records,
      unreadableCount: unreadableFiles.length,
      unreadableFiles,
    };
  }

  /** Side chats owned by one main session, oldest first. Workspace
   *  is not part of the identity: the parent session id is. */
  async listSideChats(parentSessionId: string): Promise<StoredSession[]> {
    const rows = await this.scanSessions(
      session => session.sideChat?.parentSessionId === parentSessionId);
    return rows.sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  /** Delete one side chat session file. Refuses root/subagent
   *  sessions and a parent mismatch, so this path can never delete
   *  a main session. Missing file is already-deleted (idempotent). */
  async deleteSideChat(id: string, parentSessionId: string): Promise<boolean> {
    await this.ensureDirectory();
    const file = this.filePath(id);
    let session: StoredSession;
    try {
      session = await this.readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (!session.sideChat
        || session.sideChat.parentSessionId !== parentSessionId) {
      throw new Error('Session is not a side chat of this main session.');
    }
    if (session.coreTurn?.ownerPid !== undefined) {
      try {
        process.kill(session.coreTurn.ownerPid, 0);
        throw new Error('Side chat has an active turn; stop it before deleting.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    const release = await acquireProcessLock(`${file}.lock`).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('Side chat is being written; retry after the turn ends.');
      }
      throw error;
    });
    try {
      // Re-check under the writer lock: identity cannot have changed
      // hands between the read above and the unlink.
      const current = await this.readFile(file);
      if (!current.sideChat
          || current.sideChat.parentSessionId !== parentSessionId) {
        throw new Error('Session is not a side chat of this main session.');
      }
      await fs.unlink(file);
      // The transcript body goes with the manifest; leaving it
      // would orphan the side chat's content on disk.
      await fs.unlink(`${file}l`).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      });
      this.drafts.delete(id);
      return true;
    } finally {
      await release();
    }
  }

  /** Clear a main session's messages, keeping the session, its
   *  workspace attribution and metadata (main /clear — the same
   *  semantics as clearSideChat). The pending-save record goes too
   *  so unsaved turns cannot resurrect, and the plan identity
   *  rotates so the cleared conversation's plan cannot leak into
   *  the next one. A missing file is already clear (false). */
  async clearLocalMain(id: string): Promise<boolean> {
    const session = await this.loadMainForUpdate(id, 'clear');
    if (!session) return false;
    session.messages = [];
    delete session.turnSkills;
    session.title = 'New session';
    session.updatedAt = new Date().toISOString();
    delete session.usage;
    delete session.coreTurn;
    delete session.compaction;
    delete session.sessionMemory;
    delete session.compactBoundary;
    delete session.plan;
    session.planGeneration = randomUUID();
    await this.write(session);
    await this.clearPendingHistory(id).catch(() => undefined);
    return true;
  }

  /** Clear a side chat's messages, keeping the session and its
   *  ownership (the side chat /clear). Same identity guards as
   *  deleteSideChat; a missing file is already clear. */
  async clearSideChat(id: string, parentSessionId: string): Promise<boolean> {
    await this.ensureDirectory();
    const file = this.filePath(id);
    let session: StoredSession;
    try {
      session = await this.readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (!session.sideChat
        || session.sideChat.parentSessionId !== parentSessionId) {
      throw new Error('Session is not a side chat of this main session.');
    }
    if (session.coreTurn?.ownerPid !== undefined) {
      try {
        process.kill(session.coreTurn.ownerPid, 0);
        throw new Error('Side chat has an active turn; stop it before clearing.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    session.messages = [];
    delete session.turnSkills;
    session.title = 'Side chat';
    session.updatedAt = new Date().toISOString();
    delete session.usage;
    await this.write(session);
    return true;
  }

  /** Persist a side chat's extra folders immediately, so adding a
   *  folder survives refresh even before the next turn. */
  async updateSideChatDirectories(
    id: string, parentSessionId: string, directories: string[],
  ): Promise<boolean> {
    await this.ensureDirectory();
    const file = this.filePath(id);
    let session: StoredSession;
    try {
      session = await this.readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (!session.sideChat
        || session.sideChat.parentSessionId !== parentSessionId) {
      throw new Error('Session is not a side chat of this main session.');
    }
    session.sideChat = {
      parentSessionId,
      ...(directories.length
        ? { additionalDirectories: [...directories] } : {}),
    };
    session.updatedAt = new Date().toISOString();
    await this.write(session);
    return true;
  }

  /** Explicit user-facing discovery only; no unscoped load or mutation API. */
  async listResumeCatalog(workspace: string, related: readonly string[], allProjects: boolean, currentId?: string): Promise<ResumeCatalogEntry[]> {
    const root = path.resolve(workspace);
    const roots = new Set([root, ...related.map(value => path.resolve(value))]);
    const sessions = resumableSessions(await this.scanSessions(session => allProjects || roots.has(session.workspace)), currentId);
    return sessions.map(session => ({
      id: session.id, workspace: session.workspace, title: session.title, updatedAt: session.updatedAt,
      worktree: session.worktree, gitBranch: session.gitBranch, tag: session.tag,
      messageCount: session.messages.length,
      ...(session.workspace === root ? { messages: session.messages } : {}),
    }));
  }

  private async scanSessions(include: (session: StoredSession) => boolean): Promise<StoredSession[]> {
    return (await this.scanSessionsDetailed(include)).sessions;
  }

  private async scanSessionsDetailed(
    include: (session: StoredSession) => boolean,
  ): Promise<{
    sessions: StoredSession[];
    unreadableCount: number;
    sideUnreadableCount: number;
    unreadableFiles: LocalSessionUnreadableFile[];
  }> {
    await this.ensureDirectory();
    const entries = await fs.readdir(this.rootDir, { withFileTypes: true });
    const sessions: StoredSession[] = [];
    const unreadableFiles: LocalSessionUnreadableFile[] = [];
    for (const entry of entries) {
      // Tool journals and pending-save records share the directory;
      // they are not sessions and must not count as unreadable
      // session files (docs/specs/session-reliability.md).
      if (!entry.isFile() || !entry.name.endsWith('.json')
          || entry.name.startsWith('journal-')
          || entry.name.endsWith('.pending.json')) continue;
      const file = path.join(this.rootDir, entry.name);
      try {
        const session = await this.readFile(file);
        if (include(session)) sessions.push(session);
      } catch (error) {
        // Keep other sessions available; the named files with
        // their reason let callers say the list is partial and
        // which file needs manual handling (§2), instead of
        // presenting it as complete or as retryable. Split main
        // vs child by the manifest marker when it is still
        // parseable; unclassifiable counts as main.
        unreadableFiles.push({
          fileName: entry.name,
          reason: unreadableReasonOf(error),
          child: await this.isChildManifest(file),
        });
      }
    }
    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    unreadableFiles.sort((a, b) => a.fileName.localeCompare(b.fileName));
    return {
      sessions,
      unreadableCount: unreadableFiles.filter((file) => !file.child).length,
      sideUnreadableCount: unreadableFiles.filter((file) => file.child).length,
      unreadableFiles,
    };
  }

  /** Best-effort child classification of an unreadable manifest. */
  private async isChildManifest(file: string): Promise<boolean> {
    try {
      const parsed = JSON.parse(await readBoundedTextFile(
        file, 'Session file is unsafe or too large.')) as Record<string, unknown>;
      return Boolean(parsed && typeof parsed === 'object'
        && (parsed.sideChat || parsed.subagent));
    } catch {
      return false;
    }
  }

  /** Select the same startup identity for both interactive hosts. */
  async openInteractive(workspace: string, options: {
    resume?: string; continueSession?: boolean; forkSession?: boolean; newSessionId?: string;
  }): Promise<StoredSession> {
    if (options.forkSession) {
      const sourceId = options.resume ? (await resolveResumeSession(this, workspace, options.resume)).id : (options.continueSession ? resumableSessions(await this.list(workspace))[0]?.id : undefined);
      if (!sourceId) throw new Error('No saved session is available to fork.');
      return this.fork(sourceId, workspace, options.newSessionId);
    }
    if (options.resume) return resolveResumeSession(this, workspace, options.resume);
    if (options.continueSession) return this.latestOrCreate(workspace);
    return this.createDraft(workspace, 'New session', options.newSessionId);
  }

  async latestOrCreate(workspace: string): Promise<StoredSession> {
    await this.pruneJournal().catch(() => undefined);
    const latest = resumableSessions(await this.list(workspace))[0];
    return latest ?? this.createDraft(workspace);
  }

  async create(workspace: string, title = 'New session', id: string = randomUUID()): Promise<StoredSession> {
    await this.ensureDirectory();
    const session = this.createDraft(workspace, title, id);
    try {
      await this.write(session, true);
      return session;
    } catch (error) {
      if (this.drafts.get(id) === session) this.drafts.delete(id);
      throw error;
    }
  }

  /** Build an in-memory session; nothing is written until the first save(). */
  createDraft(workspace: string, title = 'New session', id: string = randomUUID()): StoredSession {
    const file = this.filePath(id);
    if (this.drafts.has(id)) throw new Error('Session ID is already in use.');
    // Reject an existing identity without materializing an empty draft.
    // This is advisory; the first persisted write rechecks under its lock.
    try {
      lstatSync(file);
      throw new Error('Session ID is already in use.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const now = new Date().toISOString();
    const session: StoredSession = {
      version: SESSION_VERSION,
      id,
      workspace: path.resolve(workspace),
      title,
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    this.drafts.set(id, session);
    return session;
  }

  async fork(id: string, workspace: string, newId: string = randomUUID()): Promise<StoredSession> {
    const original = await this.load(id, workspace);
    if (original.subagent || original.sideChat) throw new Error('Cannot fork a child session.');
    // Reference copyPlanForFork: copy the document, never the source identity
    // or any permission context/approval. Missing local plans stay missing.
    const plan = (await this.openPlanFile(id, workspace)).read();
    const now = new Date().toISOString();
    const fork: StoredSession = {
      version: SESSION_VERSION,
      id: newId,
      workspace: original.workspace,
      title: original.title,
      createdAt: now,
      updatedAt: now,
      messages: original.messages,
      // Sync opt-in is per session identity: a fork starts unsynced.
      compaction: original.compaction,
      usage: original.usage,
      gitBranch: original.gitBranch,
      tag: original.tag,
    };
    await this.write(fork, true, plan?.content);
    return fork;
  }

  /** Rename through the same revision-checked durable writer, never by
   * persisting a synthetic recovery projection or an active turn snapshot. */
  async renameForResume(id: string, workspace: string, title: string): Promise<StoredSession> {
    const value = title.trim();
    if (!value || value.length > 200 || /[\x00-\x1f\x7f-\x9f]/.test(value)) throw new Error('Invalid session title.');
    const session = await this.loadPersisted(id, workspace);
    if (session.subagent || session.sideChat || !session.messages.length || session.coreTurn?.ownerPid !== undefined)
      throw new Error('Cannot rename an empty, child, or active session.');
    session.title = value;
    await this.write(session);
    return session;
  }

  async tagForResume(id: string, workspace: string, tag: string): Promise<StoredSession> {
    const value = tag.trim();
    if (value.length > 40 || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)) throw new Error('Invalid session tag.');
    const session = await this.loadPersisted(id, workspace);
    if (session.subagent || session.sideChat || !session.messages.length || session.coreTurn?.ownerPid !== undefined)
      throw new Error('Cannot tag an empty, child, or active session.');
    session.tag = value || undefined;
    await this.write(session);
    return session;
  }

  /** Read the durable transcript without legacy in-memory journal reconstruction.
   * Core Runtime owns ordered recovery and never treats a synthesized result
   * as a committed transcript revision.
   */
  async loadPersisted(id: string, workspace: string): Promise<StoredSession> {
    const draft = this.drafts.get(id);
    const session = draft ?? await this.readFile(this.filePath(id));
    if (session.workspace !== path.resolve(workspace))
      throw new Error('Session belongs to a different workspace.');
    return structuredClone(session);
  }

  /** Commit a turn reservation and its input against the same session revision. */
  async claimCoreTurn(session: StoredSession, runId: string, prompt?: Extract<ModelMessage, { role: 'user' }>['content'], followingPrompts: readonly Extract<ModelMessage, { role: 'user' }>['content'][] = [], restrictedPlanning = false): Promise<void> {
    if (followingPrompts.length && prompt === undefined) throw new Error('A prompt batch requires a first prompt.');
    const ownerPid = session.coreTurn?.ownerPid;
    if (ownerPid !== undefined) {
      try {
        process.kill(ownerPid, 0);
        throw new Error('This session already has an active Core turn.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    const promptIndex = prompt !== undefined ? session.messages.length
      : session.coreTurn?.promptIndex;
    if (prompt !== undefined) {
      session.messages.push(...[prompt,...followingPrompts].map(content=>({role:'user' as const,content})));
      validateTranscript(session.messages);
    if (!isValidSessionMemory(session.messages, session.sessionMemory)) delete session.sessionMemory;
      if (session.title === 'New session') session.title = firstUserText(session.messages) || session.title;
    }
    session.updatedAt = new Date().toISOString();
    const finalText = session.coreTurn?.runId === runId ? session.coreTurn.finalText : undefined;
    const stopFeedback = session.coreTurn?.runId === runId ? session.coreTurn.stopFeedback : undefined;
    const promptCount = prompt !== undefined ? followingPrompts.length+1 : session.coreTurn?.promptCount;
    const keepRestriction = restrictedPlanning || (prompt === undefined && session.coreTurn?.restrictedPlanning);
    session.coreTurn = { runId, ownerPid: process.pid, promptIndex,
      ...(keepRestriction && { restrictedPlanning: true }),
      ...(promptCount !== undefined && promptCount>1 && {promptCount}),
      ...(finalText !== undefined && { finalText }), ...(stopFeedback !== undefined && { stopFeedback }) };
    await this.write(session);
  }

  async releaseCoreTurn(id: string, workspace: string, runId: string): Promise<void> {
    const session = await this.loadPersisted(id, workspace);
    if (session.coreTurn?.runId !== runId || session.coreTurn.ownerPid !== process.pid) return;
    delete session.coreTurn.ownerPid;
    await this.write(session);
  }

  /** Read-only journal inspection for Core recovery. Missing, corrupt or
   * incomplete evidence cannot authorize a repeated side effect.
   */
  async readToolCallJournal(
    id: string, workspace: string, toolCallId: string,
  ): Promise<{ toolName: string; inputDigest: string; state: 'prepared' | 'executing' | 'unknown' | 'succeeded' | 'failed'; output?: unknown } | undefined> {
    await this.loadPersisted(id, workspace);
    if (!toolCallId?.trim()) throw new Error('Missing tool invocation identity');
    const key = createHash('sha256').update(JSON.stringify([id, toolCallId])).digest('hex');
    const file = path.join(this.rootDir, `journal-${key}.json`);
    let info;
    try { info = await fs.lstat(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SESSION_BYTES)
      throw new Error('Unsafe tool journal');
    const record = JSON.parse(await fs.readFile(file, 'utf8'));
    if (record.version !== 1 || record.sessionId !== id ||
        record.workspace !== path.resolve(workspace) || record.toolCallId !== toolCallId ||
        typeof record.toolName !== 'string' || !record.toolName ||
        typeof record.inputDigest !== 'string' || !/^[a-f0-9]{64}$/.test(record.inputDigest) ||
        !['prepared', 'executing', 'unknown', 'succeeded', 'failed'].includes(record.state))
      throw new Error('Invalid tool journal identity or state');
    // The recovery caller additionally matches the digest against the
    // prepared Core invocation when the input exceeded journal retention.
    if ((record.state === 'succeeded' || record.state === 'failed') && !hasTerminalToolReceipt(record, false))
      throw new Error('Invalid terminal tool journal; automatic replay is prohibited');
    return { toolName: record.toolName, inputDigest: record.inputDigest, state: record.state, output: record.output };
  }

  /** Advisory only: never infer success or grant replay from an unfinished journal. */
  async hasUnresolvedToolOutcome(id: string, workspace: string): Promise<boolean> {
    const session = await this.loadPersisted(id, workspace);
    let dir;
    try { dir = await fs.opendir(this.rootDir); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    for await (const entry of dir) {
      if (!entry.isFile() || !/^journal-[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const file = path.join(this.rootDir, entry.name);
      try {
        const handle = await fs.open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size > MAX_SESSION_BYTES) continue;
          const record = JSON.parse(await handle.readFile('utf8'));
          if (record?.version !== 1 || record.sessionId !== session.id || record.workspace !== session.workspace ||
              typeof record.toolCallId !== 'string' || !record.toolCallId.trim() ||
              typeof record.toolName !== 'string' || !record.toolName.trim() ||
              !/^[a-f0-9]{64}$/.test(record.inputDigest ?? '') ||
              !['prepared', 'executing', 'unknown'].includes(record.state)) continue;
          const key = createHash('sha256').update(JSON.stringify([id, record.toolCallId])).digest('hex');
          if (entry.name === `journal-${key}.json`) return true;
        } finally { await handle.close(); }
      } catch {
        // Corrupt or concurrently removed files cannot prove this session's state.
        // The dispatch journal still independently guards the exact call identity.
      }
    }
    return false;
  }

  async load(id: string, workspace: string): Promise<StoredSession> {
    const draft = this.drafts.get(id);
    if (draft) {
      if (draft.workspace !== path.resolve(workspace)) throw new Error('Session belongs to a different workspace.');
      return draft;
    }
    const session = await this.readFile(this.filePath(id));
    if (session.workspace !== path.resolve(workspace)) {
      throw new Error('Session belongs to a different workspace.');
    }
    if (session.subagent?.status === 'running') {
      let stale = false;
      if (session.subagent.ownerPid) {
        try { process.kill(session.subagent.ownerPid, 0); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') stale = true; }
      }
      const heartbeat = session.subagent.updatedAt ? Date.parse(session.subagent.updatedAt) : NaN;
      // A live PID may belong to a reused process; require a recent heartbeat.
      if (Number.isFinite(heartbeat) && Date.now() - heartbeat > 30_000) stale = true;
      if (stale) session.subagent.status = 'unknown';
    }
    const durableLength = session.messages.length;
    await this.recoverCompletedToolCalls(session);
    // A legacy journal projection is not a committed transcript. Never
    // manufacture durable UUIDs for its synthesized tail on a read.
    if (session.messages.length !== durableLength) { delete session.messageChain; delete session.transcript; delete session.compactBoundary; }
    return session;
  }

  /** Atomic compare-and-append for the portable Runtime transcript port.
   * Unlike load() followed by save(), the expectation is checked under
   * SessionStore's cross-process writer lock.
   */
  async appendMessages(id: string, workspace: string, expectedLength: number, messages: readonly ModelMessage[],
    final?: CoreFinalWrite, stop?: CoreStopFeedbackWrite): Promise<StoredSession> {
    if (!Number.isSafeInteger(expectedLength) || expectedLength < 0)
      throw new Error('Invalid transcript expected length');
    await this.ensureDirectory();
    const filePath = this.filePath(id);
    const lock = `${filePath}.lock`;
    const release = await acquireProcessLock(lock).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new Error('Agent transcript revision conflict: writer lock exists');
      throw error;
    });
    try {
      const draft = this.drafts.get(id);
      if (draft) {
        try {
          await fs.lstat(filePath);
          throw new Error('Session ID is already in use.');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      const session = draft ?? await this.readFile(filePath);
      if (session.workspace !== path.resolve(workspace)) throw new Error('Session belongs to a different workspace.');
      if (session.messages.length !== expectedLength) throw new Error('Agent transcript revision conflict');
      if (final && (session.coreTurn?.runId !== final.runId || session.coreTurn.ownerPid !== process.pid ||
          session.coreTurn.finalText !== undefined ||
          transcriptDigest(session.messages) !== transcriptDigest(final.previous) ||
          !Number.isSafeInteger(final.runtimeRevision) || final.runtimeRevision < 1 ||
          !final.checks.length || final.checks.some(check => typeof check !== 'string' || !check.trim()) ||
          messages.length !== 1 || coreReplyText(messages[0]) === undefined))
        throw new Error('Agent final reply commit conflict');
      if (stop && (final || session.coreTurn?.runId !== stop.runId || session.coreTurn.ownerPid !== process.pid ||
          session.coreTurn.finalText !== undefined || expectedLength <= (session.coreTurn.promptIndex ?? -1) ||
          transcriptDigest(session.messages) !== transcriptDigest(stop.previous) ||
          !Number.isSafeInteger(stop.runtimeRevision) || stop.runtimeRevision < 1 ||
          (session.coreTurn.stopFeedback && session.coreTurn.stopFeedback.runtimeRevision >= stop.runtimeRevision) ||
          messages.length !== 2 || coreReplyText(messages[0]) === undefined || messages[1].role !== 'user'))
        throw new Error('Agent Stop feedback commit conflict');
      const nextMessages = [...session.messages, ...structuredClone(messages)];
      validateTranscript(nextMessages);
      const next: StoredSession = {
        ...session,
        messages: nextMessages,
        messageChain: advanceMessageChain(id, session.messageChain, nextMessages),
        updatedAt: new Date().toISOString(),
        title: session.title === 'New session' ? firstUserText(nextMessages) || session.title : session.title,
        revision: (session.revision ?? 0) + 1,
      };
      if (final && next.coreTurn) {
        next.coreTurn = { ...next.coreTurn, finalText: {
          version: 1, runId: final.runId, runtimeRevision: final.runtimeRevision,
          messageIndex: expectedLength, transcriptDigest: transcriptDigest(nextMessages), checks: [...final.checks],
        } };
      }
      if (stop && next.coreTurn) {
        next.coreTurn = { ...next.coreTurn, stopFeedback: {
          version: 1, runId: stop.runId, runtimeRevision: stop.runtimeRevision,
          messageIndex: expectedLength, transcriptDigest: transcriptDigest(nextMessages),
        } };
      }
      const serialized = JSON.stringify(next);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_SESSION_BYTES) throw new Error('Session exceeds local storage limit.');
      await this.commitTranscript(filePath, session, next);
      this.drafts.delete(id);
      return next;
    } finally {
      await release();
    }
  }

  async save(id: string, workspace: string, messages: ModelMessage[], options: {
    resetPlanFile?: boolean;
    /** Side chat ownership to stamp on first save; a conflicting
     *  parent on an existing side chat is an identity error. */
    sideChat?: StoredSession['sideChat'];
    title?: string;
    /** Whether this save ran with a bound folder (docs/specs/session-reliability.md). True
     *  upgrades an unbound record; false only stamps a record that
     *  was never bound, so unbinding never rewrites the home workspace. */
    workspaceBound?: boolean;
    /** Skill pick per message index, parallel to `messages`. */
    turnSkills?: Array<string | null>;
  } = {}): Promise<StoredSession> {
    // Attribution upgrade (docs/specs/session-reliability.md): a record first saved unbound
    // (workspace = host default root, workspaceBound false) adopts
    // the folder bound later as its home workspace. A bound record
    // never re-homes: mid-session folder switches only move the
    // tool root, and load() below keeps refusing a foreign folder.
    let session: StoredSession;
    try {
      session = await this.load(id, workspace);
    } catch (error) {
      if (options.workspaceBound !== true
          || !(error instanceof Error)
          || error.message !== 'Session belongs to a different workspace.') {
        throw error;
      }
      const existing = await this.loadById(id);
      if (existing.workspaceBound !== false) throw error;
      const draft = this.drafts.get(id);
      session = draft ?? existing;
      session.workspace = path.resolve(workspace);
    }
    if (options.sideChat) {
      if (session.subagent) throw new Error('A child session cannot be a side chat.');
      if (session.sideChat
          && session.sideChat.parentSessionId !== options.sideChat.parentSessionId) {
        throw new Error('Side chat belongs to a different main session.');
      }
      if (session.id === options.sideChat.parentSessionId) {
        throw new Error('A side chat cannot be its own main session.');
      }
      session.sideChat = {
        parentSessionId: options.sideChat.parentSessionId,
        ...(options.sideChat.additionalDirectories?.length
          ? { additionalDirectories: [...options.sideChat.additionalDirectories] }
          : {}),
      };
    }
    if (options.title?.trim()) session.title = options.title.trim().slice(0, 200);
    if (options.workspaceBound === true) session.workspaceBound = true;
    else if (options.workspaceBound === false
        && session.workspaceBound === undefined) {
      session.workspaceBound = false;
    }
    if (options.resetPlanFile) {
      if (messages.length || session.subagent || session.coreTurn?.ownerPid !== undefined)
        throw new Error('Cannot reset plan identity for an active, child or nonempty session.');
      session.planGeneration = randomUUID();
    }
    validateTranscript(messages);
    const serialized = JSON.stringify(messages);
    if (Buffer.byteLength(serialized, 'utf-8') > MAX_SESSION_BYTES) {
      throw new Error(`Session exceeds the ${MAX_SESSION_BYTES / 1024 / 1024} MB local storage limit.`);
    }
    if (session.coreTurn?.promptIndex !== undefined && (messages[session.coreTurn.promptIndex]?.role !== 'user' ||
        (session.coreTurn.promptCount !== undefined && JSON.stringify(messages.slice(session.coreTurn.promptIndex,session.coreTurn.promptIndex+session.coreTurn.promptCount)) !== JSON.stringify(session.messages.slice(session.coreTurn.promptIndex,session.coreTurn.promptIndex+session.coreTurn.promptCount))))) {
      delete session.coreTurn.promptIndex;
      delete session.coreTurn.promptCount;
    }
    session.messages = messages;
    if (options.turnSkills !== undefined) {
      session.turnSkills = messages.map(
        (_, index) => options.turnSkills?.[index] ?? null);
    } else if (session.turnSkills
        && session.turnSkills.length > messages.length) {
      session.turnSkills = session.turnSkills.slice(0, messages.length);
    }
    if (session.usage && session.usage.messageCount > messages.length) session.usage = undefined;
    session.updatedAt = new Date().toISOString();
    if (session.title === 'New session') session.title = firstUserText(messages) || session.title;
    // An untouched empty draft stays in memory instead of creating an empty session file.
    if (messages.length === 0 && this.drafts.has(id) && !options.resetPlanFile) return session;
    await this.write(session);
    return session;
  }

  async saveSubagent(id: string, workspace: string, task: NonNullable<StoredSession['subagent']>): Promise<void> {
    const session = await this.load(id, workspace);
    session.subagent = { ...task, updatedAt: new Date().toISOString() };
    await this.write(session);
  }

  async saveSyncState(id: string, workspace: string, sync: StoredSession['sync']): Promise<StoredSession> {
    const session = await this.load(id, workspace);
    if (session.subagent || session.sideChat) throw new Error('Child sessions cannot be synced.');
    session.sync = sync;
    // An untouched draft stays in memory; its sync choice rides along and
    // persists with the first saved turn.
    if (session.messages.length === 0 && this.drafts.has(id)) return session;
    await this.write(session);
    return session;
  }

  async saveWorktree(id: string, workspace: string, worktree: StoredSession['worktree']): Promise<void> {
    const session = await this.load(id, workspace);
    session.worktree = worktree;
    await this.write(session);
  }

  async saveUsage(id: string, workspace: string, usage: TokenUsageSnapshot): Promise<StoredSession> {
    const session = await this.load(id, workspace);
    if (!isTokenUsageSnapshot(usage) || usage.messageCount > session.messages.length) {
      throw new Error('Invalid session usage snapshot.');
    }
    session.usage = usage;
    await this.write(session);
    return session;
  }

  /** Same manifest, writer lock and revision fence as the active summary.
   * Extraction never changes the effective provider context or tool journal. */
  async saveSessionMemory(id: string, workspace: string, memory: Compaction, revision: number): Promise<StoredSession> {
    const session = await this.loadPersisted(id, workspace);
    if ((session.revision ?? 0) !== revision || session.coreTurn?.ownerPid !== undefined || session.subagent ||
        memory.covered !== session.messages.length || !isValidSessionMemory(session.messages, memory) ||
        await this.hasUnresolvedToolOutcome(id, workspace))
      throw new Error('Session changed or has unresolved work; memory extraction discarded.');
    session.sessionMemory = memory;
    await this.write(session);
    await persistSessionMemory(this.rootDir, id, workspace);
    return session;
  }

  /** Manual compaction must commit exactly the idle revision summarized by
   * the user command. A concurrent turn or writer invalidates the snapshot. */
  async saveManualCompaction(id: string, workspace: string, compaction: Compaction, revision: number): Promise<StoredSession> {
    const session = await this.loadPersisted(id, workspace);
    if ((session.revision ?? 0) !== revision || session.coreTurn?.ownerPid !== undefined || session.subagent ||
        !isValidCompaction(session.messages, compaction) || await this.hasUnresolvedToolOutcome(id, workspace))
      throw new Error('Session changed or has unresolved work; recover before compacting.');
    session.compaction = compaction;
    await this.write(session);
    await persistSessionMemory(this.rootDir, id, workspace);
    return session;
  }

  async saveCompaction(id: string, workspace: string, compaction: Compaction): Promise<StoredSession> {
    const session = await this.load(id, workspace);
    session.compaction = compaction;
    await this.write(session);
    await persistSessionMemory(this.rootDir, id, workspace);
    return session;
  }

  async savePlan(id: string, workspace: string, plan: SessionTodoState): Promise<StoredSession> {
    const session = await this.load(id, workspace);
    const serializedPlan = JSON.stringify(plan);
    if (Buffer.byteLength(serializedPlan, 'utf-8') > 256 * 1024) {
      throw new Error('Session task plan exceeds the 256 KB local storage limit.');
    }
    session.plan = plan;
    session.updatedAt = new Date().toISOString();
    await this.write(session);
    return session;
  }

  private async ensureDirectory(): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true, mode: 0o700 });
    const stats = await fs.lstat(this.rootDir);
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error('Session storage path must be a real directory.');
    }
    await fs.chmod(this.rootDir, 0o700);
  }

  /** Host-bound identity for the plan field, not a grant to the raw session file. */
  permissionPath(id: string): string {
    return path.resolve(this.filePath(id));
  }

  private filePath(id: string): string {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('Invalid session id.');
    return path.join(this.rootDir, `${id}.json`);
  }

  private async readFile(filePath: string): Promise<StoredSession> {
    // Open once without following symlinks and stat/read the same handle,
    // so the checked file is the file that gets parsed.
    const noFollow = fsConstants.O_NOFOLLOW ?? 0;
    let handle: Awaited<ReturnType<typeof fs.open>>;
    try {
      handle = await fs.open(filePath, fsConstants.O_RDONLY | noFollow);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
        throw new SessionFileUnreadableError(
          'Session file is unsafe or too large.', 'too-large-or-unsafe');
      }
      throw error;
    }
    let text: string;
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.size > MAX_SESSION_BYTES) {
        throw new SessionFileUnreadableError(
          'Session file is unsafe or too large.', 'too-large-or-unsafe');
      }
      text = await handle.readFile('utf-8');
    } finally {
      await handle.close();
    }
    let parsed: StoredSession;
    try {
      parsed = JSON.parse(text) as StoredSession;
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new SessionFileUnreadableError(
          'Session file is not valid JSON.', 'invalid-json');
      }
      throw error;
    }
    // Format first (identity shape), then record validation:
    // the banner category must say which layer rejected the file.
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || parsed.version !== SESSION_VERSION
      || typeof parsed.id !== 'string'
      || typeof parsed.workspace !== 'string'
      || parsed.id !== path.basename(filePath, '.json')
      || (parsed.messages !== undefined
        && !Array.isArray(parsed.messages))) {
      throw new SessionFileUnreadableError(
        'Invalid session file format.', 'invalid-format');
    }
    let session: StoredSession;
    try {
      session = hydrateSessionTranscript(filePath, parsed);
    } catch (error) {
      throw new SessionFileUnreadableError(
        error instanceof Error ? error.message
          : 'Invalid session transcript.',
        'invalid-record');
    }
    if (!Array.isArray(session.messages)) {
      throw new SessionFileUnreadableError(
        'Invalid session file format.', 'invalid-format');
    }
    try {
    if (session.revision !== undefined && (!Number.isSafeInteger(session.revision) || session.revision < 0)) throw new Error('Invalid session revision.');
    if (session.coreTurn !== undefined && (!session.coreTurn ||
      typeof session.coreTurn.runId !== 'string' || !session.coreTurn.runId || session.coreTurn.runId.length > 256 ||
      (session.coreTurn.promptIndex !== undefined && (!Number.isSafeInteger(session.coreTurn.promptIndex) ||
        session.messages[session.coreTurn.promptIndex]?.role !== 'user')) ||
      (session.coreTurn.restrictedPlanning !== undefined && session.coreTurn.restrictedPlanning !== true) ||
      (session.coreTurn.promptCount !== undefined && (!Number.isSafeInteger(session.coreTurn.promptCount) || session.coreTurn.promptCount < 2 ||
        session.coreTurn.promptIndex === undefined || session.coreTurn.promptIndex + session.coreTurn.promptCount > session.messages.length ||
        session.messages.slice(session.coreTurn.promptIndex,session.coreTurn.promptIndex+session.coreTurn.promptCount).some(message=>message.role!=='user'))) ||
      (session.coreTurn.ownerPid !== undefined && (!Number.isSafeInteger(session.coreTurn.ownerPid) || session.coreTurn.ownerPid < 1)))) {
      throw new Error('Invalid session Core turn identity.');
    }
    validateTranscript(session.messages);
    if (session.messageChain !== undefined) assertMessageChain(session.id, session.messages, session.messageChain);
    if (session.planGeneration !== undefined && (typeof session.planGeneration !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(session.planGeneration)))
      throw new Error('Invalid plan file generation.');
    if (session.sync !== undefined && (!session.sync || typeof session.sync !== 'object'
      || typeof session.sync.enabled !== 'boolean'
      || (session.sync.spaceId !== undefined && (typeof session.sync.spaceId !== 'string' || !session.sync.spaceId || session.sync.spaceId.length > 128))
      || (session.sync.gatewaySessionId !== undefined && typeof session.sync.gatewaySessionId !== 'string')
      || (session.sync.lastSyncedAt !== undefined && typeof session.sync.lastSyncedAt !== 'string'))) {
      throw new Error('Invalid session sync state.');
    }
    if ((session.archivedAt !== undefined && session.archivedAt !== null
        && (typeof session.archivedAt !== 'string'
          || !Number.isFinite(Date.parse(session.archivedAt))))
      || (session.pinned !== undefined && typeof session.pinned !== 'boolean')
      || (session.workspaceBound !== undefined
        && typeof session.workspaceBound !== 'boolean')) {
      throw new Error('Invalid session archive state.');
    }
    if (session.sideChat !== undefined && (!session.sideChat
      || typeof session.sideChat !== 'object'
      || typeof session.sideChat.parentSessionId !== 'string'
      || !/^[a-zA-Z0-9_-]{1,64}$/.test(session.sideChat.parentSessionId)
      || session.sideChat.parentSessionId === session.id
      || (session.sideChat.additionalDirectories !== undefined
        && (!Array.isArray(session.sideChat.additionalDirectories)
          || session.sideChat.additionalDirectories.length > 16
          || session.sideChat.additionalDirectories.some(directory =>
            typeof directory !== 'string' || !directory
            || directory.length > 4096 || !path.isAbsolute(directory)))))) {
      throw new Error('Invalid side chat ownership.');
    }
    if (session.turnSkills !== undefined
      && (!Array.isArray(session.turnSkills)
        || session.turnSkills.length > session.messages.length
        || session.turnSkills.some((skill) => skill !== null
          && (typeof skill !== 'string' || !skill
            || skill.length > 128)))) {
      throw new Error('Invalid turn skill record.');
    }
    if (session.plan !== undefined && !isSessionTodoState(session.plan)) {
      throw new Error('Invalid session task plan.');
    }
    if (session.usage !== undefined && (!isTokenUsageSnapshot(session.usage) || session.usage.messageCount > session.messages.length)) {
      throw new Error('Invalid session usage snapshot.');
    }
    } catch (error) {
      // Every check above is record validation (§2): keep the
      // specific message, tag the category for the banner.
      if (error instanceof SessionFileUnreadableError) throw error;
      throw new SessionFileUnreadableError(
        error instanceof Error ? error.message
          : 'Invalid session record.',
        'invalid-record');
    }
    return session;
  }

  /** Single commit authority. Sync the log before advancing the manifest,
   * which never duplicates the conversation body. */
  private async commitTranscript(file: string, current: StoredSession | undefined, next: StoredSession): Promise<void> {
    // Record the historical branch once, not the branch of a later picker invocation.
    if (!current && next.gitBranch === undefined) next.gitBranch = await currentGitBranch(next.workspace);
    if (!isValidSessionMemory(next.messages, next.sessionMemory)) delete next.sessionMemory;
    next.transcript = await recordTranscript(file, current, next);
    const { messages: _messages, messageChain: _chain, compactBoundary: _boundary, ...manifest } = next;
    await atomicWriteFile(file, JSON.stringify(manifest), { defaultMode: 0o600 });
  }

  private async write(session: StoredSession, createOnly = false, initialPlan?: string): Promise<void> {
    await this.ensureDirectory();
    const filePath = this.filePath(session.id);
    const lock = `${filePath}.lock`;
    const release = await acquireProcessLock(lock).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Session conflict: writer lock exists at ${lock}; retry after the writer exits. An interrupted writer lock requires recovery.`);
      throw error;
    });
    try {
      let current: StoredSession | undefined;
      try { current = await this.readFile(filePath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (current && (createOnly || this.drafts.has(session.id))) throw new Error('Session ID is already in use.');
      if (current && (current.revision ?? 0) !== (session.revision ?? 0)) throw new Error('Session conflict: snapshot revision changed; reload before saving.');
      // Derive identities from the last committed snapshot, not from mutable
      // caller state, and commit the chain with the transcript under one lock.
      const next: StoredSession = { ...session, revision: (current?.revision ?? 0) + 1,
        messageChain: advanceMessageChain(session.id, current?.messageChain, session.messages),
      };
      const serialized = JSON.stringify(next);
      if (Buffer.byteLength(serialized, 'utf-8') > MAX_SESSION_BYTES) throw new Error('Session exceeds local storage limit.');
      // Publish a fork only after its independent document has been copied.
      // The existing session writer lock fences competing target identities.
      let copied: PlanFile | undefined;
      let copiedDigest: string | undefined;
      if (initialPlan !== undefined) {
        if (!createOnly || current || session.subagent) throw new Error('Invalid fork plan copy.');
        copied = new PlanFile(this.rootDir, session.id, session.workspace);
        copiedDigest = (await copied.write(initialPlan, undefined, () => {})).digest;
      }
      try {
        await this.commitTranscript(filePath, current, next);
      } catch (error) {
        // Only discard the exact copy when no manifest was published.
        // An interrupted process may leave an inaccessible orphan; never
        // overwrite a pre-existing destination plan on a retry.
        if (copied && copiedDigest) {
          const missing = await fs.lstat(filePath).then(() => false, err => (err as NodeJS.ErrnoException).code === 'ENOENT');
          if (missing) await copied.discardUnpublished(copiedDigest);
        }
        throw error;
      }
      session.gitBranch = next.gitBranch;
      session.revision = next.revision;
      session.transcript = next.transcript;
      session.messageChain = next.messageChain;
      session.compactBoundary = next.compactBoundary;
      session.compaction = next.compaction;
      session.sessionMemory = next.sessionMemory;
      await fs.chmod(filePath, 0o600);
      this.drafts.delete(session.id);
    } finally { await release(); }
  }
}

/** Read one bounded regular file through a single handle: the
 *  no-follow open pins the inode, so the size/type check and the
 *  read cannot be split by a swap. Symlinks surface as the unsafe
 *  error; a missing file keeps its ENOENT for the caller. */
async function readBoundedTextFile(
  file: string, unsafeMessage: string,
): Promise<string> {
  let handle;
  try {
    handle = await fs.open(
      file,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
      throw new SessionFileUnreadableError(
        unsafeMessage, 'too-large-or-unsafe');
    }
    throw error;
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAX_SESSION_BYTES) {
      throw new SessionFileUnreadableError(
        unsafeMessage, 'too-large-or-unsafe');
    }
    return await handle.readFile('utf-8');
  } finally {
    await handle.close();
  }
}

function parsePendingHistory(
  raw: string, expectedId: string,
): PendingHistoryRecord {
  const invalid = () => new SessionFileUnreadableError(
    'Invalid pending history record.', 'invalid-record');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SessionFileUnreadableError(
      'Pending history file is not valid JSON.', 'invalid-json');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SessionFileUnreadableError(
      'Invalid pending history format.', 'invalid-format');
  }
  const record = parsed as PendingHistoryRecord;
  if (record.version !== 1 || record.sessionId !== expectedId
      || typeof record.workspace !== 'string' || !record.workspace
      || typeof record.workspaceBound !== 'boolean'
      || typeof record.message !== 'string'
      || typeof record.createdAt !== 'string'
      || !Number.isFinite(Date.parse(record.createdAt))
      || typeof record.updatedAt !== 'string'
      || !Number.isFinite(Date.parse(record.updatedAt))
      || !Array.isArray(record.turns)
      || record.turns.some((turn) => !turn
        || (turn.role !== 'user' && turn.role !== 'assistant')
        || typeof turn.content !== 'string'
        || (turn.skillName !== undefined
          && (typeof turn.skillName !== 'string' || !turn.skillName
            || turn.skillName.length > 128)))
      || (record.messages !== undefined
        && (!Array.isArray(record.messages)
          || record.messages.some((message) => !message
            || !['system', 'user', 'assistant', 'tool']
              .includes(message.role)
            || (typeof message.content !== 'string'
              && !Array.isArray(message.content)))))
      || (record.messageSkills !== undefined
        && (!Array.isArray(record.messageSkills)
          || record.messageSkills.some((skill) => skill !== null
            && (typeof skill !== 'string' || !skill
              || skill.length > 128))))
      || (record.title !== undefined && typeof record.title !== 'string')
      || (record.pinned !== undefined
        && typeof record.pinned !== 'boolean')
      || (record.archivedAt !== undefined && record.archivedAt !== null
        && (typeof record.archivedAt !== 'string'
          || !Number.isFinite(Date.parse(record.archivedAt))))
      || (record.sideChat !== undefined && (!record.sideChat
        || typeof record.sideChat.parentSessionId !== 'string'
        || !/^[a-zA-Z0-9_-]{1,64}$/.test(record.sideChat.parentSessionId)
        || record.sideChat.parentSessionId === expectedId))) {
    throw invalid();
  }
  return record;
}

function localSessionSummary(session: StoredSession): LocalSessionSummary {
  return {
    id: session.id,
    title: session.title,
    workspacePath: session.workspaceBound === false
      ? null : session.workspace,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    pinned: session.pinned === true,
    archivedAt: session.archivedAt ?? null,
  };
}

function assertMainSession(session: StoredSession, action: string): void {
  if (session.sideChat || session.subagent) {
    throw new Error(`Cannot ${action} a side chat or subagent session here.`);
  }
}

function assertNoActiveTurn(session: StoredSession, action: string): void {
  if (session.coreTurn?.ownerPid === undefined) return;
  try {
    process.kill(session.coreTurn.ownerPid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    throw error;
  }
  throw new Error(`Session has an active turn; stop it before ${action}.`);
}

function hasTerminalToolReceipt(
  record: { input?: unknown; output?: unknown; inputDigest?: unknown }, requireRetainedInput: boolean,
): boolean {
  if (!Object.hasOwn(record, 'output') || record.output === undefined) return false;
  if (record.input === undefined) return !requireRetainedInput;
  return createHash('sha256').update(JSON.stringify(record.input)).digest('hex') === record.inputDigest;
}

function safeJournalInput(value: unknown): unknown {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined || Buffer.byteLength(serialized, 'utf8') > 64 * 1024 ? undefined : value;
  } catch {
    return undefined;
  }
}

function isTokenUsageSnapshot(value: unknown): value is TokenUsageSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as TokenUsageSnapshot;
  return Number.isSafeInteger(snapshot.totalTokens) && snapshot.totalTokens >= 0
    && Number.isSafeInteger(snapshot.messageCount) && snapshot.messageCount >= 0;
}

function isSessionTodoState(value: unknown): value is SessionTodoState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const plan = value as SessionTodoState;
  return Number.isSafeInteger(plan.revision) && plan.revision >= 0
    && (plan.mode === 'auto' || plan.mode === 'plan')
    && (plan.todo === null || todoSnapshotSchema.safeParse(plan.todo).success);
}

function firstUserText(messages: ModelMessage[]): string {
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text = typeof message.content === 'string'
      ? message.content
      : message.content.filter((part) => part.type === 'text').map((part) => part.text).join(' ');
    return text.replace(/\s+/g, ' ').slice(0, 72);
  }
  return '';
}

/** Unfinished calls may survive interruption; orphan or duplicate results may not. */
function validateTranscript(messages: ModelMessage[]): void {
  const calls = new Map<string, string>();
  const completed = new Set<string>();
  for (const message of messages) {
    if (!message || !['system', 'user', 'assistant', 'tool'].includes(message.role)) throw new Error('Invalid session message');
    if (typeof message.content === 'string') continue;
    if (!Array.isArray(message.content)) throw new Error('Invalid session message content');
    for (const part of message.content) {
      if (part.type === 'tool-call') {
        if (!part.toolCallId || calls.has(part.toolCallId)) throw new Error('Duplicate session tool call');
        calls.set(part.toolCallId, part.toolName);
      } else if (part.type === 'tool-result') {
        if (calls.get(part.toolCallId) !== part.toolName || completed.has(part.toolCallId)) throw new Error('Invalid session tool result association');
        completed.add(part.toolCallId);
      }
    }
  }
}
