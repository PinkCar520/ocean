'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  attentionStore,
  parseVersionProbe,
  webBundleDecision,
  type AttentionEvent,
} from '../lib/notification-reliability';
import { isOnline } from '../lib/connectivity';

/**
 * Reliability host (docs/specs/notification-reliability.md §1/§5):
 * one mount per app shell. Syncs the attention badge to the system
 * (desktop dock/taskbar via the host bridge, web title prefix),
 * delivers system notifications for turn completions and pending
 * approvals, routes notification clicks back to the session, and
 * runs the version probe (desktop update banner / web stale-bundle
 * prompt). Renders only the update banner; everything else is
 * side effects.
 */

export interface AttentionBridge {
  notifyAttention?: (event: {
    kind: AttentionEvent['kind'];
    title: string;
    body: string;
    sessionId: string;
  }) => Promise<boolean>;
  setAttentionBadge?: (count: number) => Promise<void>;
  onOpenSession?: (listener: (sessionId: string) => void) => () => void;
  checkForUpdate?: () => Promise<{
    status: 'update' | 'current' | 'unknown';
    currentVersion: string;
    latestVersion: string | null;
    downloadUrl: string | null;
  }>;
  openExternalUrl?: (url: string) => Promise<boolean>;
}

export function attentionBridge(): AttentionBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { api?: AttentionBridge }).api;
}

const WEB_PROBE_INTERVAL_MS = 15 * 60 * 1000;
const DESKTOP_PROBE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const BASELINE_KEY = 'ocean_build_baseline';
const DISMISSED_KEY = 'ocean_update_dismissed';

interface UpdatePrompt {
  kind: 'desktop' | 'web';
  /** Desktop latest version, or web build id. */
  identity: string;
  currentVersion?: string;
  downloadUrl?: string | null;
}

