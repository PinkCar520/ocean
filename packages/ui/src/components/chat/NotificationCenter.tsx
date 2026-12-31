import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Check, CheckCheck, Loader2, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { HeaderIconButton } from './HeaderIconButton';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { cn } from '../../lib/utils';
import {
  NOTIFICATION_ACTIONS,
  NOTIFICATION_POLL_MS,
  applyNotificationUpdate,
  filterNotifications,
  notificationClient,
  unreadBadgeLabel,
  type NotificationAction,
  type NotificationClient,
  type NotificationFilter,
  type NotificationItem,
  type NotificationList,
} from '../../lib/notification-center';
import { attentionStore } from '../../lib/notification-reliability';
import { attentionBridge } from '../ReliabilityHost';

/** In-app notification center (docs/specs/olo-device.md): bell with unread
 * badge, anchored list, per-item read/acted/dismissed transitions.
 * Its unread count feeds the system badge, and the footer states
 * the system-notification status honestly per surface
 * (docs/specs/notification-reliability.md §1). */

interface Props {
  client?: NotificationClient;
  /** Account scope: changing account resets all local state. */
  scopeKey?: string;
}

const ACTION_ICONS: Record<NotificationAction, typeof Check> = {
  read: Check,
  acted: CheckCheck,
  dismissed: X,
};

