import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck, ShieldAlert, ShieldQuestion, PauseCircle } from 'lucide-react';
import { cn } from '../lib/utils';
import { api } from '../lib/api-client';
import {
  CLASSIFIER_AUDIT_PATH, parseClassifierEvents, classifierPaused,
  type ClassifierEvent,
} from '../lib/classifier-activity';

/**
 * Auto classifier observability: recent verdicts from the
 * Gateway audit log so a blocked user can see why, shadow decisions are
 * visible as observe-only, and a tripped circuit breaker is explicit.
 * Shared by Web and Desktop via packages/ui.
 */
export function ClassifierActivityView({ events, loadFailed, t }: {
  events: ClassifierEvent[];
  /** Request failed: distinct from a genuinely empty activity log. */
  loadFailed?: boolean;
  t: (key: string) => string;
}) {
  const paused = classifierPaused(events);
  return (
    <div className="w-full space-y-3">
      <div>
        <h3 className="text-sm font-medium">{t('permissions.classifier_activity.title')}</h3>
        <p className="text-xs text-muted-foreground">{t('permissions.classifier_activity.subtitle')}</p>
      </div>
      {paused && (
        <div className="flex items-center gap-2 rounded-md bg-status-warning-tint/10 px-3 py-2 text-sm text-status-warning">
          <PauseCircle className="size-4 shrink-0" />
          {t('permissions.classifier_activity.paused')}
        </div>
      )}
      {loadFailed ? (
        <p role="alert" className="text-sm text-destructive">{t('permissions.classifier_activity.load_failed')}</p>
      ) : events.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('permissions.classifier_activity.empty')}</p>
      ) : (
        <ul className="space-y-2">
          {events.map((e) => {
            const blocked = e.outcome.endsWith('block');
            const fallback = e.outcome.endsWith('fallback') || e.outcome === 'fallback-ask';
            const Icon = blocked ? ShieldAlert : fallback ? ShieldQuestion : ShieldCheck;
            return (
              <li key={e.id} className="rounded-md border px-3 py-2">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Icon className={cn('size-4 shrink-0',
                    blocked ? 'text-destructive' : fallback ? 'text-status-warning' : 'text-status-success')} />
                  <span className="font-medium">{t(`permissions.classifier_activity.outcome.${e.outcome}`)}</span>
                  {e.lifeScene && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      {t('permissions.classifier_activity.life_scene')}
                    </span>
                  )}
                  {e.shadow && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      {t('permissions.classifier_activity.shadow')}
                    </span>
                  )}
                  <span className="font-mono text-xs">{e.toolName}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {e.at ? new Date(e.at).toLocaleString() : ''}
                  </span>
                </div>
                {e.reason && <p className="mt-1 text-sm text-muted-foreground">{e.reason}</p>}
                {(e.model || e.latencyMs !== undefined) && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {[e.model, e.latencyMs !== undefined ? `${e.latencyMs}ms` : undefined]
                      .filter(Boolean).join(' · ')}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ClassifierActivity() {
  const { t } = useTranslation();
  const [events, setEvents] = useState<ClassifierEvent[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    let active = true;
    api.get(CLASSIFIER_AUDIT_PATH)
      .then((payload) => { if (active) setEvents(parseClassifierEvents(payload)); })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, []);
  return <ClassifierActivityView events={events} loadFailed={loadFailed} t={t} />;
}
