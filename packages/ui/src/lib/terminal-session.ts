import type {
  LocalSessionBridge, LocalTerminalEvent, LocalTerminalSnapshot,
} from './local-session';

/**
 * Terminal session ownership, deliberately outside React.
 *
 * A shell belongs to a chat session, not to a mounted pane: tab
 * switches hide the pane, session switches re-point it, and React
 * StrictMode mounts effects twice in development. None of those may
 * kill the shell (the previous pane killed on unmount, so a
 * StrictMode remount showed `shell exited: SIGTERM` and never
 * restarted). The shell ends only when the user closes the terminal
 * tab, restarts it, the bound workspace changes, the shell exits on
 * its own, or the app quits (the host disposes every PTY then).
 *
 * Output is buffered here (raw, ANSI intact) so a remounted pane can
 * replay scrollback into a fresh emulator; the host keeps the same
 * buffer so a renderer reload can reattach by deterministic id.
 */

export type TerminalStatus = 'starting' | 'running' | 'exited' | 'error';

export interface TerminalSessionState {
  status: TerminalStatus;
  /** Raw output (ANSI intact), capped; replayed on pane attach. */
  buffer: string;
  exitCode: number | null;
  signal: string | null;
  error: string | null;
  shell: string | null;
  cwd: string | null;
}

type Listener = (state: TerminalSessionState, chunk: string | null) => void;

const MAX_BUFFER_CHARS = 2_000_000;
const WRITE_CHUNK_CHARS = 16_384;
const MAX_QUEUED_INPUT_CHARS = 65_536;

/** Deterministic host id for a session key, stable across reloads so
 *  the host snapshot can reattach the same PTY. FNV-1a; collisions
 *  only merge two sessions' terminals, and the workspace check in
 *  `ensure` restarts on mismatch instead of mixing workspaces. */
export function terminalIdForKey(key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `term-${hash.toString(36)}-${key.length.toString(36)}`;
}

/** Host errors cross IPC with a transport prefix; the pane shows
 *  the host's own message, not the plumbing. */
export function normalizeTerminalError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function trimBuffer(buffer: string): string {
  if (buffer.length <= MAX_BUFFER_CHARS) return buffer;
  const cut = buffer.length - MAX_BUFFER_CHARS;
  // Drop to the next line boundary so replay never starts mid-escape
  // or mid-line more than necessary.
  const newline = buffer.indexOf('\n', cut);
  return newline === -1 ? buffer.slice(cut) : buffer.slice(newline + 1);
}

interface Entry {
  key: string;
  id: string;
  workspace: string;
  bridge: LocalSessionBridge;
  state: TerminalSessionState;
  listeners: Set<Listener>;
  startPromise: Promise<void> | null;
  queuedInput: string;
  cols: number;
  rows: number;
  generation: number;
  restarting: boolean;
  formatExit: (code: string) => string;
  disposed: boolean;
}

const initialState = (): TerminalSessionState => ({
  status: 'starting', buffer: '', exitCode: null, signal: null,
  error: null, shell: null, cwd: null,
});

export class TerminalSessionStore {
  private readonly entries = new Map<string, Entry>();
  private readonly exitListeners = new Set<(key: string) => void>();
  private unsubscribeBridge: (() => void) | null = null;
  private bridgeForEvents: LocalSessionBridge | null = null;

