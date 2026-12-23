import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import {
  AUDIT_FILTERS, AUDIT_PATH, filterAuditEvents, parseAuditEvents,
  type AuditEvent, type AuditFilter,
} from '../lib/audit-activity';

/**
 * Generic audit view (A10): recent own audit rows across cloud and
 * Desktop-local sources, metadata only. Shared by Web and Desktop.
 */
export function AuditActivityView({ events, loadFailed, t }: {
  events: AuditEvent[];
  loadFailed?: boolean;
  t: (key: string) => string;
}) {
  const [filter, setFilter] = useState<AuditFilter>('all');
  const visible = filterAuditEvents(events, filter);
  return (
    <div className="w-full space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">{t('permissions.audit_activity.title')}</h3>
          <p className="text-xs text-muted-foreground">{t('permissions.audit_activity.subtitle')}</p>
        </div>
        <select
          aria-label={t('permissions.audit_activity.filter')}
          value={filter}
          onChange={(event) => setFilter(event.target.value as AuditFilter)}
          className="h-9 rounded-md border border-border bg-transparent px-2 text-xs"
        >
          {AUDIT_FILTERS.map((value) => (
            <option key={value} value={value}>
              {value === 'all' ? t('permissions.audit_activity.all') : value}
            </option>
          ))}
        </select>
      </div>
      {loadFailed ? (
        <p role="alert" className="text-sm text-destructive">{t('permissions.audit_activity.load_failed')}</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('permissions.audit_activity.empty')}</p>
      ) : (
        <ul className="space-y-2">
          {visible.map((event) => (
            <li key={event.id} className="rounded-md border px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono text-xs font-medium">{event.action}</span>
                {event.toolName && <span className="font-mono text-xs">{event.toolName}</span>}
                <span className="ml-auto text-xs text-muted-foreground">
                  {event.at ? new Date(event.at).toLocaleString() : ''}
                </span>
              </div>
              {(event.authorization || event.argsHashPrefix) && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {[event.authorization,
                    event.argsHashPrefix ? `argsHash:${event.argsHashPrefix}…` : undefined]
                    .filter(Boolean).join(' · ')}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AuditActivity() {
  const { t } = useTranslation();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    let active = true;
    api.get(AUDIT_PATH)
      .then((payload) => { if (active) setEvents(parseAuditEvents(payload)); })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, []);
  return <AuditActivityView events={events} loadFailed={loadFailed} t={t} />;
}
