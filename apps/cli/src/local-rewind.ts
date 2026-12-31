import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Checkpoints } from '@ocean/core/checkpoints';
import { atomicWriteFile } from '@ocean/core/file-system';

/**
 * Turn-level checkpoint rewind for local sessions (Desktop + CLI), issue 4.
 *
 * Strict Anthropic scope: only files edited by the main session's file
 * tools are tracked. The write tools journal every change as a checkpoint
 * under ~/.ocean/checkpoints, capturing the file's pre-write content
 * before the first edit of a turn touches it; this module records, per
 * turn, which checkpoints that turn produced (manifest under
 * ~/.ocean/rewind). Shell commands and external edits are NOT captured:
 * shell-only changes cannot be rewound (use git), and a tracked file
 * whose current content matches neither the journal nor the restore
 * target is external drift — the whole rewind refuses instead of
 * overwriting it. That boundary is stated in every list/preview/result
 * via REWIND_SCOPE_NOTE, never left implicit.
 *
 * Capture failures are never silent: each turn carries a capture status
 * (captured / partial / failed) plus the reason, callers surface a
 * non-blocking warning when recording fails, and restore reports
 * restored / skipped / failed counts — a missing backup or zero restored
 * files is never reported as success.
 *
 * Retention (Anthropic checkpointing): the newest 100 checkpoints per
 * session are kept and snapshots older than 30 days are swept
 * (cleanupPeriodDays / fileCheckpointingEnabled settings, user/managed
 * layers only). Expired turns stay in the menu for conversation restore;
 * their code restore fails explicitly with the reason.
 */
export const REWIND_SCOPE_NOTE =
  'Only main-session file-tool edits are tracked. Shell and external '
  + 'changes are not captured and cannot be rewound; use git for those.';

export interface RewindLimits {
  maxFileBytes: number;
  maxFilesPerChange: number;
  maxCheckpointBytes: number;
  /** Newest checkpoints kept per session; older snapshots expire. */
  maxCheckpointsRetained: number;
  /** Snapshots older than this many days are swept. */
  retentionDays: number;
}

export const REWIND_LIMITS: RewindLimits = {
  maxFileBytes: 2 * 1024 * 1024,
  maxFilesPerChange: 20,
  maxCheckpointBytes: 24 * 1024 * 1024,
  maxCheckpointsRetained: 100,
  retentionDays: 30,
};

export type RewindCaptureStatus = 'captured' | 'partial' | 'failed';
export type RewindMode = 'both' | 'code' | 'conversation';

export interface RewindTurnRecord {
  turnIndex: number;
  promptPreview: string;
  createdAt: string;
  /** Effective workspace the turn ran in (worktree path when isolated). */
  workspace: string;
  checkpointIds: string[];
  /** Workspace-relative files the turn's checkpoints touched. */
  files: string[];
  /** Whether code restore can rely on this turn's snapshots. */
  captureStatus: RewindCaptureStatus;
  /** Why capture is partial/failed (No code restore), when it is. */
  captureError?: string;
  /** A shell tool ran this turn; its changes are outside the journal. */
  shellUsed?: boolean;
  /** Snapshots swept by retention; code restore fails explicitly. */
  expired?: boolean;
}

export interface RewindForkRecord {
  turnIndex: number;
  /** History turns retained at the fork point (marker position). */
  retainedTurns: number;
  at: string;
}

export interface RewindList {
  turns: RewindTurnRecord[];
  fork?: RewindForkRecord;
  limits: RewindLimits;
  scopeNote: string;
}

export interface RewindFailure {
  /** Workspace-relative file, or a turn/checkpoint label when unknown. */
  file: string;
  reason: string;
}

export interface RewindCounts {
  restored: number;
  skipped: number;
  failed: number;
}

export interface RewindPreview {
  /** Files restored to their pre-turn content. */
  restore: string[];
  /** Files deleted because the snapshot says they did not exist. */
  remove: string[];
  /** Files changed outside the journal; rewind refuses while non-empty. */
  conflicts: string[];
  /** Per-conflict reason: external drift, deleted, or unverifiable. */
  conflictReasons: Record<string, string>;
  /** Files already at the restore target (or already rolled back). */
  skipped: string[];
  /** Files/turns whose code cannot be restored, with the reason. */
  failed: RewindFailure[];
  checkpointIds: string[];
  /** restored = restore + remove in a preview; actuals after apply. */
  counts: RewindCounts;
  warnings: string[];
  scopeNote: string;
}

