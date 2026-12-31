import { api } from './api-client';

/** In-app notification center data layer (docs/specs/olo-device.md).
 *
 * The server is the single source of truth: list, unread count and
 * status transitions all come from the Gateway notification surface.
 * This module only shapes requests and derives presentation state;
 * it never invents a notification locally. */

export type NotificationStatus = 'pending' | 'read' | 'acted' | 'dismissed';
export type NotificationAction = 'read' | 'acted' | 'dismissed';

export interface NotificationItem {
  id: string;
  subjectId: string;
  eventKey: string;
  kind: string;
  message: string;
  observationId: string;
  status: NotificationStatus;
  statusLabel: string;
  proposedAt: string;
  readAt?: string | null;
  actedAt?: string | null;
  dismissedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationList {
  items: NotificationItem[];
  unreadCount: number;
  emptyMessage: string | null;
}

export interface NotificationClient {
  list: (signal?: AbortSignal) => Promise<NotificationList>;
  updateStatus: (id: string, status: NotificationAction) => Promise<NotificationItem>;
}

/** Background refresh cadence for the unread badge while mounted. */
export const NOTIFICATION_POLL_MS = 60_000;
export const NOTIFICATION_LIST_LIMIT = 50;

const STATUSES: readonly NotificationStatus[] = ['pending', 'read', 'acted', 'dismissed'];

/** Actions the server accepts from each status; terminal rows offer none. */
export const NOTIFICATION_ACTIONS: Record<NotificationStatus, NotificationAction[]> = {
  pending: ['read', 'acted', 'dismissed'],
  read: ['acted', 'dismissed'],
  acted: [],
  dismissed: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseItem(value: unknown): NotificationItem | null {
  if (!isRecord(value)) return null;
  const { id, message, status, createdAt } = value;
  if (typeof id !== 'string' || !id) return null;
  if (typeof message !== 'string' || !message) return null;
  if (typeof status !== 'string' || !STATUSES.includes(status as NotificationStatus)) return null;
  if (typeof createdAt !== 'string' || !createdAt) return null;
  return value as unknown as NotificationItem;
}

/** Validate the envelope instead of trusting wire shape blindly:
 * malformed rows are dropped, a malformed envelope is an error the
 * caller surfaces with retry rather than an empty list. */
export function parseNotificationList(payload: unknown): NotificationList {
  const data = isRecord(payload) && 'data' in payload ? payload.data : payload;
  if (!isRecord(data) || !Array.isArray(data.items)) {
    throw new Error('通知数据格式无效。');
  }
  const items = data.items
    .map(parseItem)
    .filter((item): item is NotificationItem => item !== null);
  const unreadCount =
    typeof data.unreadCount === 'number' && Number.isFinite(data.unreadCount)
      ? Math.max(0, Math.floor(data.unreadCount))
      : items.filter((item) => item.status === 'pending').length;
  return {
    items,
    unreadCount,
    emptyMessage: typeof data.emptyMessage === 'string' ? data.emptyMessage : null,
  };
}

export function parseNotificationItem(payload: unknown): NotificationItem {
  const data = isRecord(payload) && 'data' in payload ? payload.data : payload;
  const item = parseItem(data);
  if (!item) throw new Error('通知数据格式无效。');
  return item;
}

export const notificationClient: NotificationClient = {
  async list(signal) {
    const payload = await api.get<unknown>(
      `/api/olo/notifications?limit=${NOTIFICATION_LIST_LIMIT}`,
      { signal },
    );
    return parseNotificationList(payload);
  },
  async updateStatus(id, status) {
    const payload = await api.post<unknown>(
      `/api/olo/notifications/${encodeURIComponent(id)}/status`,
      { status },
    );
    return parseNotificationItem(payload);
  },
};

/** Badge text: hidden at zero, capped so the bell never widens. */
export function unreadBadgeLabel(unreadCount: number): string | null {
  if (unreadCount <= 0) return null;
  return unreadCount > 99 ? '99+' : String(unreadCount);
}

export type NotificationFilter = 'all' | 'unread';

export function filterNotifications(
  items: NotificationItem[],
  filter: NotificationFilter,
): NotificationItem[] {
  return filter === 'unread' ? items.filter((item) => item.status === 'pending') : items;
}

/** Apply a confirmed (or optimistic) status change and recompute the
 * unread count from the rows, keeping server count as the floor for
 * rows beyond the fetched page. */
export function applyNotificationUpdate(
  list: NotificationList,
  updated: NotificationItem,
): NotificationList {
  const previous = list.items.find((item) => item.id === updated.id);
  const items = list.items.map((item) => (item.id === updated.id ? updated : item));
  let unreadCount = list.unreadCount;
  if (previous?.status === 'pending' && updated.status !== 'pending') {
    unreadCount = Math.max(0, unreadCount - 1);
  } else if (previous && previous.status !== 'pending' && updated.status === 'pending') {
    unreadCount += 1;
  }
  return { ...list, items, unreadCount };
}
