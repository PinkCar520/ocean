/**
 * Notification & reliability core logic
 * (docs/specs/notification-reliability.md): per-session attention
 * state, badge counting, network-error classification, reconnect
 * backoff, per-session draft persistence shape, and version-probe
 * decisions. Pure logic plus one module-level attention store the
 * session surface publishes to and the sidebar / badge subscribe to.
 */

// ── Attention state ─────────────────────────────────────────────

export interface SessionAttention {
  sessionId: string;
  running: boolean;
  /** Approvals + inquiries waiting on the user in this session. */
  pendingApprovals: number;
  /** A turn finished while the user was not looking at it. */
  unread: boolean;
}

export type AttentionDot = 'approval' | 'running' | 'unread' | null;

/** One dot per row; approval outranks running outranks unread. */
export function attentionDot(
  attention: SessionAttention | undefined,
): AttentionDot {
  if (!attention) return null;
  if (attention.pendingApprovals > 0) return 'approval';
  if (attention.running) return 'running';
  if (attention.unread) return 'unread';
  return null;
}

/** Dock / title badge: approvals + unread completions + the
 * notification center's unread count. Running alone never badges. */
export function badgeCount(
  sessions: Iterable<SessionAttention>,
  notificationCenterUnread: number,
): number {
  let total = Math.max(0, Math.floor(notificationCenterUnread) || 0);
  for (const session of sessions) {
    total += Math.max(0, session.pendingApprovals);
    if (session.unread) total += 1;
  }
  return total;
}

export type AttentionEventKind = 'turn-completed' | 'approval-pending';

export interface AttentionEvent {
  kind: AttentionEventKind;
  sessionId: string;
  title: string;
}

/** System notification only when the user is not already looking:
 * window unfocused or page hidden. Focused on another session
 * still counts as not looking at this one for approvals, but a
 * completion in the visible session never notifies. */
export function shouldNotify(input: {
  documentHidden: boolean;
  windowFocused: boolean;
  viewingSession: boolean;
}): boolean {
  if (input.documentHidden || !input.windowFocused) return true;
  return !input.viewingSession;
}

type Listener = () => void;

/**
 * Module-level attention store. The mounted session surface is the
 * only writer for its session; entries survive session switches so
 * a background session keeps its dot, and are cleared explicitly
 * when the session is deleted or its state settles to idle+read.
 * Entry objects are replaced only when their fields change, so
 * per-row subscribers keep a stable snapshot.
 */
class AttentionStore {
  private sessions = new Map<string, SessionAttention>();
  private centerUnread = 0;
  private listeners = new Set<Listener>();
  private eventListeners = new Set<(event: AttentionEvent) => void>();
  private badgeSnapshot = 0;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  onEvent = (
    listener: (event: AttentionEvent) => void,
  ): (() => void) => {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  };

  private emit(): void {
    this.badgeSnapshot = badgeCount(this.sessions.values(), this.centerUnread);
    for (const listener of this.listeners) listener();
  }

  publish(next: SessionAttention): void {
    const previous = this.sessions.get(next.sessionId);
    if (previous
      && previous.running === next.running
      && previous.pendingApprovals === next.pendingApprovals
      && previous.unread === next.unread) return;
    if (!next.running && next.pendingApprovals === 0 && !next.unread) {
      if (!previous) return;
      this.sessions.delete(next.sessionId);
    } else {
      this.sessions.set(next.sessionId, { ...next });
    }
    this.emit();
  }

  clear(sessionId: string): void {
    if (this.sessions.delete(sessionId)) this.emit();
  }

  markRead(sessionId: string): void {
    const previous = this.sessions.get(sessionId);
    if (!previous?.unread) return;
    this.publish({ ...previous, unread: false });
  }

  setCenterUnread(count: number): void {
    const next = Math.max(0, Math.floor(count) || 0);
    if (next === this.centerUnread) return;
    this.centerUnread = next;
    this.emit();
  }

