import type { SourceFile } from './activity-data';
import { workspaceRelativePath } from './changes-pane';

/**
 * Pure boundary rules for the right-sidebar panels
 * (docs/specs/workspace-panels.md): source opening, browser site
 * allowance, Changes comment persistence, side-chat stopping and
 * simulator screenshot freshness. Components own rendering; these
 * helpers own the decisions so they can be tested without a DOM.
 */

export type SourceOpenTarget =
  | { kind: 'file'; displayPath: string; openPath: string }
  | { kind: 'attachment'; displayPath: string }
  | { kind: 'outside-workspace'; displayPath: string };

/** Resolve an activity-panel source row to what a click may do. */
export function sourceOpenTarget(
  source: SourceFile,
  workspacePath?: string,
): SourceOpenTarget {
  if (source.kind === 'attachment') {
    return { kind: 'attachment', displayPath: source.name };
  }
  const relative = workspaceRelativePath(source.name, workspacePath);
  return relative
    ? { kind: 'file', displayPath: relative, openPath: relative }
    : { kind: 'outside-workspace', displayPath: source.name };
}

export function parseAllowedSites(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Allowed-sites decision shared by typed navigation, in-page
 * navigation and new-window requests. An empty list allows every
 * http(s) host; loopback is always allowed so a local dev server is
 * never locked out by a list meant for deployed sites.
 */
export function browserSiteAllowed(
  target: string,
  allowedRaw: string | null | undefined,
): { allowed: boolean; host: string } {
  let host = '';
  try {
    const url = new URL(target);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { allowed: false, host: url.hostname.toLowerCase() };
    }
    host = url.hostname.toLowerCase();
  } catch {
    return { allowed: false, host: '' };
  }
  const allowed = parseAllowedSites(allowedRaw);
  if (allowed.length === 0) return { allowed: true, host };
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return { allowed: true, host };
  }
  return { allowed: allowed.includes(host), host };
}

/**
 * Sandbox for the iframe preview surface. Scripts may run (a preview
 * that cannot run its own JS is useless), but the frame gets no
 * same-origin access to the host and cannot navigate the top page,
 * so previewed content cannot escape into the app.
 */
export const BROWSER_IFRAME_SANDBOX =
  'allow-scripts allow-forms allow-popups allow-downloads';

export interface ChangesCommentState {
  byLine: Record<string, string[]>;
  draftKey: string | null;
  draft: string;
}

export const emptyChangesComments: ChangesCommentState = {
  byLine: {}, draftKey: null, draft: '',
};

export function changesCommentsStorageKey(scope: string): string {
  return `ocean.changes-comments:${scope}`;
}

/** Tolerant parse: corrupt storage yields an empty state, never a throw. */
export function parseChangesComments(
  raw: string | null | undefined,
): ChangesCommentState {
  if (!raw) return emptyChangesComments;
  try {
    const parsed = JSON.parse(raw) as Partial<ChangesCommentState>;
    const byLine: Record<string, string[]> = {};
    if (parsed.byLine && typeof parsed.byLine === 'object') {
      for (const [key, value] of Object.entries(parsed.byLine)) {
        if (Array.isArray(value)) {
          const texts = value.filter(
            (entry): entry is string => typeof entry === 'string');
          if (texts.length) byLine[key] = texts;
        }
      }
    }
    return {
      byLine,
      draftKey: typeof parsed.draftKey === 'string' ? parsed.draftKey : null,
      draft: typeof parsed.draft === 'string' ? parsed.draft : '',
    };
  } catch {
    return emptyChangesComments;
  }
}

export function serializeChangesComments(
  state: ChangesCommentState,
): string {
  return JSON.stringify(state);
}

export function changesCommentsEmpty(state: ChangesCommentState): boolean {
  return Object.keys(state.byLine).length === 0
    && !state.draftKey && !state.draft;
}

/**
 * Stop handles for running side chats, keyed by chat id. The pane
 * that started a turn registers its stop here; closing the tab does
 * not unregister it (the turn keeps running), so the activity panel
 * and a reopened tab can still stop the same turn. The owning pane
 * unregisters when the turn settles.
 */
const sideChatStops = new Map<string, () => void>();

export function registerSideChatStop(
  chatId: string,
  stop: () => void,
): () => void {
  sideChatStops.set(chatId, stop);
  return () => {
    if (sideChatStops.get(chatId) === stop) sideChatStops.delete(chatId);
  };
}

export function stopSideChat(chatId: string): boolean {
  const stop = sideChatStops.get(chatId);
  if (!stop) return false;
  stop();
  return true;
}

export function hasSideChatStop(chatId: string): boolean {
  return sideChatStops.has(chatId);
}

export interface SimulatorScreenshot {
  dataUrl: string;
  capturedAt: number;
  udid: string;
  deviceName: string;
  /** Set when the device state moved on after capture. */
  stale?: boolean;
}

/**
 * A screenshot is stale when it belongs to another device, or the
 * device it came from is no longer booted. Stale shots stay visible
 * but marked, never presented as the current screen.
 */
export function simulatorScreenshotStale(
  shot: SimulatorScreenshot | null,
  selectedUdid: string,
  deviceState: string | undefined,
): boolean {
  if (!shot) return false;
  if (shot.stale) return true;
  if (shot.udid !== selectedUdid) return true;
  return deviceState !== 'Booted';
}