export function NotificationCenter({ client = notificationClient, scopeKey }: Props) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<NotificationList | null>(null);
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [markingAll, setMarkingAll] = useState(false);
  const generationRef = useRef(0);

  const refresh = useCallback(async (quiet = false) => {
    const generation = generationRef.current;
    if (!quiet) setLoading(true);
    try {
      const next = await client.list();
      if (generation !== generationRef.current) return;
      setList(next);
      setError('');
    } catch {
      if (generation !== generationRef.current) return;
      // A quiet badge poll never replaces a good list with an error;
      // an explicit load failure is shown with retry.
      if (!quiet) setError(t('chat.notifications.load_failed'));
    } finally {
      if (generation === generationRef.current && !quiet) setLoading(false);
    }
  }, [client, t]);

  useEffect(() => {
    generationRef.current += 1;
    setList(null);
    setFilter('all');
    setError('');
    setOpen(false);
    void refresh(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(true);
    }, NOTIFICATION_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [refresh, scopeKey]);

  async function act(item: NotificationItem, action: NotificationAction) {
    if (busyIds.has(item.id) || !list) return;
    const before = list;
    setBusyIds((ids) => new Set(ids).add(item.id));
    setError('');
    setList(applyNotificationUpdate(list, { ...item, status: action }));
    try {
      const updated = await client.updateStatus(item.id, action);
      setList((current) => (current ? applyNotificationUpdate(current, updated) : current));
    } catch {
      setList(before);
      setError(t('chat.notifications.action_failed'));
    } finally {
      setBusyIds((ids) => {
        const next = new Set(ids);
        next.delete(item.id);
        return next;
      });
    }
  }

  async function markAllRead() {
    if (!list || markingAll) return;
    const pending = list.items.filter((item) => item.status === 'pending');
    if (pending.length === 0) return;
    setMarkingAll(true);
    setError('');
    let failed = 0;
    for (const item of pending) {
      try {
        const updated = await client.updateStatus(item.id, 'read');
        setList((current) => (current ? applyNotificationUpdate(current, updated) : current));
      } catch {
        failed += 1;
      }
    }
    setMarkingAll(false);
    if (failed > 0) setError(t('chat.notifications.mark_all_partial', { count: failed }));
    void refresh(true);
  }

  const unreadCount = list?.unreadCount ?? 0;
  // Center unread joins approvals + unread completions in the
  // system badge; unmounting (sign-out, incognito) clears it.
  useEffect(() => {
    attentionStore.setCenterUnread(unreadCount);
  }, [unreadCount]);
  useEffect(() => () => attentionStore.setCenterUnread(0), []);
  const [notifyPermission, setNotifyPermission] = useState<
    NotificationPermission | 'unsupported' | 'desktop'
  >(() => attentionBridge()?.notifyAttention
    ? 'desktop'
    : typeof Notification === 'undefined'
      ? 'unsupported' : Notification.permission);
  const badge = unreadBadgeLabel(unreadCount);
  const visible = list ? filterNotifications(list.items, filter) : [];
  const timeFormat = new Intl.DateTimeFormat(i18n.language, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void refresh(list === null ? false : true);
      }}
    >
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <HeaderIconButton
              data-notification-bell
              aria-label={unreadCount > 0
                ? t('chat.notifications.bell_unread', { count: unreadCount })
                : t('chat.notifications.bell')}
              aria-haspopup="dialog"
              className="relative text-muted-foreground"
            >
              <Bell size={16} aria-hidden="true" />
              {badge && (
                <span
                  data-notification-badge
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground"
                >
                  {badge}
                </span>
              )}
            </HeaderIconButton>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent variant="inverse" side="bottom">
          {t('chat.notifications.bell')}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        sideOffset={8}
        aria-label={t('chat.notifications.title')}
        className="w-[min(380px,calc(100vw-2rem))] p-0"
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <h2 className="text-sm font-medium">{t('chat.notifications.title')}</h2>
          {unreadCount > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {t('chat.notifications.unread_count', { count: unreadCount })}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              disabled={loading}
              onClick={() => void refresh(false)}
              aria-label={t('chat.notifications.refresh')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
            >
              <RefreshCw size={14} aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
            </button>
            <button
              type="button"
              disabled={markingAll || unreadCount === 0}
              onClick={() => void markAllRead()}
              className="inline-flex h-7 items-center rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
            >
              {markingAll
                ? <Loader2 size={14} aria-hidden="true" className="animate-spin" />
                : t('chat.notifications.mark_all_read')}
            </button>
          </div>
        </div>
        <div className="flex gap-1 px-4 pt-3" role="tablist" aria-label={t('chat.notifications.title')}>
          {(['all', 'unread'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                'inline-flex h-7 items-center rounded-full px-3 text-xs focus-visible:outline-2 focus-visible:outline-primary',
                filter === value
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-muted',
              )}
            >
              {t(`chat.notifications.filter_${value}`)}
            </button>
          ))}
        </div>
        {error && (
          <div role="alert" className="mx-4 mt-3 flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => void refresh(false)}
              className="shrink-0 font-medium underline focus-visible:outline-2 focus-visible:outline-primary"
            >
              {t('chat.notifications.retry')}
            </button>
          </div>
        )}
        <div className="max-h-[min(420px,60vh)] overflow-y-auto px-2 py-2">
          {list === null && loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground" role="status">
              <Loader2 size={16} aria-hidden="true" className="animate-spin" />
              {t('chat.notifications.loading')}
            </div>
          ) : visible.length === 0 ? (
            <p className="px-2 py-10 text-center text-sm text-muted-foreground">
              {filter === 'unread'
                ? t('chat.notifications.empty_unread')
                : (list?.emptyMessage ?? t('chat.notifications.empty'))}
            </p>
          ) : (
            <ul className="flex flex-col">
              {visible.map((item) => {
                const busy = busyIds.has(item.id);
                return (
                  <li
                    key={item.id}
                    data-notification-item={item.status}
                    className="rounded-xl px-2 py-2.5 hover:bg-muted/60"
                  >
                    <div className="flex items-start gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                          item.status === 'pending' ? 'bg-primary' : 'bg-transparent',
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <p className={cn(
                          'text-sm leading-snug',
                          item.status === 'pending' ? 'font-medium text-foreground' : 'text-muted-foreground',
                        )}>
                          {item.message}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {timeFormat.format(new Date(item.createdAt))}
                          {' · '}
                          {t(`chat.notifications.status_${item.status}`, { defaultValue: item.statusLabel })}
                        </p>
                      </div>
                    </div>
                    {NOTIFICATION_ACTIONS[item.status].length > 0 && (
                      <div className="mt-2 flex gap-1 pl-4">
                        {NOTIFICATION_ACTIONS[item.status].map((action) => {
                          const Icon = ACTION_ICONS[action];
                          return (
                            <button
                              key={action}
                              type="button"
                              disabled={busy || markingAll}
                              onClick={() => void act(item, action)}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
                            >
                              {busy
                                ? <Loader2 size={12} aria-hidden="true" className="animate-spin" />
                                : <Icon size={12} aria-hidden="true" />}
                              {t(`chat.notifications.action_${action}`)}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">
            {t(notifyPermission === 'desktop'
              ? 'chat.reliability.system_notify_desktop'
              : notifyPermission === 'granted'
                ? 'chat.reliability.system_notify_web_on'
                : notifyPermission === 'denied'
                  ? 'chat.reliability.system_notify_web_denied'
                  : notifyPermission === 'unsupported'
                    ? 'chat.reliability.system_notify_web_unsupported'
                    : 'chat.reliability.system_notify_web_off')}
          </span>
          {notifyPermission === 'default' && (
            <button
              type="button"
              onClick={() => {
                void Notification.requestPermission()
                  .then(setNotifyPermission)
                  .catch(() => setNotifyPermission('denied'));
              }}
              className="shrink-0 rounded-lg border border-border px-2 py-1 font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
            >
              {t('chat.reliability.system_notify_web_enable')}
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