export interface RewindResult extends RewindPreview {
  mode: RewindMode;
  /** True when the caller should truncate conversation at the fork. */
  conversationTruncated: boolean;
}

export interface RewindCaptureOutcome {
  status: RewindCaptureStatus;
  error?: string;
}

export interface LocalRewindOptions {
  maxCheckpointsRetained?: number;
  retentionDays?: number;
  /** fileCheckpointingEnabled=false: turns are marked No code restore. */
  enabled?: boolean;
  now?: () => number;
}

/** Host authorization re-checked when verifying or rolling back a
 * checkpoint whose files live outside the workspace (DESIGN.md §4.3):
 * the same exact-file grant and additional roots the write ran under,
 * re-evaluated live so a revoked grant fails explicitly. */
export interface RewindWorkspaceAuthorization {
  /** Live roots: a function is re-read on every verification, so a
   * revoked additional directory stops authorizing immediately. */
  additionalWorkingRoots?:
    | readonly string[]
    | (() => readonly string[]);
  authorizeExternalEdit?: (lexical: string, resolved: string) => boolean;
}

interface RewindManifest {
  version: 1;
  sessionId: string;
  workspace: string;
  turns: RewindTurnRecord[];
  fork?: RewindForkRecord;
}

interface CheckpointFileEntry {
  path: string;
  before: string | null;
  after: string | null;
}

interface LoadedCheckpoint {
  id: string;
  workspace: string;
  turnIndex: number;
  status: string;
  files: CheckpointFileEntry[];
}

interface CheckpointRef {
  id: string;
  workspace: string;
  turnIndex: number;
}

const digest = (value: string | null): string | null =>
  value === null ? null : createHash('sha256').update(value).digest('hex');

const keyOf = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