export function ReliabilityHost({ surface, client, onOpenSession }: {
  surface: 'web' | 'desktop';
  /** Version-probe client (web); desktop probes via the bridge. */
  client?: { get: <T>(url: string) => Promise<T> };
  onOpenSession: (sessionId: string) => void;
}) {
  const { t } = useTranslation();
  const badge = useSyncExternalStore(
    attentionStore.subscribe, attentionStore.getBadge, () => 0);
  const [prompt, setPrompt] = useState<UpdatePrompt | null>(null);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const openSessionRef = useRef(onOpenSession);
  openSessionRef.current = onOpenSession;
  const tRef = useRef(t);
  tRef.current = t;

  // ── Badge sync ──
  useEffect(() => {
    if (surface === 'desktop') {
      void attentionBridge()?.setAttentionBadge?.(badge).catch(() => undefined);
      return;
    }
    const apply = () => {
      const base = document.title.replace(/^\(\d+\)\s*/, '');
      const next = badge > 0 ? `(${badge}) ${base}` : base;
      if (document.title !== next) document.title = next;
    };
    apply();
    // The shell retitles per tab; keep the prefix through changes.
    const titleElement = document.querySelector('title');
    if (!titleElement) return;
    const observer = new MutationObserver(apply);
    observer.observe(titleElement, { childList: true });
    return () => observer.disconnect();
  }, [badge, surface]);

  // ── System notifications ──
  useEffect(() => attentionStore.onEvent((event) => {
    const translate = tRef.current;
    const title = event.kind === 'approval-pending'
      ? translate('chat.reliability.notify_approval_title')
      : translate('chat.reliability.notify_completed_title');
    const body = event.title || translate('chat.reliability.untitled_session');
    const bridge = surface === 'desktop' ? attentionBridge() : undefined;
    if (bridge?.notifyAttention) {
      void bridge.notifyAttention({
        kind: event.kind, title, body, sessionId: event.sessionId,
      }).catch(() => undefined);
      return;
    }
    if (surface === 'web'
      && typeof Notification !== 'undefined'
      && Notification.permission === 'granted') {
      try {
        const notification = new Notification(title, {
          body, tag: `ocean-${event.kind}-${event.sessionId}`,
        });
        notification.onclick = () => {
          window.focus();
          openSessionRef.current(event.sessionId);
          notification.close();
        };
      } catch {
        // Notification construction can throw on some platforms;
        // the sidebar dot and title badge still carry the state.
      }
    }
  }), [surface]);

  // Desktop notification click → open the session.
  useEffect(() => {
    if (surface !== 'desktop') return;
    return attentionBridge()?.onOpenSession?.((sessionId) => {
      openSessionRef.current(sessionId);
    });
  }, [surface]);

  // ── Version probe ──
  const probe = useCallback(async () => {
    if (!isOnline()) return;
    try {
      if (surface === 'desktop') {
        const bridge = attentionBridge();
        if (!bridge?.checkForUpdate) return;
        const result = await bridge.checkForUpdate();
        if (result.status !== 'update' || !result.latestVersion) return;
        if (localStorage.getItem(DISMISSED_KEY) === result.latestVersion) return;
        setPrompt({
          kind: 'desktop',
          identity: result.latestVersion,
          currentVersion: result.currentVersion,
          downloadUrl: result.downloadUrl,
        });
        return;
      }
      if (!client) return;
      const payload = await client.get<unknown>('/api/version');
      const versionProbe = parseVersionProbe(payload);
      const baseline = sessionStorage.getItem(BASELINE_KEY);
      const dismissed = localStorage.getItem(DISMISSED_KEY);
      const decision = webBundleDecision({
        baselineBuildId: baseline,
        probeBuildId: versionProbe.buildId,
        dismissedBuildId: dismissed,
      });
      if (decision === 'record-baseline' && versionProbe.buildId) {
        sessionStorage.setItem(BASELINE_KEY, versionProbe.buildId);
      } else if (decision === 'prompt' && versionProbe.buildId) {
        setPrompt({ kind: 'web', identity: versionProbe.buildId });
      }
    } catch {
      // Probe failure is silent by spec: no banner, no false claim.
    }
  }, [surface, client]);

  useEffect(() => {
    void probe();
    const timer = window.setInterval(
      () => void probe(),
      surface === 'desktop' ? DESKTOP_PROBE_INTERVAL_MS : WEB_PROBE_INTERVAL_MS);
    const onFocus = () => void probe();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [probe, surface]);

  if (!prompt) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, prompt.identity);
    } catch { /* dismissal is best-effort */ }
    setPrompt(null);
  };

  return (
    <div
      role="status"
      className="fixed left-1/2 top-3 z-[300] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-2xl border border-border bg-popover px-4 py-2.5 text-sm text-popover-foreground shadow-[0_10px_30px_rgba(0,0,0,0.1)]"
    >
      {prompt.kind === 'desktop'
        ? <Download className="h-4 w-4 shrink-0 text-primary" />
        : <RefreshCw className="h-4 w-4 shrink-0 text-primary" />}
      <span className="min-w-0">
        {prompt.kind === 'desktop'
          ? t('chat.reliability.update_desktop', {
            current: prompt.currentVersion ?? '',
            latest: prompt.identity,
          })
          : t('chat.reliability.update_web')}
        {prompt.kind === 'desktop' && !prompt.downloadUrl && (
          <span className="block text-xs text-muted-foreground">
            {t('chat.reliability.update_no_download')}
          </span>
        )}
        {downloadFailed && (
          <span className="block text-xs text-status-danger">
            {t('chat.reliability.update_download_failed')}
          </span>
        )}
      </span>
      {prompt.kind === 'web' ? (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.98]"
        >
          {t('chat.reliability.update_reload')}
        </button>
      ) : prompt.downloadUrl ? (
        <button
          type="button"
          onClick={() => {
            void attentionBridge()?.openExternalUrl?.(prompt.downloadUrl as string)
              .then((opened) => setDownloadFailed(!opened))
              .catch(() => setDownloadFailed(true));
          }}
          className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.98]"
        >
          {t('chat.reliability.update_download')}
        </button>
      ) : null}
      <button
        type="button"
        onClick={dismiss}
        className="shrink-0 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        {t('chat.reliability.update_later')}
      </button>
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={dismiss}
        className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
