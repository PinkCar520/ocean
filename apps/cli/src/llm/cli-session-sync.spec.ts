import { describe, expect, it, vi } from 'vitest';
import type { ModelMessage } from 'ai';
import {
  buildCliSyncSnapshot,
  disableCliSync,
  enableCliSync,
  formatCliSyncStatus,
  maybeSyncCliSession,
  projectCliSyncMessages,
  runCliSyncCommand,
} from './cli-session-sync.js';
import type { SessionStore, StoredSession } from '../utils/session-store.js';

function storedSession(overrides: Partial<StoredSession> = {}): StoredSession {
  return {
    version: 1,
    id: 'cli-1',
    workspace: '/work',
    title: 'Fix build',
    createdAt: '2026-12-19T00:00:00Z',
    updatedAt: '2026-12-19T00:00:00Z',
    messages: [{ role: 'user', content: 'fix it' }],
    ...overrides,
  };
}

function fakeStore(session: StoredSession) {
  const state = { session };
  const store = {
    load: vi.fn(async () => state.session),
    saveSyncState: vi.fn(async (_id: string, _ws: string, sync: StoredSession['sync']) => {
      state.session = { ...state.session, sync };
      return state.session;
    }),
  };
  return { store: store as unknown as SessionStore, state, raw: store };
}

function fakeConnection(ok = true) {
  const fetchFn = vi.fn(async () => ({
    ok,
    status: ok ? 200 : 500,
    json: async () => ({ data: { sessionId: 'gw-1' } }),
  }));
  return {
    connection: async () => ({
      gatewayUrl: 'http://gateway.test',
      apiKey: 'test-api-key-value',
      fetchFn: fetchFn as never,
    }),
    fetchFn,
  };
}

describe('projectCliSyncMessages', () => {
  it('whitelists text and tool name/outcome, dropping system, reasoning, input and output', () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: 'secret system prompt' },
      { role: 'user', content: 'run the tests' },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'private chain' },
          { type: 'text', text: 'running' },
          {
            type: 'tool-call',
            toolCallId: 'c1',
            toolName: 'bash',
            input: { command: 'cat ~/.ocean/credentials.json' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'bash',
            output: { type: 'text', value: 'credential file contents' },
          },
        ],
      },
      { role: 'assistant', content: 'all green' },
    ];
    const projected = projectCliSyncMessages(messages);
    expect(projected).toEqual([
      { role: 'user', content: 'run the tests' },
      {
        role: 'assistant',
        content: 'running',
        toolActivity: [{ toolName: 'bash', ok: true }],
      },
      { role: 'assistant', content: 'all green' },
    ]);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain('secret system prompt');
    expect(serialized).not.toContain('private chain');
    expect(serialized).not.toContain('credentials.json');
    expect(serialized).not.toContain('credential file contents');
  });

  it('marks error tool results as not ok', () => {
    const projected = projectCliSyncMessages([
      {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: {} },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'bash',
            output: { type: 'error-text', value: 'boom' },
          },
        ],
      },
    ]);
    expect(projected[0].toolActivity).toEqual([{ toolName: 'bash', ok: false }]);
  });
});

describe('buildCliSyncSnapshot', () => {
  it('scrubs the API key and credential shapes from synced text', () => {
    const snapshot = buildCliSyncSnapshot(
      storedSession({
        messages: [
          { role: 'user', content: 'my key test-api-key-value and ocean_sk_1234567890abcdef' },
        ],
      }),
      ['test-api-key-value'],
    );
    expect(snapshot.messages[0].content).not.toContain('test-api-key-value');
    expect(snapshot.messages[0].content).not.toContain('ocean_sk_');
  });
});

describe('sync opt-in flow', () => {
  it('does not report anything while sync is off (default)', async () => {
    const { store } = fakeStore(storedSession());
    const { connection, fetchFn } = fakeConnection();
    await expect(
      maybeSyncCliSession(store, '/work', 'cli-1', { connection }),
    ).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(formatCliSyncStatus(storedSession())).toContain('OFF');
  });

  it('enable uploads the snapshot, then persists the opt-in', async () => {
    const { store, state } = fakeStore(storedSession());
    const { connection, fetchFn } = fakeConnection();
    const session = await enableCliSync(store, '/work', 'cli-1', { connection });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://gateway.test/api/sessions/cli-sync');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toMatchObject({
      cliSessionId: 'cli-1',
      messages: [{ role: 'user', content: 'fix it' }],
    });
    expect(session.sync).toMatchObject({ enabled: true, gatewaySessionId: 'gw-1' });
    expect(state.session.sync?.enabled).toBe(true);
  });

  it('failed enable leaves the session unsynced', async () => {
    const { store, raw } = fakeStore(storedSession());
    const { connection } = fakeConnection(false);
    await expect(
      enableCliSync(store, '/work', 'cli-1', { connection }),
    ).rejects.toThrow('HTTP 500');
    expect(raw.saveSyncState).not.toHaveBeenCalled();
  });

  it('disable removes the Gateway copy before clearing the local flag', async () => {
    const { store, state } = fakeStore(
      storedSession({ sync: { enabled: true, gatewaySessionId: 'gw-1' } }),
    );
    const { connection, fetchFn } = fakeConnection();
    const session = await disableCliSync(store, '/work', 'cli-1', { connection });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://gateway.test/api/sessions/cli-sync/cli-1');
    expect(init.method).toBe('DELETE');
    expect(session.sync?.enabled).toBe(false);
    expect(state.session.sync?.enabled).toBe(false);
  });

  it('failed disable keeps the session marked synced for retry', async () => {
    const { store, raw } = fakeStore(
      storedSession({ sync: { enabled: true } }),
    );
    const { connection } = fakeConnection(false);
    await expect(
      disableCliSync(store, '/work', 'cli-1', { connection }),
    ).rejects.toThrow('HTTP 500');
    expect(raw.saveSyncState).not.toHaveBeenCalled();
  });

  it('/sync command reports the upload semantics explicitly', async () => {
    const { store } = fakeStore(storedSession());
    const { connection } = fakeConnection();
    const on = await runCliSyncCommand(store, '/work', 'cli-1', 'on', { connection });
    expect(on.message).toContain('uploaded to the Gateway');
    const off = await runCliSyncCommand(store, '/work', 'cli-1', 'off', { connection });
    expect(off.message).toContain('removed from the unified conversation list');
    await expect(
      runCliSyncCommand(store, '/work', 'cli-1', 'maybe', { connection }),
    ).rejects.toThrow('Usage: /sync');
  });
});