  /** Attach (or create) the session for `key` and make sure a shell
   *  is running in `workspace`. Idempotent: concurrent calls share
   *  one start, a running shell is left alone, an exited shell stays
   *  exited until `restart` (no auto-restart loop for a broken rc). */
  ensure(
    key: string,
    bridge: LocalSessionBridge,
    workspace: string,
    formatExit: (code: string) => string,
    dims?: { cols: number; rows: number },
  ): TerminalSessionState {
    let entry = this.entries.get(key);
    if (entry && (entry.workspace !== workspace || entry.disposed)) {
      // The session was re-bound to another folder: the old shell's
      // cwd/env belong to the old workspace, so it must not carry
      // over. Kill it and start fresh in the new workspace.
      this.disposeEntry(entry, true);
      entry = undefined;
    }
    if (!entry) {
      entry = {
        key, id: terminalIdForKey(key), workspace, bridge,
        state: initialState(), listeners: new Set(),
        startPromise: null, queuedInput: '', cols: 80, rows: 24, generation: 0, restarting: false,
        formatExit, disposed: false,
      };
      this.entries.set(key, entry);
    }
    entry.bridge = bridge;
    entry.formatExit = formatExit;
    if (dims && entry.state.status === 'starting' && !entry.startPromise) {
      // First attach knows the real pane size; start the PTY at that
      // size so the first prompt does not wrap at a default width.
      entry.cols = Math.max(2, Math.min(500, Math.floor(dims.cols)));
      entry.rows = Math.max(1, Math.min(300, Math.floor(dims.rows)));
    }
    this.listenToBridge(bridge);
    if (entry.state.status === 'starting' && !entry.startPromise) {
      entry.startPromise = this.start(entry).finally(() => {
        entry.startPromise = null;
      });
    }
    return entry.state;
  }

  state(key: string): TerminalSessionState | null {
    return this.entries.get(key)?.state ?? null;
  }

  /** Observe natural shell exits even when the terminal pane is unmounted. */
  onExit(key: string, listener: () => void): () => void {
    const receive = (exitedKey: string) => { if (exitedKey === key) listener(); };
    this.exitListeners.add(receive);
    const state = this.state(key);
    if (state?.status === 'exited' && !state.signal) listener();
    return () => { this.exitListeners.delete(receive); };
  }

  subscribe(key: string, listener: Listener): () => void {
    const entry = this.entries.get(key);
    if (!entry) return () => undefined;
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }

  /** Explicit restart after exit/error, or to get a fresh shell.
   *  Scrollback is kept; the new shell's prompt follows it. */
  restart(key: string): void {
    const entry = this.entries.get(key);
    if (!entry || entry.disposed) return;
    const wasRunning = entry.state.status === 'running'
      || entry.state.status === 'starting';
    entry.restarting = true;
    entry.state = {
      ...entry.state, status: 'starting', exitCode: null,
      signal: null, error: null,
    };
    this.emit(entry, null);
    const begin = () => {
      if (entry.disposed) return;
      entry.startPromise = this.start(entry, true).finally(() => {
        entry.startPromise = null;
      });
    };
    if (wasRunning && entry.bridge.killLocalTerminal) {
      // Wait for the old shell to actually die before starting the
      // new one under the same id; the exit event would otherwise
      // race the fresh start. The host start is idempotent per id,
      // so a kill that already landed is harmless.
      void entry.bridge.killLocalTerminal(entry.id)
        .catch(() => undefined)
        .then(() => this.waitForExit(entry))
        .then(begin);
    } else {
      begin();
    }
  }

  /** A draft became a real session: keep the same shell and
   *  scrollback under the session's key instead of orphaning it. */
  renameKey(oldKey: string, newKey: string): void {
    if (oldKey === newKey) return;
    const entry = this.entries.get(oldKey);
    if (!entry || this.entries.has(newKey)) return;
    this.entries.delete(oldKey);
    entry.key = newKey;
    this.entries.set(newKey, entry);
  }

  /** The user closed the terminal tab: end the shell and forget the
   *  session. Reopening starts a fresh shell with empty scrollback. */
  close(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.disposeEntry(entry, true);
  }

  write(key: string, data: string): void {
    const entry = this.entries.get(key);
    if (!entry || entry.disposed || !data) return;
    if (entry.state.status !== 'running') {
      // Typing while the shell starts is queued, not dropped; after
      // exit/error input is ignored (the pane offers restart).
      if (entry.state.status === 'starting') {
        entry.queuedInput = (entry.queuedInput + data)
          .slice(-MAX_QUEUED_INPUT_CHARS);
      }
      return;
    }
    void this.writeChunks(entry, data);
  }

