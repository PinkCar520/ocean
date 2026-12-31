/**
 * Desktop update check (docs/specs/notification-reliability.md §5):
 * compare the app version against the server version probe. Missing
 * probe data is 'unknown', never "up to date". Pure logic; the main
 * process owns fetching.
 */

export interface DesktopUpdateStatus {
  status: 'update' | 'current' | 'unknown';
  currentVersion: string;
  latestVersion: string | null;
  downloadUrl: string | null;
}

function parseVersion(value: unknown): number[] | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parts = value.trim().replace(/^v/i, '').split('.')
    .map((part) => Number.parseInt(part, 10));
  return parts.some((part) => Number.isFinite(part))
    ? parts.map((part) => (Number.isFinite(part) ? part : 0)) : null;
}

export function compareVersions(a: unknown, b: unknown): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function desktopUpdateStatus(
  currentVersion: string,
  probe: unknown,
): DesktopUpdateStatus {
  const record = probe && typeof probe === 'object'
    ? probe as Record<string, unknown> : {};
  const latest = typeof record.desktopLatestVersion === 'string'
    && record.desktopLatestVersion.trim()
    ? record.desktopLatestVersion.trim() : null;
  const download = typeof record.desktopDownloadUrl === 'string'
    && record.desktopDownloadUrl.startsWith('https://')
    ? record.desktopDownloadUrl : null;
  const compared = compareVersions(latest, currentVersion);
  if (compared === null) {
    return {
      status: 'unknown', currentVersion,
      latestVersion: latest, downloadUrl: download,
    };
  }
  return {
    status: compared > 0 ? 'update' : 'current',
    currentVersion,
    latestVersion: latest,
    downloadUrl: download,
  };
}

/** Validate a renderer-supplied attention notification payload. */
export function parseAttentionNotification(value: unknown): {
  kind: 'turn-completed' | 'approval-pending';
  title: string;
  body: string;
  sessionId: string;
} | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record.kind !== 'turn-completed'
    && record.kind !== 'approval-pending') return null;
  if (typeof record.title !== 'string' || !record.title
    || record.title.length > 200) return null;
  if (typeof record.body !== 'string' || record.body.length > 500) return null;
  if (typeof record.sessionId !== 'string' || !record.sessionId
    || record.sessionId.length > 128) return null;
  return {
    kind: record.kind,
    title: record.title,
    body: record.body,
    sessionId: record.sessionId,
  };
}

export function parseBadgeCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(999, Math.max(0, Math.floor(value)));
}
