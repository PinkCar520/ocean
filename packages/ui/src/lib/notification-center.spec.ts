import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_ACTIONS,
  applyNotificationUpdate,
  filterNotifications,
  parseNotificationItem,
  parseNotificationList,
  unreadBadgeLabel,
  type NotificationItem,
} from './notification-center';

const item = (overrides: Partial<NotificationItem> = {}): NotificationItem => ({
  id: 'n1',
  subjectId: 'person-1',
  eventKey: 'evt-1',
  kind: 'upcoming_calendar_event',
  message: '十分钟后有会议',
  observationId: 'obs_1',
  status: 'pending',
  statusLabel: '未读',
  proposedAt: '2026-12-31T08:00:00.000Z',
  createdAt: '2026-12-31T08:00:00.000Z',
  updatedAt: '2026-12-31T08:00:00.000Z',
  ...overrides,
});

describe('notification center data layer', () => {
  it('parses the server envelope and drops malformed rows', () => {
    const list = parseNotificationList({
      success: true,
      data: {
        items: [item(), { id: 'bad' }, item({ id: 'n2', status: 'read' })],
        unreadCount: 3,
        emptyMessage: null,
      },
    });
    expect(list.items.map((row) => row.id)).toEqual(['n1', 'n2']);
    // Server count wins: it covers rows beyond the fetched page.
    expect(list.unreadCount).toBe(3);
  });

  it('rejects a malformed envelope instead of showing an empty list', () => {
    expect(() => parseNotificationList({ data: { items: 'nope' } })).toThrow();
    expect(() => parseNotificationItem({ data: { id: 'x' } })).toThrow();
  });

  it('derives unread count when the server omits it', () => {
    const list = parseNotificationList({
      data: { items: [item(), item({ id: 'n2', status: 'dismissed' })] },
    });
    expect(list.unreadCount).toBe(1);
    expect(list.emptyMessage).toBeNull();
  });

  it('caps the badge and hides it at zero', () => {
    expect(unreadBadgeLabel(0)).toBeNull();
    expect(unreadBadgeLabel(7)).toBe('7');
    expect(unreadBadgeLabel(120)).toBe('99+');
  });

  it('filters unread as pending only', () => {
    const rows = [item(), item({ id: 'n2', status: 'read' }), item({ id: 'n3', status: 'acted' })];
    expect(filterNotifications(rows, 'unread').map((row) => row.id)).toEqual(['n1']);
    expect(filterNotifications(rows, 'all')).toHaveLength(3);
  });

  it('offers only server-legal actions per status', () => {
    expect(NOTIFICATION_ACTIONS.pending).toEqual(['read', 'acted', 'dismissed']);
    expect(NOTIFICATION_ACTIONS.read).toEqual(['acted', 'dismissed']);
    expect(NOTIFICATION_ACTIONS.acted).toEqual([]);
    expect(NOTIFICATION_ACTIONS.dismissed).toEqual([]);
  });

  it('applying an update moves the unread count exactly once', () => {
    const list = { items: [item()], unreadCount: 5, emptyMessage: null };
    const read = applyNotificationUpdate(list, item({ status: 'read' }));
    expect(read.unreadCount).toBe(4);
    expect(read.items[0].status).toBe('read');
    const acted = applyNotificationUpdate(read, item({ status: 'acted' }));
    expect(acted.unreadCount).toBe(4);
  });
});
