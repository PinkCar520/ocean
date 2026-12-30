import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, MousePointer2, RotateCw } from 'lucide-react';
import { PaneMenu } from './PaneMenu';
import { normalizePreviewUrl } from '../../lib/activity-data';
import type {
  LocalDevServerInfo, LocalSessionBridge,
} from '../../lib/local-session';

type Translate = (key: string, options?: any) => string;

export interface BrowserPaneProps {
  bridge?: LocalSessionBridge;
  workspacePath?: string;
  isLocal: boolean;
  permissionMode: 'manual' | 'auto' | 'bypass';
  changesCount?: number;
  onOpenConfigFile?: () => void;
  onPickElement?: (html: string) => void;
  t: Translate;
}

interface WebviewElement extends HTMLElement {
  src: string;
  reload: () => void;
  goBack: () => void;
  goForward: () => void;
  setZoomFactor: (factor: number) => void;
  capturePage: () => Promise<{ toDataURL: () => string }>;
  getURL: () => string;
  executeJavaScript: (code: string) => Promise<unknown>;
}

const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25, 1.5];
const WIDTH_PRESETS: Array<{ id: string; width: number | null }> = [
  { id: 'full', width: null },
  { id: '1280', width: 1280 },
  { id: '768', width: 768 },
  { id: '390', width: 390 },
];

/**
 * Browser tab (DESIGN.md §5.2): local sessions preview the workspace
 * dev server — detected from package.json/config, ports probed on
 * the host, start/stop/restart own the real process. Desktop renders
 * the preview in a webview (real screenshot capture); Web renders an
 * iframe and says screenshots are unavailable there. Cloud sessions
 * have no local dev server: the tab says so and previews a deployed
 * URL instead.
 */