// Capture errors reach the user banner and rewind menu: never carry
// internal absolute paths there (diagnostics keep the raw error).
// Path segments may contain spaces (`/Users/Jane Doe/project/…`):
// a segment continues across spaces only when another separator
// follows, so the whole path is redacted, not just its first word.
export const sanitizeCaptureReason = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replace(/(?:[A-Za-z]:)?(?:\/[^\/\s:'")]+(?: [^\/\s:'")]+)*)+/g, '[path]')
    .replace(/(?:[A-Za-z]:)?(?:\\[^\\\s:'")]+(?: [^\\\s:'")]+)*)+/g, '[path]');
const reasonOf = sanitizeCaptureReason;

export class LocalRewind {
  /** Serialize manifest read-modify-write per session. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly workspaceAuthorization =
    new Map<string, RewindWorkspaceAuthorization>();
  private maxCheckpointsRetained: number;
  private retentionDays: number;
  private enabled: boolean;
  private readonly now: () => number;

  constructor(
    private readonly home: string,
    private readonly userId: string,
    options: LocalRewindOptions = {},
  ) {
    this.maxCheckpointsRetained =
      options.maxCheckpointsRetained ?? REWIND_LIMITS.maxCheckpointsRetained;
    this.retentionDays = options.retentionDays ?? REWIND_LIMITS.retentionDays;
    this.enabled = options.enabled ?? true;
    this.now = options.now ?? Date.now;
    this.validateOptions();
  }

  private validateOptions(): void {
    if (!Number.isSafeInteger(this.maxCheckpointsRetained)
      || this.maxCheckpointsRetained < 0) {
      throw new Error('Invalid rewind checkpoint retention count.');
    }
    if (!Number.isFinite(this.retentionDays) || this.retentionDays < 0) {
      throw new Error('Invalid rewind retention days.');
    }
  }

  /** Settings can change between turns; hosts re-apply them per run. */
  configure(options: LocalRewindOptions): void {
    if (options.maxCheckpointsRetained !== undefined) {
      this.maxCheckpointsRetained = options.maxCheckpointsRetained;
    }
    if (options.retentionDays !== undefined) {
      this.retentionDays = options.retentionDays;
    }
    if (options.enabled !== undefined) this.enabled = options.enabled;
    this.validateOptions();
  }

  get limits(): RewindLimits {
    return {
      ...REWIND_LIMITS,
      maxCheckpointsRetained: this.maxCheckpointsRetained,
      retentionDays: this.retentionDays,
    };
  }

  private async manifestPath(workspace: string, sessionId: string): Promise<string> {
    const root = await fs.realpath(workspace).catch(() => path.resolve(workspace));
    const dir = path.join(this.home, '.ocean', 'rewind', keyOf(root));
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    return path.join(dir, `${keyOf(JSON.stringify([this.userId, sessionId]))}.json`);
  }

  private async load(workspace: string, sessionId: string): Promise<RewindManifest> {
    const empty: RewindManifest = { version: 1, sessionId, workspace, turns: [] };
    try {
      const parsed = JSON.parse(
        await fs.readFile(await this.manifestPath(workspace, sessionId), 'utf8'),
      ) as RewindManifest;
      if (parsed.version !== 1 || parsed.sessionId !== sessionId
        || !Array.isArray(parsed.turns)) return empty;
      for (const turn of parsed.turns) {
        turn.captureStatus ??= 'captured';
        turn.checkpointIds ??= [];
        turn.files ??= [];
      }
      return parsed;
    } catch {
      return empty;
    }
  }

  private async save(manifest: RewindManifest): Promise<void> {
    manifest.turns.sort((a, b) => a.turnIndex - b.turnIndex);
    await atomicWriteFile(
      await this.manifestPath(manifest.workspace, manifest.sessionId),
      JSON.stringify(manifest),
      { defaultMode: 0o600 },
    );
  }

  private serialized<T>(action: () => Promise<T>): Promise<T> {
    const run = this.queue.then(action, action);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Register the live host authorization for one workspace (and its
   * effective worktree root, when different). */
  setWorkspaceAuthorization(
    workspace: string,
    authorization: RewindWorkspaceAuthorization,
  ): void {
    this.workspaceAuthorization.set(workspace, authorization);
  }

  private checkpointsFor(workspace: string, sessionId: string): Checkpoints {
    const authorization = this.workspaceAuthorization.get(workspace);
    return new Checkpoints(
      {
        cwd: workspace, userId: this.userId, sessionId,
        additionalWorkingRoots: typeof authorization?.additionalWorkingRoots
          === 'function'
          ? authorization.additionalWorkingRoots()
          : authorization?.additionalWorkingRoots,
        authorizeExternalEdit: authorization?.authorizeExternalEdit,
      },
      this.home,
    );
  }

  /**
   * Retention sweep for one session manifest: snapshots past the age
   * limit, then oldest-first past the count limit, are deleted and the
   * turn is marked expired. Turn records stay so conversation restore
   * still works and code restore can fail with an explicit reason.
   * Returns true when the manifest changed.
   */
  private async sweep(manifest: RewindManifest): Promise<boolean> {
    const cutoff = this.now() - this.retentionDays * 24 * 60 * 60 * 1000;
    let changed = false;
    const expire = async (turn: RewindTurnRecord): Promise<void> => {
      if (!turn.expired) { turn.expired = true; changed = true; }
      const remaining: string[] = [];
      for (const id of turn.checkpointIds) {
        try {
          await this.checkpointsFor(turn.workspace, manifest.sessionId).delete(id);
          changed = true;
        } catch {
          // Keep the id so the next sweep retries the deletion; the
          // expired flag already makes code restore fail explicitly.
          remaining.push(id);
        }
      }
      turn.checkpointIds = remaining;
    };
    for (const turn of manifest.turns) {
      const created = Date.parse(turn.createdAt);
      if (turn.checkpointIds.length > 0
        && Number.isFinite(created) && created < cutoff) {
        await expire(turn);
      }
    }
    let total = manifest.turns.reduce(
      (sum, turn) => sum + turn.checkpointIds.length, 0);
    for (const turn of manifest.turns) {
      if (total <= this.maxCheckpointsRetained) break;
      if (turn.checkpointIds.length === 0) continue;
      total -= turn.checkpointIds.length;
      await expire(turn);
    }
    return changed;
  }

  /** Load + sweep; persists sweep changes best-effort for read paths. */
  private async loadSwept(
    workspace: string, sessionId: string, persist: boolean,
  ): Promise<RewindManifest> {
    const manifest = await this.load(workspace, sessionId);
    if (await this.sweep(manifest) && persist) {
      await this.save(manifest).catch(() => undefined);
    }
    return manifest;
  }

  /**
   * Open the turn's checkpoint record before the run starts. Never
   * throws: a recording failure is returned so the host can warn the
   * user immediately instead of silently losing the restore point.
   */
  async beginTurn(input: {
    sessionId: string;
    /** Bound workspace; the manifest is keyed by it. */
    workspace: string;
    /** Effective run workspace (worktree path when isolated). */
    effectiveWorkspace: string;
    turnIndex: number;
    prompt: string;
    /** Queued mid-turn prompts get no checkpoint (Anthropic semantics). */
    noCheckpointReason?: string;
  }): Promise<RewindCaptureOutcome> {
    try {
      return await this.serialized(async () => {
        const manifest = await this.load(input.workspace, input.sessionId);
        await this.sweep(manifest);
        const existing = manifest.turns.find(
          turn => turn.turnIndex === input.turnIndex);
        const blocked = !this.enabled
          ? 'File checkpointing is disabled (fileCheckpointingEnabled=false); '
            + 'this turn has no code restore.'
          : input.noCheckpointReason;
        if (existing) {
          existing.workspace = input.effectiveWorkspace;
          if (existing.checkpointIds.length === 0) {
            // Index reused after an external truncation/clear: the old
            // record describes a prompt that no longer exists.
            existing.promptPreview =
              input.prompt.trim().split(/\r?\n/, 1)[0].slice(0, 80);
            existing.createdAt = new Date(this.now()).toISOString();
            existing.files = [];
            existing.shellUsed = undefined;
            existing.expired = undefined;
            existing.captureStatus = blocked ? 'failed' : 'captured';
            existing.captureError = blocked;
          }
        } else {
          manifest.turns.push({
            turnIndex: input.turnIndex,
            promptPreview: input.prompt.trim().split(/\r?\n/, 1)[0].slice(0, 80),
            createdAt: new Date(this.now()).toISOString(),
            workspace: input.effectiveWorkspace,
            checkpointIds: [],
            files: [],
            captureStatus: blocked ? 'failed' : 'captured',
            ...(blocked ? { captureError: blocked } : {}),
          });
        }
        await this.save(manifest);
        const turn = manifest.turns.find(
          entry => entry.turnIndex === input.turnIndex)!;
        return { status: turn.captureStatus, error: turn.captureError };
      });
    } catch (error) {
      return {
        status: 'failed',
        error: `Checkpoint record could not be written: ${reasonOf(error)}`,
      };
    }
  }

  /**
   * Attach one write-tool checkpoint to its turn as it is produced.
   * The backup is verified to exist; a missing/unreadable backup marks
   * the turn partial (or failed) instead of being silently dropped.
   */
  async recordCheckpoint(input: {
    sessionId: string;
    workspace: string;
    turnIndex: number;
    checkpointId: string;
    filePath?: string;
  }): Promise<RewindCaptureOutcome> {
    try {
      return await this.serialized(async () => {
        const manifest = await this.load(input.workspace, input.sessionId);
        let turn = manifest.turns.find(
          entry => entry.turnIndex === input.turnIndex);
        if (!turn) {
          // beginTurn never landed (its write failed): salvage the link
          // so this edit stays restorable, marked partial for the gap.
          turn = {
            turnIndex: input.turnIndex,
            promptPreview: '',
            createdAt: new Date(this.now()).toISOString(),
            workspace: input.workspace,
            checkpointIds: [],
            files: [],
            captureStatus: 'partial',
            captureError: 'Turn start was not recorded; only edits after '
              + 'this point are tracked.',
          };
          manifest.turns.push(turn);
        }
        if (input.filePath && !turn.files.includes(input.filePath)) {
          turn.files.push(input.filePath);
        }
        try {
          await this.checkpointsFor(turn.workspace, input.sessionId)
            .get(input.checkpointId);
        } catch (error) {
          turn.captureStatus = turn.checkpointIds.length > 0
            ? 'partial' : 'failed';
          turn.captureError = 'Checkpoint backup is missing or unreadable: '
            + reasonOf(error);
          await this.save(manifest);
          return { status: turn.captureStatus, error: turn.captureError };
        }
        if (!turn.checkpointIds.includes(input.checkpointId)) {
          turn.checkpointIds.push(input.checkpointId);
        }
        if (turn.captureStatus === 'failed' && !turn.expired) {
          // A salvaged checkpoint after a failed start: partial, honest.
          turn.captureStatus = 'partial';
        }
        await this.save(manifest);
        return { status: turn.captureStatus, error: turn.captureError };
      });
    } catch (error) {
      return {
        status: 'failed',
        error: `Checkpoint could not be recorded: ${reasonOf(error)}`,
      };
    }
  }

  /** Record that a shell tool ran; its changes are outside the journal. */
  async markShellUsed(input: {
    sessionId: string; workspace: string; turnIndex: number;
  }): Promise<void> {
    await this.serialized(async () => {
      const manifest = await this.load(input.workspace, input.sessionId);
      const turn = manifest.turns.find(
        entry => entry.turnIndex === input.turnIndex);
      if (!turn || turn.shellUsed) return;
      turn.shellUsed = true;
      await this.save(manifest);
    }).catch(() => undefined);
  }

  /** Persist a capture failure the host observed outside this module. */
  async markCaptureFailure(input: {
    sessionId: string; workspace: string; turnIndex: number; error: string;
  }): Promise<RewindCaptureOutcome> {
    try {
      return await this.serialized(async () => {
        const manifest = await this.load(input.workspace, input.sessionId);
        let turn = manifest.turns.find(
          entry => entry.turnIndex === input.turnIndex);
        if (!turn) {
          turn = {
            turnIndex: input.turnIndex,
            promptPreview: '',
            createdAt: new Date(this.now()).toISOString(),
            workspace: input.workspace,
            checkpointIds: [],
            files: [],
            captureStatus: 'failed',
          };
          manifest.turns.push(turn);
        }
        turn.captureStatus = turn.checkpointIds.length > 0
          ? 'partial' : 'failed';
        turn.captureError = input.error;
        await this.save(manifest);
        return { status: turn.captureStatus, error: turn.captureError };
      });
    } catch (error) {
      return { status: 'failed', error: reasonOf(error) };
    }
  }

  async list(sessionId: string, workspace: string): Promise<RewindList> {
    return this.serialized(async () => {
      const manifest = await this.loadSwept(workspace, sessionId, true);
      return {
        turns: manifest.turns,
        fork: manifest.fork,
        limits: this.limits,
        scopeNote: REWIND_SCOPE_NOTE,
      };
    });
  }

  private async loadCheckpoints(
    sessionId: string,
    refs: CheckpointRef[],
    failed: RewindFailure[],
  ): Promise<LoadedCheckpoint[]> {
    const loaded: LoadedCheckpoint[] = [];
    for (const ref of refs) {
      try {
        const record = await this.checkpointsFor(ref.workspace, sessionId)
          .get(ref.id);
        loaded.push({
          id: record.id,
          workspace: ref.workspace,
          turnIndex: ref.turnIndex,
          status: record.status,
          files: record.files,
        });
      } catch (error) {
        const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
        failed.push({
          file: `checkpoint ${ref.id.slice(0, 8)} (turn ${ref.turnIndex + 1})`,
          reason: missing
            ? 'backup missing (expired or deleted); code cannot be restored'
            : `backup unreadable: ${reasonOf(error)}`,
        });
      }
    }
    return loaded;
  }

  /** Current file state for drift detection (hash compare). */
  private async currentState(file: string): Promise<
    | { kind: 'present'; digest: string | null }
    | { kind: 'missing' }
    | { kind: 'unverifiable'; reason: string }
  > {
    let handle: fs.FileHandle | undefined;
    try {
      // Open first (O_NOFOLLOW refuses symlinks atomically where the
      // platform supports it), then check the opened handle: no
      // path-based check-then-use race on the digest.
      handle = await fs.open(
        file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const opened = await handle.stat();
      if (!opened.isFile()) {
        return { kind: 'unverifiable', reason: 'not a regular file' };
      }
      if (opened.size > REWIND_LIMITS.maxFileBytes) {
        return { kind: 'unverifiable', reason: 'larger than the snapshot limit' };
      }
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(await handle.readFile());
      if (text.includes('\0')) {
        return { kind: 'unverifiable', reason: 'binary content' };
      }
      return { kind: 'present', digest: digest(text) };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { kind: 'missing' };
      if (code === 'ELOOP') {
        return { kind: 'unverifiable', reason: 'symlink target' };
      }
      if (error instanceof TypeError) {
        return { kind: 'unverifiable', reason: 'binary content' };
      }
      return { kind: 'unverifiable', reason: reasonOf(error) };
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private async previewOf(
    sessionId: string,
    refs: CheckpointRef[],
    turnFailures: RewindFailure[],
    turnWarnings: string[] = [],
  ): Promise<{ preview: RewindPreview; records: LoadedCheckpoint[] }> {
    const failed: RewindFailure[] = [...turnFailures];
    const records = await this.loadCheckpoints(sessionId, refs, failed);
    // Per file: earliest pre-turn content and latest journaled result,
    // over checkpoints not already rolled back.
    const byFile = new Map<string, {
      workspace: string;
      before: string | null;
      after: string | null;
    }>();
    const rolledBackFiles = new Map<string, string>();
    for (const record of records) {
      for (const entry of record.files) {
        const label = path.relative(record.workspace, entry.path) || entry.path;
        if (record.status === 'rolled_back') {
          rolledBackFiles.set(entry.path, label);
          continue;
        }
        const existing = byFile.get(entry.path);
        if (existing) existing.after = entry.after;
        else byFile.set(entry.path, {
          workspace: record.workspace, before: entry.before, after: entry.after,
        });
      }
    }
    const preview: RewindPreview = {
      restore: [], remove: [], conflicts: [], conflictReasons: {},
      skipped: [], failed,
      checkpointIds: records
        .filter(record => record.status !== 'rolled_back')
        .map(record => record.id),
      counts: { restored: 0, skipped: 0, failed: 0 },
      warnings: [...turnWarnings],
      scopeNote: REWIND_SCOPE_NOTE,
    };
    for (const [file, state] of byFile) {
      const label = path.relative(state.workspace, file) || file;
      const current = await this.currentState(file);
      const target = digest(state.before);
      const currentDigest = current.kind === 'present'
        ? current.digest
        : current.kind === 'missing' ? null : undefined;
      if (currentDigest !== undefined && currentDigest === target) {
        // Already at the restore target (interrupted rollback, manual
        // revert, or a created file already deleted): skip, not conflict.
        preview.skipped.push(label);
      } else if (current.kind === 'unverifiable') {
        preview.conflicts.push(label);
        preview.conflictReasons[label] =
          `cannot verify current content (${current.reason}); not overwritten`;
      } else if (current.kind === 'missing') {
        preview.conflicts.push(label);
        preview.conflictReasons[label] =
          'deleted outside the checkpoint journal; not recreated silently';
      } else if (currentDigest !== state.after) {
        preview.conflicts.push(label);
        preview.conflictReasons[label] =
          'changed outside the checkpoint journal (external drift)';
      } else if (state.before === null) {
        preview.remove.push(label);
      } else {
        preview.restore.push(label);
      }
    }
    for (const [file, label] of rolledBackFiles) {
      if (!byFile.has(file) && !preview.skipped.includes(label)) {
        preview.skipped.push(label);
      }
    }
    preview.restore.sort();
    preview.remove.sort();
    preview.conflicts.sort();
    preview.skipped.sort();
    preview.counts = {
      restored: preview.restore.length + preview.remove.length,
      skipped: preview.skipped.length,
      failed: preview.failed.length,
    };
    if (preview.conflicts.length > 0) {
      preview.warnings.push(
        'External changes detected on tracked files; rewind is blocked '
        + 'rather than overwriting them.');
    }
    return { preview, records };
  }

  /** Turn-level code-restore failures for turns in a rewind range. */
  private turnFailures(turns: RewindTurnRecord[]): RewindFailure[] {
    const failures: RewindFailure[] = [];
    for (const turn of turns) {
      if (turn.expired) {
        const reason = `snapshot expired (retention: newest `
          + `${this.maxCheckpointsRetained} checkpoints, `
          + `${this.retentionDays} days); code cannot be restored`;
        if (turn.files.length > 0) {
          for (const file of turn.files) failures.push({ file, reason });
        } else {
          failures.push({ file: `turn ${turn.turnIndex + 1}`, reason });
        }
      } else if (turn.captureStatus === 'failed') {
        const reason = turn.captureError
          ?? 'capture failed; No code restore for this turn';
        if (turn.files.length > 0) {
          for (const file of turn.files) failures.push({ file, reason });
        } else {
          failures.push({ file: `turn ${turn.turnIndex + 1}`, reason });
        }
      } else if (turn.captureStatus === 'partial') {
        failures.push({
          file: `turn ${turn.turnIndex + 1}`,
          reason: turn.captureError
            ?? 'capture was partial; some edits may not be restorable',
        });
      }
    }
    return failures;
  }

  private turnWarnings(turns: RewindTurnRecord[]): string[] {
    return turns.filter(turn => turn.shellUsed).map(turn =>
      `Turn ${turn.turnIndex + 1} ran shell commands; shell changes are `
      + 'not captured and will not be rewound.');
  }

  private turnRefs(turns: RewindTurnRecord[]): CheckpointRef[] {
    return turns
      .filter(turn => !turn.expired)
      .flatMap(turn => turn.checkpointIds.map(id => ({
        id, workspace: turn.workspace, turnIndex: turn.turnIndex,
      })));
  }

  async previewTurn(
    sessionId: string, workspace: string, turnIndex: number,
  ): Promise<RewindPreview> {
    return this.serialized(async () => {
      const manifest = await this.loadSwept(workspace, sessionId, true);
      const turns = manifest.turns.filter(turn => turn.turnIndex >= turnIndex);
      const { preview } = await this.previewOf(
        sessionId, this.turnRefs(turns), this.turnFailures(turns),
        this.turnWarnings(turns));
      return preview;
    });
  }

  async previewCheckpoint(
    sessionId: string, workspace: string, checkpointId: string,
  ): Promise<RewindPreview> {
    return this.serialized(async () => {
      const manifest = await this.loadSwept(workspace, sessionId, true);
      const owner = manifest.turns.find(
        turn => turn.checkpointIds.includes(checkpointId));
      if (owner?.expired) {
        const { preview } = await this.previewOf(
          sessionId, [], this.turnFailures([owner]));
        return preview;
      }
      const { preview } = await this.previewOf(sessionId, [{
        id: checkpointId,
        workspace: owner?.workspace ?? workspace,
        turnIndex: owner?.turnIndex ?? 0,
      }], []);
      return preview;
    });
  }

  private async rollbackAll(
    sessionId: string,
    records: LoadedCheckpoint[],
  ): Promise<RewindFailure[]> {
    // Newest first: each rollback expects the file at that checkpoint's
    // journaled result, which the previous (newer) rollback restored.
    const failures: RewindFailure[] = [];
    const live = records.filter(record => record.status !== 'rolled_back');
    for (const record of [...live].reverse()) {
      try {
        await this.checkpointsFor(record.workspace, sessionId)
          .rollback(record.id);
      } catch (error) {
        failures.push({
          file: `checkpoint ${record.id.slice(0, 8)} `
            + `(turn ${record.turnIndex + 1})`,
          reason: reasonOf(error),
        });
      }
    }
    return failures;
  }

  private conflictError(preview: RewindPreview): Error {
    const detail = preview.conflicts
      .map(file => `${file} (${preview.conflictReasons[file] ?? 'conflict'})`)
      .join(', ');
    return new Error(
      `Rewind conflict: ${detail}. Nothing was restored or truncated.`);
  }

  /**
   * Rewind from the target turn onward. Modes (Anthropic menu):
   * both = code + conversation fork, code = files only, conversation =
   * fork only (snapshots for the truncated turns are deleted and that
   * is stated in the result). Known code failures (expired, capture
   * failed, backup missing) ride in the result counts; unexpected
   * rollback failures throw with counts and truncate nothing, so the
   * rewind can be retried. Conversation truncation itself is the
   * caller's step after this returns conversationTruncated=true.
   */
  async applyTurn(input: {
    sessionId: string;
    workspace: string;
    turnIndex: number;
    retainedTurns: number;
    mode?: RewindMode;
  }): Promise<RewindResult> {
    const mode = input.mode ?? 'both';
    return this.serialized(async () => {
      const manifest = await this.loadSwept(
        input.workspace, input.sessionId, false);
      const turns = manifest.turns.filter(
        turn => turn.turnIndex >= input.turnIndex);
      const { preview, records } = await this.previewOf(
        input.sessionId, this.turnRefs(turns), this.turnFailures(turns),
        this.turnWarnings(turns));

      if (mode === 'conversation') {
        const warnings = [
          'Code was not restored (conversation-only rewind).',
          REWIND_SCOPE_NOTE,
        ];
        for (const turn of turns) {
          for (const id of turn.checkpointIds) {
            try {
              await this.checkpointsFor(turn.workspace, input.sessionId)
                .delete(id);
            } catch (error) {
              warnings.push(
                `Snapshot ${id.slice(0, 8)} could not be deleted: `
                + reasonOf(error));
            }
          }
        }
        manifest.turns = manifest.turns.filter(
          turn => turn.turnIndex < input.turnIndex);
        manifest.fork = {
          turnIndex: input.turnIndex,
          retainedTurns: input.retainedTurns,
          at: new Date(this.now()).toISOString(),
        };
        await this.save(manifest);
        const tracked = new Set(turns.flatMap(turn => turn.files));
        return {
          ...preview,
          restore: [], remove: [], conflicts: [], conflictReasons: {},
          skipped: [...tracked].sort(),
          failed: [],
          counts: { restored: 0, skipped: tracked.size, failed: 0 },
          warnings,
          mode,
          conversationTruncated: true,
        };
      }

      if (preview.conflicts.length > 0) throw this.conflictError(preview);
      const rollbackFailures = await this.rollbackAll(input.sessionId, records);
      if (rollbackFailures.length > 0) {
        const failed = [...preview.failed, ...rollbackFailures];
        throw new Error(
          `Rewind incomplete: restored up to ${preview.counts.restored}, `
          + `skipped ${preview.counts.skipped}, failed ${failed.length} `
          + `(${failed.map(entry => `${entry.file}: ${entry.reason}`).join('; ')}). `
          + 'Nothing was truncated; fix the cause and retry.');
      }
      if (mode === 'code') {
        return { ...preview, mode, conversationTruncated: false };
      }
      manifest.turns = manifest.turns.filter(
        turn => turn.turnIndex < input.turnIndex);
      manifest.fork = {
        turnIndex: input.turnIndex,
        retainedTurns: input.retainedTurns,
        at: new Date(this.now()).toISOString(),
      };
      await this.save(manifest);
      return { ...preview, mode, conversationTruncated: true };
    });
  }

  /** Diff-card revert: one checkpoint, no conversation truncation.
   * Zero restored with failures is an explicit error, never success. */
  async applyCheckpoint(
    sessionId: string, workspace: string, checkpointId: string,
  ): Promise<RewindResult> {
    return this.serialized(async () => {
      const manifest = await this.loadSwept(workspace, sessionId, false);
      const owner = manifest.turns.find(
        turn => turn.checkpointIds.includes(checkpointId));
      const refs = owner?.expired ? [] : [{
        id: checkpointId,
        workspace: owner?.workspace ?? workspace,
        turnIndex: owner?.turnIndex ?? 0,
      }];
      const failures = owner?.expired ? this.turnFailures([owner]) : [];
      const { preview, records } = await this.previewOf(
        sessionId, refs, failures);
      if (preview.conflicts.length > 0) throw this.conflictError(preview);
      if (preview.counts.restored === 0 && preview.failed.length > 0) {
        throw new Error(
          `No files were restored: ${preview.failed.length} failed `
          + `(${preview.failed.map(entry => `${entry.file}: ${entry.reason}`).join('; ')}).`);
      }
      const rollbackFailures = await this.rollbackAll(sessionId, records);
      if (rollbackFailures.length > 0) {
        const failed = [...preview.failed, ...rollbackFailures];
        throw new Error(
          `Couldn't restore ${failed.length} files: `
          + failed.map(entry => `${entry.file}: ${entry.reason}`).join('; '));
      }
      return { ...preview, mode: 'code', conversationTruncated: false };
    });
  }
}
