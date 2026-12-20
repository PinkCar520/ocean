import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Checkpoints } from '@ocean/core/checkpoints';
import { atomicWriteFile } from '@ocean/core/file-system';

/**
 * Turn-level checkpoint rewind for Desktop local sessions (#5).
 *
 * Mechanism (Anthropic file-history shaped, not per-file revert): the
 * write tools already journal every file change as a checkpoint under
 * ~/.ocean/checkpoints, capturing the file's pre-write content before
 * the first edit of a turn touches it. This module records, per local
 * turn, which checkpoints that turn produced (manifest under
 * ~/.ocean/rewind), so rewinding to a turn rolls back that turn's and
 * later turns' checkpoints newest-first, restoring each file to its
 * state before the target turn. Files created by the write tools in
 * those turns are deleted; files outside the snapshots (created by
 * shell commands or by hand) are never deleted. A file whose current
 * content matches neither the journal nor the restore target is a
 * conflict: the whole rewind refuses instead of overwriting an
 * external edit.
 *
 * Explicit limits, mirrored in the confirm dialog: snapshots cover
 * write-tool edits only (shell/external changes are not captured),
 * one file up to 2 MB, one tool change up to 20 files, one checkpoint
 * record up to 24 MB, and the manifest keeps the newest 200 turns.
 */
export const REWIND_LIMITS = {
  maxFileBytes: 2 * 1024 * 1024,
  maxFilesPerChange: 20,
  maxCheckpointBytes: 24 * 1024 * 1024,
  maxTurnsRetained: 200,
} as const;

export interface RewindTurnRecord {
  turnIndex: number;
  promptPreview: string;
  createdAt: string;
  /** Effective workspace the turn ran in (worktree path when isolated). */
  workspace: string;
  checkpointIds: string[];
  /** Workspace-relative files the turn's checkpoints touched. */
  files: string[];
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
  limits: typeof REWIND_LIMITS;
}

export interface RewindPreview {
  /** Files restored to their pre-turn content. */
  restore: string[];
  /** Files deleted because the snapshot says they did not exist. */
  remove: string[];
  /** Files changed outside the journal; rewind refuses while non-empty. */
  conflicts: string[];
  checkpointIds: string[];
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
  status: string;
  files: CheckpointFileEntry[];
}

const digest = (value: string | null): string | null =>
  value === null ? null : createHash('sha256').update(value).digest('hex');

const keyOf = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

export class DesktopLocalRewind {
  /** Serialize manifest read-modify-write per session. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly home: string,
    private readonly userId: string,
  ) {}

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
      return parsed;
    } catch {
      return empty;
    }
  }

  private async save(manifest: RewindManifest): Promise<void> {
    manifest.turns = manifest.turns
      .sort((a, b) => a.turnIndex - b.turnIndex)
      .slice(-REWIND_LIMITS.maxTurnsRetained);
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

  /** Open the turn's checkpoint record before the run starts. */
  async beginTurn(input: {
    sessionId: string;
    /** Bound workspace; the manifest is keyed by it. */
    workspace: string;
    /** Effective run workspace (worktree path when isolated). */
    effectiveWorkspace: string;
    turnIndex: number;
    prompt: string;
  }): Promise<void> {
    await this.serialized(async () => {
      const manifest = await this.load(input.workspace, input.sessionId);
      const existing = manifest.turns.find(turn => turn.turnIndex === input.turnIndex);
      if (existing) {
        existing.workspace = input.effectiveWorkspace;
      } else {
        manifest.turns.push({
          turnIndex: input.turnIndex,
          promptPreview: input.prompt.trim().split(/\r?\n/, 1)[0].slice(0, 80),
          createdAt: new Date().toISOString(),
          workspace: input.effectiveWorkspace,
          checkpointIds: [],
          files: [],
        });
      }
      await this.save(manifest);
    });
  }

  /** Attach one write-tool checkpoint to its turn as it is produced. */
  async recordCheckpoint(input: {
    sessionId: string;
    workspace: string;
    turnIndex: number;
    checkpointId: string;
    filePath?: string;
  }): Promise<void> {
    await this.serialized(async () => {
      const manifest = await this.load(input.workspace, input.sessionId);
      const turn = manifest.turns.find(entry => entry.turnIndex === input.turnIndex);
      if (!turn) return;
      if (!turn.checkpointIds.includes(input.checkpointId)) {
        turn.checkpointIds.push(input.checkpointId);
      }
      if (input.filePath && !turn.files.includes(input.filePath)) {
        turn.files.push(input.filePath);
      }
      await this.save(manifest);
    });
  }

  async list(sessionId: string, workspace: string): Promise<RewindList> {
    return this.serialized(async () => {
      const manifest = await this.load(workspace, sessionId);
      return { turns: manifest.turns, fork: manifest.fork, limits: REWIND_LIMITS };
    });
  }

  private checkpointsFor(workspace: string, sessionId: string): Checkpoints {
    return new Checkpoints(
      { cwd: workspace, userId: this.userId, sessionId },
      this.home,
    );
  }

  private async loadCheckpoints(
    sessionId: string,
    refs: Array<{ id: string; workspace: string }>,
  ): Promise<LoadedCheckpoint[]> {
    const loaded: LoadedCheckpoint[] = [];
    for (const ref of refs) {
      const record = await this.checkpointsFor(ref.workspace, sessionId).get(ref.id);
      loaded.push({
        id: record.id,
        workspace: ref.workspace,
        status: record.status,
        files: record.files,
      });
    }
    return loaded;
  }