  resize(key: string, cols: number, rows: number): void {
    const entry = this.entries.get(key);
    if (!entry || entry.disposed) return;
    const nextCols = Math.max(2, Math.min(500, Math.floor(cols)));
    const nextRows = Math.max(1, Math.min(300, Math.floor(rows)));
    if (nextCols === entry.cols && nextRows === entry.rows) return;
    entry.cols = nextCols;
    entry.rows = nextRows;
    if (entry.state.status === 'running') {
      void entry.bridge.resizeLocalTerminal?.(entry.id, nextCols, nextRows)
        .catch(() => undefined);
    }
  }

  private async start(entry: Entry, force = false): Promise<void> {
    try {
      // Renderer-reload reattach: if the host still holds this id,
      // adopt its buffer/status instead of spawning a second shell.
      if (!force && entry.bridge.snapshotLocalTerminal) {
        const snapshot = await entry.bridge
          .snapshotLocalTerminal(entry.id).catch(() => null);
        if (entry.disposed) return;
        if (snapshot && snapshot.cwd === entry.workspace) {
          this.adoptSnapshot(entry, snapshot);
          if (snapshot.status === 'running') {
            await entry.bridge.resizeLocalTerminal?.(
              entry.id, entry.cols, entry.rows).catch(() => undefined);
            this.flushQueued(entry);
          }
          return;
        }
        if (snapshot) {
          // Same id, different workspace (hash collision or rebind):
          // end that shell before starting ours under the id.
          await entry.bridge.killLocalTerminal?.(entry.id)
            .catch(() => undefined);
          await this.waitForExit(entry, snapshot);
        }
      }
      const started = await entry.bridge.startLocalTerminal!({
        id: entry.id, workspace: entry.workspace,
        cols: entry.cols, rows: entry.rows,
      });
      if (entry.disposed) {
        void entry.bridge.killLocalTerminal?.(entry.id)
          .catch(() => undefined);
        return;
      }
      entry.restarting = false;
      if (started.generation) entry.generation = started.generation;
      entry.state = {
        ...entry.state, status: 'running', error: null,
        shell: started.shell, cwd: started.cwd,
        // A reattached shell returns its scrollback (authoritative);
        // a fresh shell returns empty and must not erase the
        // scrollback kept across a restart.
        buffer: started.buffer
          ? trimBuffer(started.buffer) : entry.state.buffer,
      };
      this.emit(entry, null);
      this.flushQueued(entry);
    } catch (err) {
      if (entry.disposed) return;
      entry.restarting = false;
      entry.state = {
        ...entry.state, status: 'error',
        error: normalizeTerminalError(err),
      };
      this.emit(entry, null);
    }
  }

  private adoptSnapshot(entry: Entry, snapshot: LocalTerminalSnapshot): void {
    if (snapshot.generation) entry.generation = snapshot.generation;
    entry.state = {
      status: snapshot.status === 'exited' && snapshot.signal ? 'error' : snapshot.status,
      buffer: trimBuffer(snapshot.buffer),
      exitCode: snapshot.exitCode, signal: snapshot.signal,
      error: snapshot.signal, shell: snapshot.shell, cwd: snapshot.cwd,
    };
    this.emit(entry, null);
  }