export function BrowserPane({
  bridge, workspacePath, isLocal, permissionMode, changesCount = 0,
  onOpenConfigFile, onPickElement, t,
}: BrowserPaneProps) {
  const [autoOpen, setAutoOpen] = useState(() => {
    try { return window.localStorage.getItem('ocean.browser.auto-open') !== '0'; }
    catch { return true; }
  });
  const [autoVerify, setAutoVerify] = useState(() => {
    try { return window.localStorage.getItem('ocean.browser.auto-verify') !== '0'; }
    catch { return true; }
  });
  const [keepCookies, setKeepCookies] = useState(() => {
    try {
      return window.localStorage.getItem('ocean.browser.keep-cookies')
        ?? 'until-quit';
    } catch { return 'until-quit'; }
  });
  const persistSetting = (key: string, value: string) => {
    try { window.localStorage.setItem(key, value); } catch { /* noop */ }
  };
  const [info, setInfo] = useState<LocalDevServerInfo | null>(null);
  const [url, setUrl] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [htmlDoc, setHtmlDoc] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [widthPreset, setWidthPreset] = useState('full');
  const [confirming, setConfirming] = useState<'start' | 'restart' | null>(
    null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const webviewRef = useRef<WebviewElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const useWebview = Boolean(bridge) && !htmlDoc;
  const canDetect = Boolean(isLocal && workspacePath
    && bridge?.getLocalDevServer);

  const refresh = useCallback(async () => {
    if (!canDetect || !bridge?.getLocalDevServer || !workspacePath) return;
    try {
      const next = await bridge.getLocalDevServer(workspacePath);
      setInfo(next);
      if (next.running?.url) {
        setUrl((prev) => prev || next.running!.url!);
        setUrlInput((prev) => prev || next.running!.url!);
      }
    } catch (err) {
      setError(t('chat.browser_tab.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    }
  }, [bridge, canDetect, t, workspacePath]);

  useEffect(() => { void refresh(); }, [refresh]);
  // While a dev server we started is coming up, poll for its URL.
  useEffect(() => {
    if (!info?.running || info.running.url) return;
    const timer = setInterval(() => void refresh(), 1500);
    return () => clearInterval(timer);
  }, [info?.running, refresh]);

  useEffect(() => {
    const webview = webviewRef.current;
    if (!webview || !useWebview) return;
    const onNavigate = () => {
      try {
        const current = webview.getURL();
        if (current && current !== 'about:blank') setUrlInput(current);
      } catch { /* guest not ready yet */ }
    };
    webview.addEventListener('did-navigate', onNavigate);
    webview.addEventListener('did-navigate-in-page', onNavigate);
    return () => {
      webview.removeEventListener('did-navigate', onNavigate);
      webview.removeEventListener('did-navigate-in-page', onNavigate);
    };
  }, [useWebview, url]);

  const navigate = (target: string) => {
    try {
      const allowed = (window.localStorage.getItem(
        'ocean.browser.allowed-sites') ?? '')
        .split(',').map((entry) => entry.trim()).filter(Boolean);
      const host = new URL(target).hostname;
      if (allowed.length > 0 && !allowed.includes(host)
          && host !== 'localhost' && host !== '127.0.0.1') {
        setError(t('chat.browser_tab.site_not_allowed', { host }));
        return;
      }
    } catch { /* storage unavailable */ }
    setHtmlDoc(null);
    setUrl(target);
    setUrlInput(target);
    setError(null);
  };

  const go = () => {
    const normalized = normalizePreviewUrl(urlInput);
    if (!normalized) {
      setError(t('chat.browser_tab.invalid_url'));
      return;
    }
    navigate(normalized);
  };

  const devAction = async (action: 'start' | 'stop' | 'restart') => {
    if (!bridge || !workspacePath || busy) return;
    if ((action === 'start' || action === 'restart')
        && permissionMode === 'manual' && confirming !== action) {
      setConfirming(action);
      return;
    }
    setConfirming(null);
    setBusy(true);
    setError(null);
    try {
      const request = {
        workspace: workspacePath, permissionMode,
        confirmed: permissionMode === 'manual',
      };
      const next = action === 'start'
        ? await bridge.startLocalDevServer?.(request)
        : action === 'restart'
          ? await bridge.restartLocalDevServer?.(request)
          : await bridge.stopLocalDevServer?.(workspacePath);
      if (next) {
        setInfo(next);
        if (next.running?.url) navigate(next.running.url);
      }
      if (action !== 'stop') {
        // The server prints its URL shortly after spawn; poll for it.
        setTimeout(() => void refresh(), 1200);
        setTimeout(() => void refresh(), 3000);
      }
    } catch (err) {
      setError(t('chat.browser_tab.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setBusy(false);
    }
  };

  const prevChangesRef = useRef(changesCount);
  useEffect(() => {
    if (changesCount > prevChangesRef.current && autoVerify && url) {
      if (useWebview) webviewRef.current?.reload();
      else setReloadNonce((nonce) => nonce + 1);
    }
    prevChangesRef.current = changesCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changesCount]);

  const pickElement = async () => {
    const webview = webviewRef.current;
    if (!webview?.executeJavaScript) return;
    try {
      await webview.executeJavaScript(`new Promise((resolve) => {
        const handler = (event) => {
          event.preventDefault(); event.stopPropagation();
          document.removeEventListener('click', handler, true);
          resolve(event.target.outerHTML.slice(0, 500));
        };
        document.addEventListener('click', handler, true);
      })`).then((html) => {
        if (typeof html === 'string' && html) onPickElement?.(html);
      });
    } catch (err) {
      setError(t('chat.browser_tab.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const saveScreenshot = async () => {
    const webview = webviewRef.current;
    if (!webview?.capturePage) return;
    try {
      const image = await webview.capturePage();
      const link = document.createElement('a');
      link.href = image.toDataURL();
      link.download = `ocean-browser-${Date.now()}.png`;
      link.click();
    } catch (err) {
      setError(t('chat.browser_tab.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const openHtml = () => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = '.html,.htm,text/html';
    picker.onchange = async () => {
      const file = picker.files?.[0];
      if (!file) return;
      setHtmlDoc(await file.text());
      setUrl('');
      setUrlInput(file.name);
    };
    picker.click();
  };

  const applyZoom = (level: number) => {
    setZoom(level);
    try { webviewRef.current?.setZoomFactor(level); } catch { /* noop */ }
  };

  const width = WIDTH_PRESETS.find(
    (preset) => preset.id === widthPreset)?.width ?? null;
  const running = info?.running ?? null;

  return (
    <div data-browser-pane className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[46px] shrink-0 items-center gap-1 border-b border-border/60 px-3 py-2">
        <button type="button" aria-label={t('chat.browser_tab.back')}
          onClick={() => {
            if (useWebview) webviewRef.current?.goBack();
            else iframeRef.current?.contentWindow?.history.back();
          }}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
          <ArrowLeft className="size-4" />
        </button>
        <button type="button" aria-label={t('chat.browser_tab.forward')}
          onClick={() => {
            if (useWebview) webviewRef.current?.goForward();
            else iframeRef.current?.contentWindow?.history.forward();
          }}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
          <ArrowRight className="size-4" />
        </button>
        <button type="button" aria-label={t('chat.browser_tab.pick_element')}
          title={t('chat.browser_tab.pick_element')}
          disabled={!useWebview || !url}
          onClick={() => void pickElement()}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40">
          <MousePointer2 className="size-4" />
        </button>
        <button type="button" aria-label={t('chat.browser_tab.reload')}
          onClick={() => {
            if (useWebview) webviewRef.current?.reload();
            else setReloadNonce((nonce) => nonce + 1);
          }}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
          <RotateCw className="size-4" />
        </button>
        <input value={urlInput}
          onChange={(event) => setUrlInput(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') go(); }}
          placeholder={t('chat.browser_tab.url_placeholder')}
          aria-label={t('chat.browser_tab.url_placeholder')}
          className="min-w-0 flex-1 rounded-lg border border-border bg-transparent px-2.5 py-1.5 font-mono text-xs outline-none" />
        <button type="button" onClick={go}
          className="shrink-0 rounded-lg bg-muted px-3 py-1.5 text-sm hover:bg-muted/70">
          {t('chat.browser_tab.go')}
        </button>
        <PaneMenu label={t('chat.browser_tab.menu')}
          dataAttr="data-browser-menu"
          items={[
            {
              id: 'screenshot',
              label: t('chat.browser_tab.save_screenshot'),
              disabled: !useWebview || !url,
              reason: !useWebview || !url
                ? t('chat.browser_tab.screenshot_unavailable')
                : undefined,
              onSelect: () => void saveScreenshot(),
            },
            {
              id: 'open-html',
              label: t('chat.browser_tab.open_html'),
              onSelect: openHtml,
            },
            {
              id: 'open-external',
              label: t('chat.browser_tab.open_external'),
              disabled: !url,
              onSelect: () => window.open(url, '_blank', 'noopener'),
            },
            {
              id: 'edit-configuration',
              label: t('chat.browser_tab.edit_configuration'),
              separatorBefore: true,
              disabled: !onOpenConfigFile,
              onSelect: onOpenConfigFile,
            },
            {
              id: 'auto-open',
              label: t('chat.browser_tab.auto_open'),
              checked: autoOpen,
              onSelect: () => {
                const next = !autoOpen;
                setAutoOpen(next);
                persistSetting('ocean.browser.auto-open', next ? '1' : '0');
              },
            },
            {
              id: 'auto-verify',
              label: t('chat.browser_tab.auto_verify'),
              checked: autoVerify,
              onSelect: () => {
                const next = !autoVerify;
                setAutoVerify(next);
                persistSetting(
                  'ocean.browser.auto-verify', next ? '1' : '0');
              },
            },
            {
              id: 'allowed-sites',
              label: t('chat.browser_tab.allowed_sites'),
              onSelect: () => {
                const current = window.localStorage.getItem(
                  'ocean.browser.allowed-sites') ?? '';
                const next = window.prompt(
                  t('chat.browser_tab.allowed_sites_prompt'), current);
                if (next !== null) {
                  persistSetting('ocean.browser.allowed-sites', next);
                }
              },
            },
            ...(['until-quit', 'always', 'never'] as const).map(
              (value, index) => ({
                id: `cookies-${value}`,
                label: `${t('chat.browser_tab.keep_cookies')}: ${t(
                  `chat.browser_tab.cookies_${value.replace('-', '_')}`)}`,
                checked: keepCookies === value,
                separatorBefore: index === 0,
                onSelect: () => {
                  setKeepCookies(value);
                  persistSetting('ocean.browser.keep-cookies', value);
                  if (value === 'never') {
                    void bridge?.clearLocalBrowserData?.()
                      .catch(() => undefined);
                  }
                },
              })),
            {
              id: 'clear-data',
              label: t('chat.browser_tab.clear_data'),
              disabled: !bridge?.clearLocalBrowserData,
              reason: !bridge?.clearLocalBrowserData
                ? t('chat.browser_tab.clear_data_unavailable')
                : undefined,
              onSelect: () => {
                void bridge?.clearLocalBrowserData?.()
                  .then(() => webviewRef.current?.reload())
                  .catch((err: unknown) => setError(
                    t('chat.browser_tab.failed', {
                      message: err instanceof Error
                        ? err.message : String(err),
                    })));
              },
            },
            ...ZOOM_LEVELS.map((level, index) => ({
              id: `zoom-${level}`,
              label: `${t('chat.browser_tab.zoom')} ${Math.round(level * 100)}%`,
              checked: zoom === level,
              separatorBefore: index === 0,
              onSelect: () => applyZoom(level),
            })),
            ...WIDTH_PRESETS.map((preset, index) => ({
              id: `width-${preset.id}`,
              label: `${t('chat.browser_tab.width')}: ${preset.width
                ? `${preset.width}px`
                : t('chat.browser_tab.width_full')}`,
              checked: widthPreset === preset.id,
              separatorBefore: index === 0,
              onSelect: () => setWidthPreset(preset.id),
            })),
          ]} />
      </div>

      {error && (
        <p role="alert" className="shrink-0 px-3 pt-2 text-xs text-status-warning">
          {error}
        </p>
      )}

      <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-background p-3">
        {htmlDoc !== null ? (
          <iframe key={`html-${reloadNonce}`} ref={iframeRef}
            title={t('chat.workspace_tabs.browser')}
            srcDoc={htmlDoc}
            sandbox="allow-scripts allow-same-origin"
            style={{
              width: width ?? '100%', maxWidth: '100%',
              // Chromium zoom for the iframe preview surface.
              zoom,
            } as React.CSSProperties}
            className="h-full shrink-0 border-0" />
        ) : url ? (
          useWebview ? (
            React.createElement('webview', {
              ref: webviewRef,
              src: url,
              partition: 'persist:ocean-browser',
              'data-browser-webview': true,
              style: {
                width: width ?? '100%', maxWidth: '100%', height: '100%',
                flexShrink: 0,
              },
            })
          ) : (
            <iframe key={`${url}-${reloadNonce}`} ref={iframeRef}
              title={t('chat.workspace_tabs.browser')}
              src={url}
              style={{
                width: width ?? '100%', maxWidth: '100%', zoom,
              } as React.CSSProperties}
              className="h-full shrink-0 border-0" />
          )
        ) : (
          busy ? (
            <div className="self-center text-center text-sm text-muted-foreground">
              <div className="mx-auto mb-3 size-5 animate-spin rounded-full border-2 border-border border-t-primary" />
              {t('chat.browser_tab.setting_up')}
            </div>
          ) : (
            <p className="self-center px-4 text-center text-sm text-muted-foreground">
              {t('chat.browser_tab.url_placeholder')}
            </p>
          )
        )}
      </div>
      {canDetect ? (
        <div data-browser-dev-server
          className="mx-auto mb-3 mt-2 w-[min(430px,calc(100%-24px))] shrink-0 rounded-xl bg-muted px-3.5 py-2.5 text-sm">
          {info?.command ? (
            <p className="text-xs text-muted-foreground">
              {t('chat.browser_tab.dev_detected', {
                command: info.command,
              })}
            </p>
          ) : info ? (
            <p className="text-xs text-muted-foreground">
              {t('chat.browser_tab.dev_none')}
            </p>
          ) : null}
          {running && (
            <p className="mt-1 text-xs">
              {t('chat.browser_tab.dev_running', {
                command: running.command, pid: running.pid,
              })}
              {running.url ? ` · ${running.url}` : ''}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {!running && (
              <button type="button" disabled={busy || !info?.script}
                onClick={() => void devAction('start')}
                className="rounded-lg bg-muted px-3 py-1 text-sm hover:bg-muted/70 disabled:opacity-40">
                {t('chat.browser_tab.dev_start')}
              </button>
            )}
            {running && (
              <>
                <button type="button" disabled={busy}
                  onClick={() => void devAction('restart')}
                  className="rounded-lg bg-muted px-3 py-1 text-sm hover:bg-muted/70 disabled:opacity-40">
                  {t('chat.browser_tab.dev_restart')}
                </button>
                <button type="button" disabled={busy}
                  onClick={() => void devAction('stop')}
                  className="rounded-lg border border-border px-3 py-1 text-sm hover:bg-muted disabled:opacity-40">
                  {t('chat.browser_tab.dev_stop')}
                </button>
              </>
            )}
            {confirming && (
              <>
                <span className="text-xs">
                  {t('chat.browser_tab.dev_confirm')}
                </span>
                <button type="button" disabled={busy}
                  onClick={() => void devAction(confirming)}
                  className="rounded-lg bg-muted px-2.5 py-1 text-xs hover:bg-muted/70">
                  {t('chat.browser_tab.confirm')}
                </button>
                <button type="button" onClick={() => setConfirming(null)}
                  className="rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-muted">
                  {t('chat.browser_tab.cancel')}
                </button>
              </>
            )}
          </div>
          {info && info.candidates.length > 0 && (
            <ul className="mt-2 space-y-1">
              {info.candidates.map((candidate) => (
                <li key={candidate.port}
                  className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">
                    {candidate.source === 'config'
                      ? t('chat.browser_tab.candidate_config', {
                          port: candidate.port,
                          reachable: t(candidate.reachable
                            ? 'chat.browser_tab.reachable_suffix'
                            : 'chat.browser_tab.not_reachable_suffix'),
                        })
                      : t('chat.browser_tab.candidate_probe', {
                          port: candidate.port,
                        })}
                  </span>
                  <button type="button"
                    disabled={!candidate.reachable}
                    onClick={() => navigate(candidate.url)}
                    className="shrink-0 rounded-md border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-40">
                    {t('chat.browser_tab.preview_candidate', {
                      url: candidate.url,
                    })}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {running?.outputTail && (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {t('chat.browser_tab.output')}
              </summary>
              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
                {running.outputTail}
              </pre>
            </details>
          )}
        </div>
      ) : (
        <p data-browser-cloud-note
          className="mx-auto mb-3 mt-2 w-[min(430px,calc(100%-24px))] shrink-0 rounded-xl bg-muted px-3.5 py-2.5 text-xs text-muted-foreground">
          {t(isLocal
            ? 'chat.browser_tab.local_unavailable'
            : 'chat.browser_tab.cloud_note')}
        </p>
      )}

    </div>
  );
}