  /** Current content digest, or 'conflict' when it cannot be verified
   * (binary, oversized, symlink): unverifiable is never overwritten. */
  private async currentDigest(file: string): Promise<string | null | 'conflict'> {
    let handle: fs.FileHandle | undefined;
    try {
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink()
        || info.size > REWIND_LIMITS.maxFileBytes) return 'conflict';
      // Read through the opened handle and verify it is the same file
      // the lstat checked, so a swapped path cannot race the digest.
      handle = await fs.open(file, 'r');
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== info.dev
        || opened.ino !== info.ino
        || opened.size > REWIND_LIMITS.maxFileBytes) return 'conflict';
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(await handle.readFile());
      if (text.includes('\0')) return 'conflict';
      return digest(text);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      return 'conflict';
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private async previewOf(
    sessionId: string,
    refs: Array<{ id: string; workspace: string }>,
  ): Promise<RewindPreview> {
    const records = await this.loadCheckpoints(sessionId, refs);
    // Per file: earliest pre-turn content and latest journaled result,
    // over checkpoints not already rolled back.
    const byFile = new Map<string, {
      workspace: string;
      before: string | null;
      after: string | null;
      /** Every touching checkpoint is interrupted (prepared/rolling_back),
       * so a file already at its target is resumable, not a conflict. */
      interruptedOnly: boolean;
    }>();
    for (const record of records) {
      if (record.status === 'rolled_back') continue;
      for (const entry of record.files) {
        const existing = byFile.get(entry.path);
        if (existing) {
          existing.after = entry.after;
          existing.interruptedOnly &&= record.status !== 'applied';
        } else byFile.set(entry.path, {
          workspace: record.workspace, before: entry.before, after: entry.after,
          interruptedOnly: record.status !== 'applied',
        });
      }
    }
    const preview: RewindPreview = {
      restore: [], remove: [], conflicts: [],
      checkpointIds: records
        .filter(record => record.status !== 'rolled_back')
        .map(record => record.id),
    };
    for (const [file, state] of byFile) {
      const label = path.relative(state.workspace, file) || file;
      const current = await this.currentDigest(file);
      const target = digest(state.before);
      if (current === target && state.interruptedOnly) continue;
      if (current === 'conflict' || current !== state.after) {
        preview.conflicts.push(label);
      } else if (state.before === null) {
        preview.remove.push(label);
      } else {
        preview.restore.push(label);
      }
    }
    preview.restore.sort();
    preview.remove.sort();
    preview.conflicts.sort();
    return preview;
  }

  private turnRefs(
    manifest: RewindManifest, turnIndex: number,
  ): Array<{ id: string; workspace: string }> {
    return manifest.turns
      .filter(turn => turn.turnIndex >= turnIndex)
      .flatMap(turn => turn.checkpointIds.map(id => ({ id, workspace: turn.workspace })));
  }

  async previewTurn(
    sessionId: string, workspace: string, turnIndex: number,
  ): Promise<RewindPreview> {
    const manifest = await this.load(workspace, sessionId);
    return this.previewOf(sessionId, this.turnRefs(manifest, turnIndex));
  }

  async previewCheckpoint(
    sessionId: string, workspace: string, checkpointId: string,
  ): Promise<RewindPreview> {
    const manifest = await this.load(workspace, sessionId);
    const owner = manifest.turns.find(turn => turn.checkpointIds.includes(checkpointId));
    return this.previewOf(sessionId, [{
      id: checkpointId, workspace: owner?.workspace ?? workspace,
    }]);
  }

  private async rollbackAll(
    sessionId: string,
    refs: Array<{ id: string; workspace: string }>,
  ): Promise<void> {
    // Newest first: each rollback expects the file at that checkpoint's
    // journaled result, which the previous (newer) rollback restored.
    for (const ref of [...refs].reverse()) {
      await this.checkpointsFor(ref.workspace, sessionId).rollback(ref.id);
    }
  }

  /**
   * Roll back every checkpoint from the target turn onward and mark
   * the fork. History truncation is the caller's step, after this
   * succeeds, so a conflict leaves files and conversation untouched.
   */
  async applyTurn(input: {
    sessionId: string;
    workspace: string;
    turnIndex: number;
    retainedTurns: number;
  }): Promise<RewindPreview> {
    return this.serialized(async () => {
      const manifest = await this.load(input.workspace, input.sessionId);
      const refs = this.turnRefs(manifest, input.turnIndex);
      const preview = await this.previewOf(input.sessionId, refs);
      if (preview.conflicts.length > 0) {
        throw new Error(
          `Rewind conflict: ${preview.conflicts.join(', ')} changed outside the checkpoint journal.`,
        );
      }
      await this.rollbackAll(input.sessionId, refs);
      manifest.turns = manifest.turns.filter(turn => turn.turnIndex < input.turnIndex);
      manifest.fork = {
        turnIndex: input.turnIndex,
        retainedTurns: input.retainedTurns,
        at: new Date().toISOString(),
      };
      await this.save(manifest);
      return preview;
    });
  }

  /** Diff-card revert: the same checkpoint rollback, one checkpoint,
   * no conversation truncation. */
  async applyCheckpoint(
    sessionId: string, workspace: string, checkpointId: string,
  ): Promise<RewindPreview> {
    return this.serialized(async () => {
      const manifest = await this.load(workspace, sessionId);
      const owner = manifest.turns.find(turn => turn.checkpointIds.includes(checkpointId));
      const refs = [{ id: checkpointId, workspace: owner?.workspace ?? workspace }];
      const preview = await this.previewOf(sessionId, refs);
      if (preview.conflicts.length > 0) {
        throw new Error(
          `Rewind conflict: ${preview.conflicts.join(', ')} changed outside the checkpoint journal.`,
        );
      }
      await this.rollbackAll(sessionId, refs);
      return preview;
    });
  }
}
