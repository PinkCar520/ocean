import { describe, expect, it, vi } from 'vitest';
import { TerminalSessionStore, terminalIdForKey } from './terminal-session';
import type {
  LocalSessionBridge, LocalTerminalEvent, LocalTerminalSnapshot,
} from './local-session';

const formatExit = (code: string) => `exited ${code}, Enter to restart`;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeBridge() {
  let listener: ((payload: { id: string; event: LocalTerminalEvent }) => void)
    | null = null;
  const snapshots = new Map<string, LocalTerminalSnapshot>();
  const bridge = {
    localChat: async () => undefined,
    cancelLocalChat: async () => undefined,
    respondLocalApproval: async () => true,
    onLocalChatEvent: () => () => undefined,
    startLocalTerminal: vi.fn(async (request: {
      id: string; workspace: string; cols?: number; rows?: number;
    }) => ({
      id: request.id, shell: '/bin/zsh', cwd: request.workspace,
      buffer: '', generation: 1,
    })),
    writeLocalTerminal: vi.fn(async () => undefined),
    resizeLocalTerminal: vi.fn(async () => undefined),
    killLocalTerminal: vi.fn(async () => undefined),
    snapshotLocalTerminal: vi.fn(
      async (id: string) => snapshots.get(id) ?? null),
    onLocalTerminalEvent: (
      next: (payload: { id: string; event: LocalTerminalEvent }) => void,
    ) => {
      listener = next;
      return () => { listener = null; };
    },
  } satisfies LocalSessionBridge;
  return {
    bridge, snapshots,
    emit: (id: string, event: LocalTerminalEvent) => listener?.({ id, event }),
  };
}

