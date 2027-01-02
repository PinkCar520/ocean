import { describe, expect, it } from 'vitest';
import {
  FirstSendGate, firstSendBlocker, mergeFirstSendAttachments,
  type ComposerSnapshot, type PendingAttachment,
} from './useChatInput';

const snapshot = (text: string): ComposerSnapshot => ({
  text,
  attachments: [],
  skill: null,
  search: false,
  knowledge: false,
  restoreOnFailure: true,
  firstSendSessionId: 'session-1',
});

describe('first-send gate (docs/specs/composer-message-flow.md §7)', () => {
  it('only one creation starts; duplicates are refused', () => {
    const gate = new FirstSendGate();
    expect(gate.phase).toBeNull();
    expect(gate.beginCreate()).toBe(true);
    expect(gate.phase).toBe('creating');
    // Enter again / send button again while creating: no second
    // session, no second send of the same draft.
    expect(gate.beginCreate()).toBe(false);
    gate.failCreate();
    expect(gate.phase).toBeNull();
    expect(gate.beginCreate()).toBe(true);
  });

  it('created snapshot is taken once, for its own session only', () => {
    const gate = new FirstSendGate();
    gate.beginCreate();
    gate.markPending(snapshot('hello'));
    expect(gate.phase).toBe('pending-send');
    expect(gate.takePending('other-session')).toBeNull();
    expect(gate.phase).toBe('pending-send');
    expect(gate.takePending('session-1')?.text).toBe('hello');
    // Taken once: auto-submit cannot send it twice.
    expect(gate.takePending('session-1')).toBeNull();
    expect(gate.phase).toBe('pending-send');
    gate.completePending();
    expect(gate.phase).toBeNull();
  });

  it('queued snapshots wait for the first send to settle', async () => {
    const gate = new FirstSendGate();
    gate.beginCreate();
    const waiting = gate.waitSettled();
    let settled = false;
    void waiting.then(() => { settled = true; });
    gate.markPending(snapshot('first'));
    await Promise.resolve();
    expect(settled).toBe(false);
    gate.takePending('session-1');
    gate.completePending();
    await waiting;
    expect(settled).toBe(true);
  });

  it('switching away abandons the pending send, keeping the draft backup', () => {
    const gate = new FirstSendGate();
    gate.beginCreate();
    gate.markPending(snapshot('hello'));
    expect(gate.abandonPendingForOther('session-1')).toBe(false);
    expect(gate.abandonPendingForOther('elsewhere')).toBe(true);
    expect(gate.phase).toBeNull();
    expect(gate.pendingSessionId).toBeNull();
  });
});


const attachment = (
  id: string,
  patch: Partial<PendingAttachment> = {},
): PendingAttachment => ({
  id,
  name: `${id}.png`,
  contentType: 'image/png',
  isUploading: false,
  status: 'ready',
  attachmentId: `server-${id}`,
  url: `/uploads/${id}`,
  ...patch,
});

describe('first-send in-flight edits (§7)', () => {
  it('a card deleted during creation is not sent', () => {
    const resolved = [attachment('a'), attachment('b')];
    // Latest composer state: b deleted while creating.
    const merged = mergeFirstSendAttachments(resolved, [attachment('a')]);
    expect(merged.map((att) => att.id)).toEqual(['a']);
  });

  it('a ready card added during creation joins, in composer order', () => {
    const resolved = [attachment('a')];
    const current = [attachment('new'), attachment('a')];
    const merged = mergeFirstSendAttachments(resolved, current);
    expect(merged.map((att) => att.id)).toEqual(['new', 'a']);
  });

  it('surviving cards keep latest state plus resolved upload identity', () => {
    // Cloud @ reference: resolution uploaded it (attachmentId/url
    // only on the resolved copy); the composer card is unchanged.
    const resolved = [attachment('ref', {
      referencePath: 'repo:docs/a.md',
      attachmentId: 'server-ref',
      url: '/uploads/ref',
      sizeBytes: 42,
    })];
    const current = [attachment('ref', {
      referencePath: 'repo:docs/a.md',
      attachmentId: undefined,
      url: undefined,
      sizeBytes: undefined,
    })];
    const [merged] = mergeFirstSendAttachments(resolved, current);
    expect(merged.attachmentId).toBe('server-ref');
    expect(merged.url).toBe('/uploads/ref');
    expect(merged.sizeBytes).toBe(42);
    expect(firstSendBlocker({ text: 'hi', attachments: [merged] }))
      .toBeNull();
  });

  it('new uploading or failed cards block instead of falling through', () => {
    expect(firstSendBlocker({
      text: 'hi',
      attachments: [attachment('a'), attachment('new', {
        status: 'uploading', isUploading: true,
        attachmentId: undefined, url: undefined,
      })],
    })).toBe('uploading');
    expect(firstSendBlocker({
      text: 'hi',
      attachments: [attachment('new', {
        status: 'failed', errorReason: 'upload',
        attachmentId: undefined, url: undefined,
      })],
    })).toBe('failed-attachments');
    // Ready with no uploaded/read bytes behind it is not sendable.
    expect(firstSendBlocker({
      text: 'hi',
      attachments: [attachment('new', {
        attachmentId: undefined, url: undefined,
      })],
    })).toBe('uploading');
  });

  it('text cleared in flight: attachments-only still sends, emptied sends nothing', () => {
    expect(firstSendBlocker({
      text: '', attachments: [attachment('a')],
    })).toBeNull();
    expect(firstSendBlocker({ text: '  ', attachments: [] }))
      .toBe('empty');
    expect(firstSendBlocker({ text: 'hi', attachments: [] })).toBeNull();
  });

  it('reference-read failure blocks at merge, retries through auto-submit', () => {
    const draft = {
      text: 'hi',
      attachments: [attachment('ref', {
        status: 'failed', errorReason: 'reference' as const,
        referencePath: 'repo:docs/a.md',
        attachmentId: undefined, url: undefined,
      })],
    };
    expect(firstSendBlocker(draft)).toBe('failed-attachments');
    expect(firstSendBlocker(draft, true)).toBeNull();
  });
});
