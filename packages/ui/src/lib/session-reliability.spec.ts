import { describe, expect, it } from 'vitest';
import {
  mergeConversationLists,
  mergeSearchHits,
  pruneSearchHits,
  removeRows,
  rollbackRows,
  shouldSelfHealHistory,
  cloudSessionGate,
  type ConversationSearchHit,
} from './session-reliability';
import type { LocalSessionSummary } from './local-session';
import type { ConversationSummary } from './useConversations';

const serverRow = (
  id: string,
  patch: Partial<ConversationSummary> = {},
): ConversationSummary => ({
  id,
  title: `Server ${id}`,
  channel: 'web',
  status: 'active',
  messageCount: 2,
  updatedAt: '2026-12-31T10:00:00.000Z',
  createdAt: '2026-12-31T09:00:00.000Z',
  ...patch,
});

const localRow = (
  id: string,
  patch: Partial<LocalSessionSummary> = {},
): LocalSessionSummary => ({
  id,
  title: `Local ${id}`,
  workspacePath: '/work/project',
  createdAt: '2026-12-31T09:00:00.000Z',
  updatedAt: '2026-12-31T11:00:00.000Z',
  messageCount: 4,
  pinned: false,
  archivedAt: null,
  ...patch,
});

describe('session reliability merge (docs/specs/session-reliability.md)', () => {
  it('server row wins a shared id; local-only rows join; archived split out', () => {
    const merged = mergeConversationLists(
      [
        serverRow('shared'),
        serverRow('archived-server', { status: 'archived' }),
      ],
      [
        localRow('shared', { title: 'Local copy' }),
        localRow('local-only'),
        localRow('archived-local', {
          archivedAt: '2026-12-31T12:00:00.000Z',
        }),
      ],
    );
    expect(merged.active.map((row) => row.id))
      .toEqual(['local-only', 'shared']);
    expect(merged.active.find((row) => row.id === 'shared')?.title)
      .toBe('Server shared');
    const localOnly = merged.active.find((row) => row.id === 'local-only');
    expect(localOnly).toMatchObject({
      source: 'local',
      executionEnvironment: 'local',
      workspacePath: '/work/project',
    });
    expect(merged.archived.map((row) => row.id).sort())
      .toEqual(['archived-local', 'archived-server']);
  });

  it('search hits merge by id with snippets and archive marks', () => {
    const serverHit: ConversationSearchHit = {
      ...serverRow('shared', { status: 'archived' }),
      snippet: 'server snippet',
      matchIn: 'body',
    };
    const { hits, truncated } = mergeSearchHits(
      [serverHit],
      [
        { ...localRow('shared'), snippet: 'local snippet', matchIn: 'body' },
        { ...localRow('local-only'), snippet: 'needle', matchIn: 'title' },
      ],
    );
    expect(truncated).toBe(false);
    expect(hits.map((hit) => hit.id)).toEqual(['local-only', 'shared']);
    expect(hits.find((hit) => hit.id === 'shared')).toMatchObject({
      snippet: 'server snippet',
      status: 'archived',
      source: 'server',
    });
  });

  it('delete rollback restores only failed rows at original positions', () => {
    const rows = [serverRow('a'), serverRow('b'), serverRow('c'),
      serverRow('d')];
    const { next, removed } = removeRows(rows, new Set(['b', 'd']));
    expect(next.map((row) => row.id)).toEqual(['a', 'c']);
    const rolledBack = rollbackRows(next, removed, new Set(['d']));
    expect(rolledBack.map((row) => row.id)).toEqual(['a', 'c', 'd']);
    const bothBack = rollbackRows(next, removed, new Set(['b', 'd']));
    expect(bothBack.map((row) => row.id)).toEqual(['a', 'b', 'c', 'd']);
    // Already-present rows are never duplicated.
    expect(rollbackRows(bothBack, removed, new Set(['b'])))
      .toHaveLength(4);
  });
});