  private waitForExit(
    entry: Entry, snapshot?: LocalTerminalSnapshot,
  ): Promise<void> {
    if (snapshot && snapshot.status !== 'running') return Promise.resolve();
    if (!snapshot && entry.state.status !== 'running'
      && entry.state.status !== 'starting') return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 3_500);
      const check = () => {
        // The host removes the session on exit; poll the snapshot
        // when available, else rely on the exit event flipping us.
        if (entry.disposed || entry.state.status === 'exited'
          || entry.state.status === 'error') {
          clearTimeout(timer);
          resolve();
          return;
        }
        if (entry.bridge.snapshotLocalTerminal) {
          void entry.bridge.snapshotLocalTerminal(entry.id)
            .then((snap) => {
              if (!snap || snap.status !== 'running') {
                clearTimeout(timer);
                resolve();
              } else {
                setTimeout(check, 100);
              }
            })
            .catch(() => setTimeout(check, 100));
        } else {
          setTimeout(check, 100);
        }
      };
      check();
    });
  }

  private flushQueued(entry: Entry): void {
    if (!entry.queuedInput) return;
    const data = entry.queuedInput;
    entry.queuedInput = '';
    void this.writeChunks(entry, data);
  }

  private async writeChunks(entry: Entry, data: string): Promise<void> {
    // The host caps one IPC write; large pastes go in slices, in
    // order, so bracketed-paste markers stay intact.
    for (let i = 0; i < data.length; i += WRITE_CHUNK_CHARS) {
      if (entry.disposed || entry.state.status !== 'running') return;
      try {
        await entry.bridge.writeLocalTerminal?.(
          entry.id, data.slice(i, i + WRITE_CHUNK_CHARS));
      } catch (err) {
        // A write racing natural exit is not an error state; the
        // exit event owns the final status.
        if (!entry.disposed && entry.state.status === 'running') {
          entry.state = {
            ...entry.state, status: 'error',
            error: normalizeTerminalError(err),
          };
          this.emit(entry, null);
        }
        return;
      }
    }
  }

  private listenToBridge(bridge: LocalSessionBridge): void {
    if (this.bridgeForEvents === bridge && this.unsubscribeBridge) return;
    this.unsubscribeBridge?.();
    this.bridgeForEvents = bridge;
    this.unsubscribeBridge = bridge.onLocalTerminalEvent?.(
      ({ id, event }) => this.onHostEvent(id, event)) ?? null;
  }

  private onHostEvent(id: string, event: LocalTerminalEvent): void {
    for (const entry of this.entries.values()) {
      if (entry.id !== id || entry.disposed) continue;
      // Late events from a replaced shell must not touch the new one.
      if (event.generation !== undefined && entry.generation
        && event.generation < entry.generation) continue;
      if (event.type === 'data') {
        entry.state = {
          ...entry.state,
          buffer: trimBuffer(entry.state.buffer + event.data),
        };
        this.emit(entry, event.data);
      } else if (event.type === 'exit') {
        if (entry.state.status === 'exited') return;
        // A restart's own kill is not a shell exit to report.
        if (entry.restarting) return;
        const line = `\r\n[${entry.formatExit(
          String(event.exitCode ?? event.signal ?? '?'))}]\r\n`;
        entry.state = {
          ...entry.state, status: event.signal ? 'error' : 'exited',
          exitCode: event.exitCode, signal: event.signal,
          error: event.signal ? event.signal : null,
          buffer: trimBuffer(entry.state.buffer + line),
        };
        this.emit(entry, line);
        if (!event.signal) {
          for (const listener of [...this.exitListeners]) listener(entry.key);
        }
      } else {
        entry.state = {
          ...entry.state, status: 'error', error: event.message,
        };
        this.emit(entry, null);
      }
      return;
    }
  }

  private emit(entry: Entry, chunk: string | null): void {
    for (const listener of [...entry.listeners]) {
      listener(entry.state, chunk);
    }
  }

  private disposeEntry(entry: Entry, kill: boolean): void {
    entry.disposed = true;
    entry.listeners.clear();
    this.entries.delete(entry.key);
    if (kill) {
      void entry.bridge.killLocalTerminal?.(entry.id)
        .catch(() => undefined);
    }
    if (this.entries.size === 0) {
      this.unsubscribeBridge?.();
      this.unsubscribeBridge = null;
      this.bridgeForEvents = null;
    }
  }
}

/** The one store for the renderer; panes attach by session key. */
export const terminalSessions = new TerminalSessionStore();