  notify(event: AttentionEvent): void {
    for (const listener of this.eventListeners) listener(event);
  }

  getSession = (sessionId: string): SessionAttention | undefined =>
    this.sessions.get(sessionId);

  getBadge = (): number => this.badgeSnapshot;

  /** Test isolation. */
  reset(): void {
    this.sessions.clear();
    this.centerUnread = 0;
    this.badgeSnapshot = 0;
    for (const listener of this.listeners) listener();
  }
}

export const attentionStore = new AttentionStore();

// ── Network errors & reconnect ──────────────────────────────────

export type NetworkErrorKind = 'offline' | 'connection' | 'gateway' | null;

/** Classify a transport failure for localized presentation.
 * Server business errors (HTTP status with a message) are not
 * network errors and keep their own wording. */
export function classifyNetworkError(
  error: unknown,
  online: boolean,
): NetworkErrorKind {
  if (!online) return 'offline';
  if (!error || typeof error !== 'object') return null;
  const candidate = error as {
    code?: unknown; status?: unknown; name?: unknown; message?: unknown;
  };
  if (candidate.code === 'network') return 'connection';
  if (candidate.code === 'gateway') return 'gateway';
  if (candidate.status === 502 || candidate.status === 504) return 'gateway';
  if (typeof candidate.status === 'number') return null;
  const message = typeof candidate.message === 'string'
    ? candidate.message : '';
  if (candidate.name === 'TypeError'
    && /fetch|network|load failed/i.test(message)) return 'connection';
  if (/failed to fetch|networkerror|network request failed|load failed|err_network|err_internet_disconnected|socket hang up|econnreset|etimedout/i
    .test(message)) return 'connection';
  return null;
}

/** History-recovery attempts after a cloud stream drops: bounded
 * exponential backoff, never a resend of the user message. */
export const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;

export function reconnectDelay(attempt: number): number | null {
  return attempt >= 0 && attempt < RECONNECT_DELAYS_MS.length
    ? RECONNECT_DELAYS_MS[attempt] : null;
}

// ── Draft persistence ───────────────────────────────────────────

export const DRAFT_STORAGE_PREFIX = 'ocean_draft_v2:';
export const DRAFT_MAX_CHARS = 100_000;
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface PersistedDraft {
  text: string;
  skill: { name: string; provider: string } | null;
  savedAt: number;
}

export function draftStorageKey(scope: string): string {
  return `${DRAFT_STORAGE_PREFIX}${scope}`;
}

export function serializeDraft(
  draft: Omit<PersistedDraft, 'savedAt'>,
  now: number,
): string | null {
  const text = draft.text.slice(0, DRAFT_MAX_CHARS);
  if (!text && !draft.skill) return null;
  return JSON.stringify({ text, skill: draft.skill, savedAt: now });
}

