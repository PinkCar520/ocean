import { describe, expect, it } from 'vitest';
import {
  BROWSER_IFRAME_SANDBOX, browserSiteAllowed, changesCommentsEmpty,
  changesCommentsStorageKey, hasSideChatStop, parseAllowedSites,
  parseChangesComments, registerSideChatStop, serializeChangesComments,
  simulatorScreenshotStale, sourceOpenTarget, stopSideChat,
} from './workspace-panel-boundary';

describe('sourceOpenTarget', () => {
  it('relativizes tool paths inside the workspace for display and open', () => {
    expect(sourceOpenTarget(
      { name: '/repo/src/a.ts', kind: 'tool' }, '/repo',
    )).toEqual({ kind: 'file', displayPath: 'src/a.ts', openPath: 'src/a.ts' });
    expect(sourceOpenTarget(
      { name: 'src/a.ts', kind: 'tool' }, undefined,
    )).toEqual({ kind: 'file', displayPath: 'src/a.ts', openPath: 'src/a.ts' });
  });

  it('marks outside-workspace and attachment sources as not openable', () => {
    expect(sourceOpenTarget(
      { name: '/elsewhere/a.ts', kind: 'tool' }, '/repo',
    )).toEqual({ kind: 'outside-workspace', displayPath: '/elsewhere/a.ts' });
    expect(sourceOpenTarget(
      { name: 'notes.md', kind: 'attachment' }, '/repo',
    )).toEqual({ kind: 'attachment', displayPath: 'notes.md' });
  });
});

describe('browserSiteAllowed', () => {
  it('empty list allows all http(s); loopback always allowed', () => {
    expect(browserSiteAllowed('https://example.com/x', '').allowed).toBe(true);
    expect(browserSiteAllowed('http://localhost:5173', 'example.com').allowed)
      .toBe(true);
    expect(browserSiteAllowed('http://127.0.0.1:5173', 'example.com').allowed)
      .toBe(true);
  });

  it('blocks unlisted hosts and non-http schemes, naming the host', () => {
    expect(browserSiteAllowed('https://evil.example/x', 'example.com'))
      .toEqual({ allowed: false, host: 'evil.example' });
    expect(browserSiteAllowed('file:///etc/passwd', '').allowed).toBe(false);
    expect(parseAllowedSites(' Example.com, foo.test ,,'))
      .toEqual(['example.com', 'foo.test']);
  });

  it('iframe sandbox grants scripts but no same-origin or top navigation', () => {
    expect(BROWSER_IFRAME_SANDBOX).toContain('allow-scripts');
    expect(BROWSER_IFRAME_SANDBOX).not.toContain('allow-same-origin');
    expect(BROWSER_IFRAME_SANDBOX).not.toContain('allow-top-navigation');
  });
});

describe('changes comments persistence', () => {
  it('round-trips comments and drafts per session scope', () => {
    const state = {
      byLine: { 'a.ts|1|1|0': ['note'] }, draftKey: 'a.ts|2|2|1', draft: 'wip',
    };
    expect(parseChangesComments(serializeChangesComments(state)))
      .toEqual(state);
    expect(changesCommentsStorageKey('session-1'))
      .toBe('ocean.changes-comments:session-1');
    expect(changesCommentsEmpty(state)).toBe(false);
  });

  it('corrupt storage parses to empty instead of throwing', () => {
    expect(parseChangesComments('{nope')).toEqual({
      byLine: {}, draftKey: null, draft: '',
    });
    expect(parseChangesComments(null)).toEqual({
      byLine: {}, draftKey: null, draft: '',
    });
    expect(parseChangesComments('{"byLine":{"k":[1,"ok"]}}')).toEqual({
      byLine: { k: ['ok'] }, draftKey: null, draft: '',
    });
  });
});

describe('side chat stop registry', () => {
  it('stops by chat id until unregistered', () => {
    let stopped = 0;
    const unregister = registerSideChatStop('chat-1', () => { stopped += 1; });
    expect(hasSideChatStop('chat-1')).toBe(true);
    expect(stopSideChat('chat-1')).toBe(true);
    expect(stopped).toBe(1);
    unregister();
    expect(stopSideChat('chat-1')).toBe(false);
  });
});

describe('simulatorScreenshotStale', () => {
  const shot = {
    dataUrl: 'data:image/png;base64,x', capturedAt: 1,
    udid: 'A', deviceName: 'iPhone',
  };
  it('fresh only for the selected booted device', () => {
    expect(simulatorScreenshotStale(shot, 'A', 'Booted')).toBe(false);
    expect(simulatorScreenshotStale(shot, 'B', 'Booted')).toBe(true);
    expect(simulatorScreenshotStale(shot, 'A', 'Shutdown')).toBe(true);
    expect(simulatorScreenshotStale({ ...shot, stale: true }, 'A', 'Booted'))
      .toBe(true);
    expect(simulatorScreenshotStale(null, 'A', 'Booted')).toBe(false);
  });
});