describe('session reliability repair rules (docs/specs/session-reliability.md)', () => {
  it('search truncation from either side or the merge cap is marked', () => {
    expect(mergeSearchHits([], [], true).truncated).toBe(true);
    const many = Array.from({ length: 51 }, (_, index) => ({
      ...localRow(`hit-${index}`),
      snippet: 'needle',
      matchIn: 'body' as const,
    }));
    const merged = mergeSearchHits([], many);
    expect(merged.hits).toHaveLength(50);
    expect(merged.truncated).toBe(true);
  });

  it('deleted ids prune from held search hits (AllChats refresh)', () => {
    expect(pruneSearchHits(
      [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      new Set(['b']),
    )).toEqual([{ id: 'a' }, { id: 'c' }]);
  });

  it('node-online self-heal only re-reads empty/failed, idle history', () => {
    const base = {
      sessionId: 's-1',
      historyLoadedFor: 's-1',
      historyTurnCount: 0,
      historyError: true,
      turnMessageCount: 0,
      running: false,
    };
    expect(shouldSelfHealHistory(base)).toBe(true);
    expect(shouldSelfHealHistory({
      ...base, historyError: false, historyTurnCount: 2,
    })).toBe(false);
    expect(shouldSelfHealHistory({
      ...base, turnMessageCount: 1,
    })).toBe(false);
    expect(shouldSelfHealHistory({ ...base, running: true })).toBe(false);
    expect(shouldSelfHealHistory({
      ...base, historyLoadedFor: 'other',
    })).toBe(false);
    expect(shouldSelfHealHistory({
      ...base, sessionId: null, historyLoadedFor: null,
    })).toBe(false);
  });
  it('cloud session gate never guesses cloud for a local-only session', () => {
    // Local-only row: never fetch, whatever the scan state.
    for (const localScan of ['pending', 'ok', 'failed'] as const) {
      expect(cloudSessionGate({
        hasServerRow: false, hasLocalRow: true, localScan,
      })).toBe('local');
    }
    // Server row proves server existence even if a local file exists.
    expect(cloudSessionGate({
      hasServerRow: true, hasLocalRow: true, localScan: 'failed',
    })).toBe('fetch');
    // Unknown id: wait while the scan is pending or failed, fetch
    // once a completed scan proves it is not local-only.
    expect(cloudSessionGate({
      hasServerRow: false, hasLocalRow: false, localScan: 'pending',
    })).toBe('wait');
    expect(cloudSessionGate({
      hasServerRow: false, hasLocalRow: false, localScan: 'failed',
    })).toBe('wait');
    expect(cloudSessionGate({
      hasServerRow: false, hasLocalRow: false, localScan: 'ok',
    })).toBe('fetch');
    // Web has no local scan and fetches as before.
    expect(cloudSessionGate({
      hasServerRow: false, hasLocalRow: false, localScan: 'absent',
    })).toBe('fetch');
  });
});

describe('one title source (docs/specs/session-reliability.md §3)', () => {
  it('local auto title enters the merged row while the server title is default', () => {
    const merged = mergeConversationLists(
      [serverRow('auto', {
        title: '新对话', executionEnvironment: 'local',
      })],
      [localRow('auto', { title: 'New session' })],
      { auto: '修复登录闪退' },
    );
    expect(merged.active[0].title).toBe('修复登录闪退');
  });

  it('stored local file title enters the merged row; manual rename wins', () => {
    const fromFile = mergeConversationLists(
      [serverRow('cli', {
        title: 'New Chat', executionEnvironment: 'local',
      })],
      [localRow('cli', { title: 'Fix the build' })],
    );
    expect(fromFile.active[0].title).toBe('Fix the build');

    const renamed = mergeConversationLists(
      [serverRow('cli', {
        title: '手动改名', executionEnvironment: 'local',
      })],
      [localRow('cli', { title: 'Fix the build' })],
      { cli: '自动命名' },
    );
    expect(renamed.active[0].title).toBe('手动改名');
  });

  it('cloud rows keep the server title even with a local overlay', () => {
    const merged = mergeConversationLists(
      [serverRow('cloud', {
        title: '新对话', executionEnvironment: 'cloud',
      })],
      [],
      { cloud: '不该出现' },
    );
    expect(merged.active[0].title).toBe('新对话');
  });
});
