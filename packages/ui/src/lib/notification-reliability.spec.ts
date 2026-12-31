import { describe, expect, it } from 'vitest';
import {
  attentionDot,
  attentionStore,
  badgeCount,
  classifyNetworkError,
  compareVersions,
  desktopUpdateDecision,
  draftStorageKey,
  parseDraft,
  parseVersionProbe,
  reconnectDelay,
  serializeDraft,
  shouldNotify,
  webBundleDecision,
  DRAFT_TTL_MS,
} from './notification-reliability';

describe('attention dot and badge', () => {
  it('prioritizes approval over running over unread', () => {
    const base = { sessionId: 's', running: true, pendingApprovals: 1, unread: true };
    expect(attentionDot(base)).toBe('approval');
    expect(attentionDot({ ...base, pendingApprovals: 0 })).toBe('running');
    expect(attentionDot({ ...base, pendingApprovals: 0, running: false })).toBe('unread');
    expect(attentionDot({ ...base, pendingApprovals: 0, running: false, unread: false })).toBeNull();
    expect(attentionDot(undefined)).toBeNull();
  });

  it('badges approvals, unread completions and center unread, not running', () => {
    expect(badgeCount([
      { sessionId: 'a', running: true, pendingApprovals: 2, unread: true },
      { sessionId: 'b', running: true, pendingApprovals: 0, unread: false },
    ], 3)).toBe(6);
    expect(badgeCount([], 0)).toBe(0);
  });

  it('notifies only when the user is not looking at the session', () => {
    expect(shouldNotify({ documentHidden: true, windowFocused: true, viewingSession: true })).toBe(true);
    expect(shouldNotify({ documentHidden: false, windowFocused: false, viewingSession: true })).toBe(true);
    expect(shouldNotify({ documentHidden: false, windowFocused: true, viewingSession: false })).toBe(true);
    expect(shouldNotify({ documentHidden: false, windowFocused: true, viewingSession: true })).toBe(false);
  });

  it('store settles idle sessions out and keeps stable snapshots', () => {
    attentionStore.reset();
    attentionStore.publish({ sessionId: 'a', running: true, pendingApprovals: 0, unread: false });
    const first = attentionStore.getSession('a');
    attentionStore.publish({ sessionId: 'a', running: true, pendingApprovals: 0, unread: false });
    expect(attentionStore.getSession('a')).toBe(first);
    attentionStore.publish({ sessionId: 'a', running: false, pendingApprovals: 0, unread: true });
    expect(attentionStore.getBadge()).toBe(1);
    attentionStore.setCenterUnread(2);
    expect(attentionStore.getBadge()).toBe(3);
    attentionStore.markRead('a');
    expect(attentionStore.getSession('a')).toBeUndefined();
    expect(attentionStore.getBadge()).toBe(2);
    attentionStore.reset();
    expect(attentionStore.getBadge()).toBe(0);
  });
});

describe('network error classification', () => {
  it('classifies offline, connection and gateway failures', () => {
    expect(classifyNetworkError(new Error('whatever'), false)).toBe('offline');
    expect(classifyNetworkError(new TypeError('Failed to fetch'), true)).toBe('connection');
    expect(classifyNetworkError(Object.assign(new Error('x'), { code: 'network' }), true)).toBe('connection');
    expect(classifyNetworkError(Object.assign(new Error('x'), { status: 502 }), true)).toBe('gateway');
  });

  it('leaves server business errors to their own wording', () => {
    expect(classifyNetworkError(
      Object.assign(new Error('模型不存在'), { status: 400 }), true)).toBeNull();
    expect(classifyNetworkError(new Error('boom'), true)).toBeNull();
    expect(classifyNetworkError(null, true)).toBeNull();
  });

  it('bounds reconnect backoff', () => {
    expect(reconnectDelay(0)).toBe(1000);
    expect(reconnectDelay(4)).toBe(15000);
    expect(reconnectDelay(5)).toBeNull();
  });
});

describe('draft persistence shape', () => {
  it('round-trips text and skill per scope', () => {
    const raw = serializeDraft(
      { text: 'hello', skill: { name: 'clear', provider: 'ocean' } }, 1000);
    expect(parseDraft(raw, 2000)).toEqual({
      text: 'hello', skill: { name: 'clear', provider: 'ocean' }, savedAt: 1000,
    });
    expect(draftStorageKey('session:1')).not.toBe(draftStorageKey('session:2'));
  });

  it('drops empty, expired and malformed drafts', () => {
    expect(serializeDraft({ text: '', skill: null }, 0)).toBeNull();
    const raw = serializeDraft({ text: 'old', skill: null }, 0);
    expect(parseDraft(raw, DRAFT_TTL_MS + 1)).toBeNull();
    expect(parseDraft('{nope', 0)).toBeNull();
    expect(parseDraft(null, 0)).toBeNull();
  });
});

describe('version probe decisions', () => {
  it('parses the probe and only accepts https downloads', () => {
    expect(parseVersionProbe({
      version: '1.2.0', buildId: 'abc',
      desktopLatestVersion: '1.3.0', desktopDownloadUrl: 'http://x.test/a',
    }).desktopDownloadUrl).toBeNull();
    expect(parseVersionProbe({ data: { buildId: 'b' } }).buildId).toBe('b');
    expect(parseVersionProbe(null).version).toBeNull();
  });

  it('compares dotted versions and reports unknown honestly', () => {
    expect(compareVersions('1.3.0', '1.2.9')).toBe(1);
    expect(compareVersions('v1.2', '1.2.0')).toBe(0);
    expect(compareVersions(null, '1.0.0')).toBeNull();
    expect(compareVersions('dev', '1.0.0')).toBeNull();
  });

  it('decides desktop update, current and unknown', () => {
    const probe = parseVersionProbe({
      desktopLatestVersion: '2.0.0',
      desktopDownloadUrl: 'https://example.test/ocean.dmg',
    });
    expect(desktopUpdateDecision('1.0.0', probe)).toEqual({
      kind: 'update', latestVersion: '2.0.0',
      downloadUrl: 'https://example.test/ocean.dmg',
    });
    expect(desktopUpdateDecision('2.0.0', probe)).toEqual({ kind: 'current' });
    expect(desktopUpdateDecision('1.0.0', parseVersionProbe({})))
      .toEqual({ kind: 'unknown' });
  });

  it('prompts for a changed web build only once per build', () => {
    expect(webBundleDecision({
      baselineBuildId: null, probeBuildId: 'a', dismissedBuildId: null,
    })).toBe('record-baseline');
    expect(webBundleDecision({
      baselineBuildId: 'a', probeBuildId: 'a', dismissedBuildId: null,
    })).toBe('none');
    expect(webBundleDecision({
      baselineBuildId: 'a', probeBuildId: 'b', dismissedBuildId: null,
    })).toBe('prompt');
    expect(webBundleDecision({
      baselineBuildId: 'a', probeBuildId: 'b', dismissedBuildId: 'b',
    })).toBe('none');
    expect(webBundleDecision({
      baselineBuildId: 'a', probeBuildId: null, dismissedBuildId: null,
    })).toBe('none');
  });
});