describe('terminal session store', () => {
  it('ensure is idempotent: StrictMode double-mount starts one shell', async () => {
    const { bridge } = fakeBridge();
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit, { cols: 100, rows: 30 });
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    expect(bridge.startLocalTerminal).toHaveBeenCalledTimes(1);
    expect(bridge.startLocalTerminal).toHaveBeenCalledWith({
      id: terminalIdForKey('s1'), workspace: '/repo', cols: 100, rows: 30,
    });
    expect(store.state('s1')?.status).toBe('running');
    expect(bridge.killLocalTerminal).not.toHaveBeenCalled();
  });

  it('buffers output while detached and replays it on reattach', async () => {
    const { bridge, emit } = fakeBridge();
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    const id = terminalIdForKey('s1');
    emit(id, { type: 'data', data: 'hello\r\n', generation: 1 });
    // No subscriber (pane unmounted / other session): output is
    // kept, and the shell is not killed.
    emit(id, { type: 'data', data: 'world\r\n', generation: 1 });
    expect(store.state('s1')?.buffer).toBe('hello\r\nworld\r\n');
    expect(bridge.killLocalTerminal).not.toHaveBeenCalled();
    const chunks: Array<string | null> = [];
    store.subscribe('s1', (_state, chunk) => chunks.push(chunk));
    emit(id, { type: 'data', data: 'again\r\n', generation: 1 });
    expect(chunks).toEqual(['again\r\n']);
  });

  it('exit stays exited with a restart line; restart starts fresh', async () => {
    const { bridge, emit } = fakeBridge();
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    emit(terminalIdForKey('s1'),
      { type: 'exit', exitCode: 0, signal: null, generation: 1 });
    expect(store.state('s1')?.status).toBe('exited');
    expect(store.state('s1')?.buffer).toContain('[exited 0, Enter to restart]');
    // Re-ensure (tab reopen) does not auto-restart a dead shell.
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    expect(bridge.startLocalTerminal).toHaveBeenCalledTimes(1);
    store.restart('s1');
    await tick();
    expect(bridge.startLocalTerminal).toHaveBeenCalledTimes(2);
    expect(store.state('s1')?.status).toBe('running');
    expect(store.state('s1')?.buffer).toContain('[exited 0');
  });

  it('close kills and forgets; reopening starts a fresh shell', async () => {
    const { bridge } = fakeBridge();
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    store.close('s1');
    expect(bridge.killLocalTerminal)
      .toHaveBeenCalledWith(terminalIdForKey('s1'));
    expect(store.state('s1')).toBeNull();
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    expect(bridge.startLocalTerminal).toHaveBeenCalledTimes(2);
    expect(store.state('s1')?.buffer).toBe('');
  });

  it('workspace rebind kills the old shell and starts in the new folder', async () => {
    const { bridge } = fakeBridge();
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo-a', formatExit);
    await tick();
    store.ensure('s1', bridge, '/repo-b', formatExit);
    await tick();
    expect(bridge.killLocalTerminal).toHaveBeenCalledTimes(1);
    expect(bridge.startLocalTerminal).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspace: '/repo-b' }));
  });

  it('sessions are isolated and draft rename keeps the shell', async () => {
    const { bridge, emit } = fakeBridge();
    const store = new TerminalSessionStore();
    store.ensure('draft:/repo', bridge, '/repo', formatExit);
    store.ensure('s2', bridge, '/repo', formatExit);
    await tick();
    emit(terminalIdForKey('s2'),
      { type: 'data', data: 'for s2\r\n', generation: 1 });
    expect(store.state('draft:/repo')?.buffer).toBe('');
    expect(store.state('s2')?.buffer).toBe('for s2\r\n');
    store.renameKey('draft:/repo', 's1');
    expect(store.state('draft:/repo')).toBeNull();
    expect(store.state('s1')?.status).toBe('running');
    expect(bridge.killLocalTerminal).not.toHaveBeenCalled();
  });

  it('reattaches a host snapshot after renderer reload', async () => {
    const { bridge, snapshots } = fakeBridge();
    const id = terminalIdForKey('s1');
    snapshots.set(id, {
      id, status: 'running', shell: '/bin/zsh', cwd: '/repo',
      cols: 80, rows: 24, buffer: 'before reload\r\n',
      exitCode: null, signal: null, generation: 7,
    });
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit, { cols: 120, rows: 40 });
    await tick();
    expect(bridge.startLocalTerminal).not.toHaveBeenCalled();
    expect(store.state('s1')?.status).toBe('running');
    expect(store.state('s1')?.buffer).toBe('before reload\r\n');
    expect(bridge.resizeLocalTerminal).toHaveBeenCalledWith(id, 120, 40);
  });

  it('start failure lands in error state, retry restarts', async () => {
    const { bridge } = fakeBridge();
    bridge.startLocalTerminal
      .mockRejectedValueOnce(new Error('native PTY module failed to load'));
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    expect(store.state('s1')?.status).toBe('error');
    expect(store.state('s1')?.error).toContain('native PTY');
    store.restart('s1');
    await tick();
    expect(store.state('s1')?.status).toBe('running');
  });

  it('input typed while starting is queued; Ctrl+C goes through as data', async () => {
    const { bridge } = fakeBridge();
    let release: (() => void) | null = null;
    bridge.startLocalTerminal.mockImplementationOnce(
      (request: { id: string; workspace: string }) => new Promise((resolve) => {
        release = () => resolve({
          id: request.id, shell: '/bin/zsh', cwd: request.workspace,
          buffer: '', generation: 1,
        });
      }));
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit);
    store.write('s1', 'echo hi\r');
    await tick();
    expect(bridge.writeLocalTerminal).not.toHaveBeenCalled();
    release!();
    await tick();
    expect(bridge.writeLocalTerminal)
      .toHaveBeenCalledWith(terminalIdForKey('s1'), 'echo hi\r');
    store.write('s1', '\x03');
    await tick();
    expect(bridge.writeLocalTerminal)
      .toHaveBeenLastCalledWith(terminalIdForKey('s1'), '\x03');
  });

  it('large pastes are chunked in order under the host cap', async () => {
    const { bridge } = fakeBridge();
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    store.write('s1', 'x'.repeat(40_000));
    await tick();
    const sizes = (bridge.writeLocalTerminal.mock.calls as unknown as
      Array<[string, string]>).map(([, data]) => data.length);
    expect(sizes).toEqual([16_384, 16_384, 7_232]);
  });

  it('late events from a replaced shell are dropped', async () => {
    const { bridge, emit } = fakeBridge();
    bridge.startLocalTerminal
      .mockResolvedValueOnce({
        id: 'x', shell: '/bin/zsh', cwd: '/repo', buffer: '', generation: 1,
      })
      .mockResolvedValueOnce({
        id: 'x', shell: '/bin/zsh', cwd: '/repo', buffer: '', generation: 2,
      });
    const store = new TerminalSessionStore();
    store.ensure('s1', bridge, '/repo', formatExit);
    await tick();
    store.restart('s1');
    await tick();
    await tick();
    expect(store.state('s1')?.status).toBe('running');
    emit(terminalIdForKey('s1'),
      { type: 'exit', exitCode: null, signal: 'SIGHUP', generation: 1 });
    emit(terminalIdForKey('s1'),
      { type: 'data', data: 'stale\r\n', generation: 1 });
    expect(store.state('s1')?.status).toBe('running');
    expect(store.state('s1')?.buffer).not.toContain('stale');
  });
});