export function parseDraft(
  raw: string | null,
  now: number,
): PersistedDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedDraft>;
    if (typeof parsed.text !== 'string'
      || typeof parsed.savedAt !== 'number'
      || now - parsed.savedAt > DRAFT_TTL_MS
      || parsed.savedAt > now + DRAFT_TTL_MS) return null;
    const skill = parsed.skill
      && typeof parsed.skill.name === 'string'
      && typeof parsed.skill.provider === 'string'
      ? { name: parsed.skill.name, provider: parsed.skill.provider }
      : null;
    if (!parsed.text && !skill) return null;
    return {
      text: parsed.text.slice(0, DRAFT_MAX_CHARS),
      skill,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

// ── Version probe ───────────────────────────────────────────────

export interface VersionProbe {
  version: string | null;
  buildId: string | null;
  desktopLatestVersion: string | null;
  desktopDownloadUrl: string | null;
}

export function parseVersionProbe(payload: unknown): VersionProbe {
  const data = payload && typeof payload === 'object' && 'data' in payload
    ? (payload as { data: unknown }).data : payload;
  const record = data && typeof data === 'object'
    ? data as Record<string, unknown> : {};
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null;
  const downloadUrl = text(record.desktopDownloadUrl);
  return {
    version: text(record.version),
    buildId: text(record.buildId),
    desktopLatestVersion: text(record.desktopLatestVersion),
    // Only https download targets are ever offered.
    desktopDownloadUrl: downloadUrl?.startsWith('https://')
      ? downloadUrl : null,
  };
}

/** Numeric dotted-version compare; non-numeric suffixes are
 * ignored segment-wise. Returns null when either side has no
 * numeric segment at all (unknown, never "up to date"). */
export function compareVersions(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  const parse = (value: string | null | undefined): number[] | null => {
    if (!value) return null;
    const parts = value.trim().replace(/^v/i, '').split('.')
      .map((part) => Number.parseInt(part, 10));
    return parts.some((part) => Number.isFinite(part))
      ? parts.map((part) => (Number.isFinite(part) ? part : 0)) : null;
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export type DesktopUpdateDecision =
  | { kind: 'update'; latestVersion: string; downloadUrl: string | null }
  | { kind: 'current' }
  | { kind: 'unknown' };

export function desktopUpdateDecision(
  currentVersion: string | null,
  probe: VersionProbe,
): DesktopUpdateDecision {
  const compared = compareVersions(
    probe.desktopLatestVersion, currentVersion);
  if (compared === null) return { kind: 'unknown' };
  if (compared <= 0) return { kind: 'current' };
  return {
    kind: 'update',
    latestVersion: probe.desktopLatestVersion as string,
    downloadUrl: probe.desktopDownloadUrl,
  };
}

/** Web stale-bundle decision: prompt only when the server build
 * identity changed under a running page. First sighting records
 * the baseline; a missing identity never prompts. */
export function webBundleDecision(input: {
  baselineBuildId: string | null;
  probeBuildId: string | null;
  dismissedBuildId: string | null;
}): 'record-baseline' | 'prompt' | 'none' {
  if (!input.probeBuildId) return 'none';
  if (!input.baselineBuildId) return 'record-baseline';
  if (input.probeBuildId === input.baselineBuildId) return 'none';
  if (input.probeBuildId === input.dismissedBuildId) return 'none';
  return 'prompt';
}

// ── Pending prompt (explore example → new session prefill) ─────

export const PENDING_PROMPT_KEY = 'ocean_pending_prompt';
export const PENDING_PROMPT_EVENT = 'ocean:pending-prompt';

/** Queue a prompt for the composer; it is prefilled, never sent.
 *  Bound to a session when one was just created for it, otherwise
 *  only a new-session draft may consume it. */
export function queuePendingPrompt(text: string, sessionId?: string): void {
  const payload = JSON.stringify({
    text: text.slice(0, DRAFT_MAX_CHARS), sessionId: sessionId ?? null,
    queuedAt: Date.now(),
  });
  try {
    localStorage.setItem(PENDING_PROMPT_KEY, payload);
  } catch { /* storage unavailable: event still carries it */ }
  window.dispatchEvent(
    new CustomEvent<string>(PENDING_PROMPT_EVENT, { detail: payload }),
  );
}

export function consumePendingPrompt(
  sessionId?: string | null,
): string | null {
  try {
    const raw = localStorage.getItem(PENDING_PROMPT_KEY);
    if (!raw) return null;
    let parsed: { text?: string; sessionId?: string | null; queuedAt?: number };
    try { parsed = JSON.parse(raw); } catch { parsed = { text: raw }; }
    if (!parsed.text) { localStorage.removeItem(PENDING_PROMPT_KEY); return null; }
    if (parsed.queuedAt && Date.now() - parsed.queuedAt > 10 * 60_000) {
      localStorage.removeItem(PENDING_PROMPT_KEY);
      return null;
    }
    const matches = parsed.sessionId
      ? parsed.sessionId === sessionId
      : !sessionId;
    if (!matches) return null;
    localStorage.removeItem(PENDING_PROMPT_KEY);
    return parsed.text;
  } catch {
    return null;
  }
}
