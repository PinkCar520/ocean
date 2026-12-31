import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, MousePointer2, RotateCw, Server, ServerOff, ServerCog, Pencil, Square, Type, X, Send, Check, Globe, Plus, ScrollText, FileCog } from 'lucide-react';
import { PaneMenu } from './PaneMenu';
import { openOverlay, registerOverlay } from '../../lib/overlay-mutex';
import { UI_LAYER } from '../ui/layers';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { globalToast } from '../GlobalToast';
import { inspectElement, drawBrowserMarks, type BrowserMark } from '../../lib/browser-inspector';
import { normalizePreviewUrl } from '../../lib/activity-data';
import {
  BROWSER_IFRAME_SANDBOX, browserSiteAllowed, parseAllowedSites,
} from '../../lib/workspace-panel-boundary';

import {
  browserPartition, parseKeepCookies,
  BROWSER_PARTITION_PERSISTENT, BROWSER_PARTITION_SESSION,
  type KeepCookies,
} from '../../lib/browser-partition';
import type {
  LocalDevServerInfo, LocalSessionBridge, LocalExternalEditor, LocalExternalEditorId,
} from '../../lib/local-session';

type Translate = (key: string, options?: any) => string;

export interface BrowserPaneProps {
  bridge?: LocalSessionBridge;
  workspacePath?: string;
  isLocal: boolean;
  permissionMode: 'manual' | 'auto' | 'bypass';
  changesCount?: number;
  /** Edit .ocean/launch.json: creates it from `template` when absent
   *  (manual tier passes through the in-pane confirmation first).
   *  Absent on cloud sessions, where the menu item says why. */
  onOpenConfigFile?: (input: {
    confirmed: boolean; template: string; editor?: LocalExternalEditorId;
  }) => void;
  onPickElement?: (html: string) => void;
  onScreenshot?: (dataUrl: string) => void;
  t: Translate;
}

interface WebviewElement extends HTMLElement {
  src: string;
  reload: () => void;
  goBack: () => void;
  goForward: () => void;
  capturePage: () => Promise<{ toDataURL: () => string }>;
  getURL: () => string;
  executeJavaScript: (code: string) => Promise<unknown>;
}

function serverErrorSummary(output: string, fallback: string): string {
  const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const portError = [...lines].reverse().find(line =>
    /EADDRINUSE|port\s+\d+\s+is\s+(?:already\s+)?in use/i.test(line));
  const errorLine = [...lines].reverse().find(line =>
    /\b(error|failed|exception)\b/i.test(line));
  return (portError ?? errorLine ?? fallback).slice(0, 500);
}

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
  onOpenConfigFile, onPickElement, onScreenshot, t,
}: BrowserPaneProps) {
  const [autoOpen, setAutoOpen] = useState(() => {
    try { return window.localStorage.getItem('ocean.browser.auto-open') !== '0'; }
    catch { return true; }
  });
  const [autoVerify, setAutoVerify] = useState(() => {
    try { return window.localStorage.getItem('ocean.browser.auto-verify') !== '0'; }
    catch { return true; }
  });
  const [keepCookies, setKeepCookies] = useState<KeepCookies>(() => {
    try {
      return parseKeepCookies(
        window.localStorage.getItem('ocean.browser.keep-cookies'));
    } catch { return 'until-quit'; }
  });
  // `never` gets a fresh guest partition per mount; the nonce is the
  // mount identity, so remounting the tab starts with no cookies.
  const [ephemeralNonce] = useState(() =>
    Math.random().toString(36).slice(2, 10));
  const partition = browserPartition(keepCookies, ephemeralNonce);
  const partitionRef = useRef(partition);
  partitionRef.current = partition;
  const keepCookiesRef = useRef(keepCookies);
  keepCookiesRef.current = keepCookies;
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;
  // Leaving the pane in `never` tier clears its ephemeral partition:
  // nothing is kept between mounts, not just across app quits.
  useEffect(() => () => {
    if (keepCookiesRef.current === 'never') {
      void bridgeRef.current?.clearLocalBrowserData?.(partitionRef.current)
        .catch(() => undefined);
    }
    // Mount/unmount only; refs carry the current tier and partition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const persistSetting = (key: string, value: string) => {
    try { window.localStorage.setItem(key, value); } catch { /* noop */ }
  };
  const [info, setInfo] = useState<LocalDevServerInfo | null>(null);
  const [editors, setEditors] = useState<LocalExternalEditor[]>([]);
  useEffect(() => {
    let active = true;
    void bridge?.listLocalExternalEditors?.().then(list => { if (active) setEditors(list); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [bridge]);
  const configEditor = editors.find(editor => editor.id === 'cursor') ?? editors[0];
  const [url, setUrl] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [confirming, setConfirming] = useState<
    'start' | 'restart' | 'config' | 'save-all' | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingName, setPendingName] = useState<string | undefined>();
  const [pendingDetected, setPendingDetected] = useState<string | undefined>();
  const [showDetection, setShowDetection] = useState(false);
  const [previewPending, setPreviewPending] = useState<string | null>(null);
  const [stoppedPreview, setStoppedPreview] = useState<{
    name?: string;
    label: string;
    failure?: { reason: string; outputTail: string };
  } | null>(null);
  const [failedServers, setFailedServers] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [loadFailure, setLoadFailure] = useState<{
    url: string; message: string;
  } | null>(null);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [allowedSites, setAllowedSites] = useState(() => {
    try {
      return window.localStorage.getItem('ocean.browser.allowed-sites') ?? '';
    } catch { return ''; }
  });
  const [reloadNonce, setReloadNonce] = useState(0);
  const webviewRef = useRef<WebviewElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const useWebview = Boolean(bridge);
  const canDetect = Boolean(isLocal && workspacePath
    && bridge?.getLocalDevServer);

  const updateServerFailure = (name: string, failed: boolean) => {
    setFailedServers(previous => {
      if (previous.has(name) === failed) return previous;
      const next = new Set(previous);
      if (failed) next.add(name);
      else next.delete(name);
      return next;
    });
  };

  const notifyServerFailure = (name: string, message: string) => {
    globalToast(message, 'warning', {
      title: t('chat.browser_tab.server_start_failed_title', { name }),
      durationMs: 8_000,
    });
  };

  const recordServerFailure = (name: string, reason: string, outputTail = '') => {
    updateServerFailure(name, true);
    setStoppedPreview({ name, label: name, failure: { reason, outputTail } });
    notifyServerFailure(name, reason);
    setPreviewPending(null);
  };

  const refresh = useCallback(async () => {
    if (!canDetect || !bridge?.getLocalDevServer || !workspacePath) return;
    try {
      const next = await bridge.getLocalDevServer(workspacePath);
      setInfo(next);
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

  const siteAllowed = (target: string): boolean => {
    let raw = allowedSites;
    try {
      raw = window.localStorage.getItem('ocean.browser.allowed-sites') ?? '';
    } catch { /* keep state copy */ }
    const verdict = browserSiteAllowed(target, raw);
    if (!verdict.allowed) {
      setError(t('chat.browser_tab.site_not_allowed', {
        host: verdict.host || target,
      }));
      return false;
    }
    return true;
  };
  const siteAllowedRef = useRef(siteAllowed);
  siteAllowedRef.current = siteAllowed;

  useEffect(() => {
    const webview = webviewRef.current;
    if (!webview || !useWebview) return;
    const onNavigate = () => {
      try {
        const current = webview.getURL();
        if (current && current !== 'about:blank') setUrlInput(current);
      } catch { /* guest not ready yet */ }
    };
    const onWillNavigate = (event: Event) => {
      const target = (event as Event & { url?: string }).url;
      if (target && !siteAllowedRef.current(target)) {
        event.preventDefault();
      }
    };
    const onNewWindow = (event: Event) => {
      const target = (event as Event & { url?: string }).url;
      event.preventDefault();
      if (!target) return;
      if (siteAllowedRef.current(target)) {
        setUrl(target);
        setUrlInput(target);
        setLoadFailure(null);
        setError(null);
      }
    };
    const onFailLoad = (event: Event) => {
      const failure = event as Event & {
        errorCode?: number; errorDescription?: string;
        validatedURL?: string; isMainFrame?: boolean;
      };
      // -3 is ERR_ABORTED (a newer navigation superseded this one).
      if (failure.isMainFrame === false || failure.errorCode === -3) return;
      setLoadFailure({
        url: failure.validatedURL || url,
        message: failure.errorDescription
          || `error ${failure.errorCode ?? ''}`.trim(),
      });
    };
    const onFinishLoad = () => setLoadFailure(null);
    webview.addEventListener('did-navigate', onNavigate);
    webview.addEventListener('did-navigate-in-page', onNavigate);
    webview.addEventListener('will-navigate', onWillNavigate);
    webview.addEventListener('new-window', onNewWindow);
    webview.addEventListener('did-fail-load', onFailLoad);
    webview.addEventListener('did-finish-load', onFinishLoad);
    return () => {
      webview.removeEventListener('did-navigate', onNavigate);
      webview.removeEventListener('did-navigate-in-page', onNavigate);
      webview.removeEventListener('will-navigate', onWillNavigate);
      webview.removeEventListener('new-window', onNewWindow);
      webview.removeEventListener('did-fail-load', onFailLoad);
      webview.removeEventListener('did-finish-load', onFinishLoad);
    };
  }, [useWebview, url]);

  // Iframe surface: a frame that never fires load is likely refused
  // embedding; state that with retry/external instead of a blank.
  useEffect(() => {
    if (!url || useWebview || iframeLoaded) return;
    const timer = setTimeout(() => {
      setLoadFailure((prev) => prev ?? {
        url, message: t('chat.browser_tab.iframe_blocked_note'),
      });
    }, 8000);
    return () => clearTimeout(timer);
  }, [url, useWebview, iframeLoaded, reloadNonce, t]);

  const navigate = (target: string) => {
    if (!siteAllowed(target)) return;
    setUrl(target);
    setUrlInput(target);
    setStoppedPreview(null);
    setError(null);
    setLoadFailure(null);
    setIframeLoaded(false);
  };

  const go = () => {
    const normalized = normalizePreviewUrl(urlInput);
    if (!normalized) {
      setError(t('chat.browser_tab.invalid_url'));
      return;
    }
    navigate(normalized);
  };

  const detectServers = async () => {
    if (!bridge?.getLocalDevServer || !workspacePath || busy) return;
    setStoppedPreview(null);
    setShowDetection(true);
    setBusy(true);
    setError(null);
    try { setInfo(await bridge.getLocalDevServer(workspacePath)); }
    catch (err) { setError(t('chat.browser_tab.failed', { message: String(err) })); }
    finally { setBusy(false); }
  };

  const saveAllServers = async (confirmed = false) => {
    if (!bridge?.saveAllLocalDevServers || !workspacePath || busy) return;
    if (permissionMode === 'manual' && !confirmed) {
      setConfirming('save-all');
      return;
    }
    setConfirming(null);
    setBusy(true);
    setError(null);
    try {
      setInfo(await bridge.saveAllLocalDevServers({ workspace: workspacePath, permissionMode, confirmed }));
    } catch (err) {
      setError(t('chat.browser_tab.failed', { message: String(err) }));
    } finally { setBusy(false); }
  };

  const clearPreview = () => {
    setUrl('');
    setUrlInput('');
    setPreviewPending(null);
    setLoadFailure(null);
    setInspecting(false);
    setMarkTool(null);
  };

  const previewsServer = (name?: string) => {
    if (name && previewPending === name) return true;
    const server = name
      ? info?.servers?.find(item => item.name === name)?.running
      : info?.running;
    return Boolean(server?.url && url === server.url);
  };

  const devAction = async (action: 'start' | 'stop' | 'restart', name?: string,
    detectedScript?: string, confirmed = false) => {
    if (!bridge || !workspacePath || busy) return;
    if ((action === 'start' || action === 'restart')
        && permissionMode === 'manual' && !confirmed) {
      setPendingName(name);
      setPendingDetected(detectedScript);
      setConfirming(action);
      return;
    }
    setConfirming(null);
    setBusy(true);
    setError(null);
    if (action !== 'stop') setStoppedPreview(null);
    if (name) updateServerFailure(name, false);
    const closeOnStop = action === 'stop' && previewsServer(name);
    if (action !== 'stop') clearPreview();
    try {
      const request = {
        workspace: workspacePath, permissionMode, name, detectedScript,
        confirmed,
      };
      const next = action === 'start'
        ? await bridge.startLocalDevServer?.(request)
        : action === 'restart'
          ? await bridge.restartLocalDevServer?.(request)
          : await bridge.stopLocalDevServer?.(name ? { workspace: workspacePath, name } : workspacePath);
      if (next) {
        setInfo(next);
        if (closeOnStop) {
          const label = name ?? info?.running?.script;
          if (label) setStoppedPreview({ name, label });
          clearPreview();
        }
        const started = name ? next.servers?.find(server => server.name === name)?.running : next.running;
        if (action !== 'stop' && name) {
          setPreviewPending(name);
          setShowDetection(false);
        } else if (action !== 'stop' && started?.url && started.ready) navigate(started.url);
      }
      if (action !== 'stop') {
        // The server prints its URL shortly after spawn; poll for it.
        setTimeout(() => void refresh(), 1200);
        setTimeout(() => void refresh(), 3000);
      }
    } catch (err) {
      if (name && action !== 'stop') {
        const reason = err instanceof Error ? err.message : String(err);
        recordServerFailure(name, reason);
      }
      else setError(t('chat.browser_tab.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!previewPending || !bridge?.getLocalDevServer || !workspacePath) return;
    let active = true;
    const deadline = Date.now() + 60_000;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await bridge.getLocalDevServer!(workspacePath);
        if (!active) return;
        setInfo(next);
        const server = next.servers?.find(item => item.name === previewPending);
        const failure = server?.failure;
        const portConflict = Boolean(failure
          && /EADDRINUSE|port\s+\d+\s+is\s+(?:already\s+)?in use/i.test(failure.outputTail));
        if (portConflict) {
          const port = server?.port ?? '?';
          const reason = failure?.portOwner
            ? t('chat.browser_tab.server_port_owner', {
              port,
              processName: failure.portOwner.processName,
              pid: failure.portOwner.pid,
            })
            : serverErrorSummary(failure?.outputTail ?? '', t('chat.browser_tab.server_not_ready', { port }));
          recordServerFailure(previewPending, reason, failure?.outputTail);
          return;
        }
        if (server?.running?.url && server.running.ready) {
          const target = server.running.url;
          updateServerFailure(previewPending, false);
          setUrl(target); setUrlInput(target);
          setPreviewPending(null);
          return;
        }
        if (!server?.running || Date.now() >= deadline) {
          const port = server?.port ?? '?';
          const outputTail = failure?.outputTail ?? server?.running?.outputTail ?? '';
          const reason = failure
            ? t('chat.browser_tab.server_exited', {
              code: failure.exitCode ?? '?',
            })
            : server?.running
              ? t('chat.browser_tab.server_not_ready', { port })
              : t('chat.browser_tab.server_exited', { code: '?' });
          recordServerFailure(previewPending, serverErrorSummary(outputTail, reason), outputTail);
          return;
        }
      } catch (err) {
        if (!active) return;
        const reason = err instanceof Error ? err.message : String(err);
        recordServerFailure(previewPending, reason);
        return;
      }
      timer = setTimeout(poll, 1000);
    };
    timer = setTimeout(poll, 500);
    return () => { active = false; clearTimeout(timer); };
  }, [previewPending, bridge, workspacePath, t]);

  const prevChangesRef = useRef(changesCount);
  useEffect(() => {
    if (changesCount > prevChangesRef.current && autoVerify && url) {
      if (useWebview) webviewRef.current?.reload();
      else setReloadNonce((nonce) => nonce + 1);
    }
    prevChangesRef.current = changesCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changesCount]);

  const [inspecting, setInspecting] = useState(false);
  const [markTool, setMarkTool] = useState<'select' | 'pen' | 'rect' | 'text' | null>(null);
  const [marks, setMarks] = useState<BrowserMark[]>([]);
  const [toolbarVisible, setToolbarVisible] = useState(true);
  const [textPosition, setTextPosition] = useState<{ x: number; y: number } | null>(null);
  const [annotationText, setAnnotationText] = useState('');
  const [serverOpen, setServerOpen] = useState(false);
  useEffect(() => registerOverlay('browser-server-menu',
    () => setServerOpen(false)), []);
  const [showLogs, setShowLogs] = useState(false);

  const markLayer = useRef<SVGSVGElement | null>(null);
  const drawing = useRef(false);
  const inspectGeneration = useRef(0);

  const stopInspect = useCallback(() => {
    inspectGeneration.current++;
    setInspecting(false);
    void webviewRef.current?.executeJavaScript(
      'window.__oceanInspectCancel?.()').catch(() => undefined);
  }, []);

  const pickElement = useCallback(async () => {
    const webview = webviewRef.current;
    if (!webview?.executeJavaScript) return;
    if (inspecting) { stopInspect(); return; }
    setToolbarVisible(true);
    setMarkTool('select');
    setMarks([]);
    setInspecting(true);
    const generation = ++inspectGeneration.current;
    try {
      const result = await webview.executeJavaScript(
        '(' + inspectElement.toString() + ')()');
      if (generation !== inspectGeneration.current) return;
      if (typeof result === 'string') {
        onPickElement?.(result);
        try { onScreenshot?.((await webview.capturePage()).toDataURL()); } catch { /* guest may have navigated */ }
      }
    } catch (err) {
      if (generation === inspectGeneration.current) setError(t('chat.browser_tab.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      if (generation === inspectGeneration.current) setInspecting(false);
    }
  }, [inspecting, stopInspect, onPickElement, onScreenshot, t]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 's') {
        if (!useWebview || !url) return;
        event.preventDefault();
        void pickElement();
      }
      if (event.key === 'Escape') {
        if (inspecting) stopInspect();
        setMarkTool(null);
        setServerOpen(false);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [pickElement, inspecting, stopInspect, useWebview, url]);

  useEffect(() => {
    setInspecting(false);
    setToolbarVisible(true);
    setMarkTool('select');
    setMarks([]);
    inspectGeneration.current++;
  }, [url]);

  useEffect(() => {
    if (!showLogs || !canDetect) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [showLogs, canDetect, refresh]);

  const markPoint = (event: React.PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  };

  const sendMarks = async () => {
    const guest = webviewRef.current;
    const bounds = markLayer.current?.getBoundingClientRect();
    if (!guest || !bounds || !marks.length) return;
    try {
      const image = (await guest.capturePage()).toDataURL();
      const bitmap = new Image();
      bitmap.src = image;
      await bitmap.decode();
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx || !bounds.width || !bounds.height) return;
      ctx.drawImage(bitmap, 0, 0);
      ctx.scale(canvas.width / bounds.width, canvas.height / bounds.height);
      drawBrowserMarks(ctx, marks);
      onScreenshot?.(canvas.toDataURL('image/png'));
      setMarks([]);
      setTextPosition(null);
      setMarkTool(null);
    } catch (err) {
      setError(t('chat.browser_tab.failed', { message: String(err) }));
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

  const configTemplate = () => {
    const config: Record<string, string | number> = {};
    if (info?.script) config.script = info.script;
    const configCandidate = info?.candidates.find(
      (candidate) => candidate.source === 'config');
    if (configCandidate) config.port = configCandidate.port;
    return `${JSON.stringify(config, null, 2)}\n`;
  };
  const editConfiguration = () => {
    if (!onOpenConfigFile) return;
    if (permissionMode === 'manual' && confirming !== 'config') {
      setConfirming('config');
      return;
    }
    setConfirming(null);
    onOpenConfigFile({
      confirmed: permissionMode === 'manual',
      template: configTemplate(),
      editor: configEditor?.id,
    });
  };
  const selectKeepCookies = (value: KeepCookies) => {
    const previous = keepCookies;
    setKeepCookies(value);
    persistSetting('ocean.browser.keep-cookies', value);
    if (value === 'never') {
      // "Never keep" also purges what the kept tiers stored.
      void bridge?.clearLocalBrowserData?.(BROWSER_PARTITION_PERSISTENT)
        .catch(() => undefined);
      void bridge?.clearLocalBrowserData?.(BROWSER_PARTITION_SESSION)
        .catch(() => undefined);
    } else if (previous === 'never') {
      void bridge?.clearLocalBrowserData?.(
        browserPartition('never', ephemeralNonce))
        .catch(() => undefined);
    }
  };

  const running = info?.running ?? null;
  const activeServers = (info?.servers ?? []).filter(server => server.running);
  const selectedRunning = info?.servers?.find(server => server.running?.url === url)?.running ?? running;
  const logOutput = stoppedPreview?.failure?.outputTail
    || selectedRunning?.outputTail;
  const stopAllServers = () => {
    if (!workspacePath || !bridge?.stopLocalDevServer || busy || activeServers.length === 0) return;
    const previewedServer = activeServers.find(server => previewsServer(server.name));
    setBusy(true);
    void Promise.all(activeServers.map(server =>
      bridge.stopLocalDevServer!({ workspace: workspacePath, name: server.name })))
      .then(() => {
        if (previewedServer) {
          setStoppedPreview({ name: previewedServer.name, label: previewedServer.name });
          clearPreview();
        }
        return refresh();
      })
      .catch(error => setError(String(error)))
      .finally(() => setBusy(false));
  };
  // A manually entered address also opens a browser page, even when Ocean
  // does not own the server process.
  const hasPreviewPage = Boolean(url);

  return (
    <div data-browser-pane className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[46px] shrink-0 items-center gap-1 border-b border-border/60 px-3 py-2">
        <input value={urlInput} data-browser-address
          onChange={(event) => setUrlInput(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') go(); }}
          placeholder={t('chat.browser_tab.url_placeholder')}
          aria-label={t('chat.browser_tab.url_placeholder')}
          className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1.5 text-sm outline-none focus:border-border" />
        <button type="button" data-browser-go
          disabled={!urlInput.trim()} onClick={go}
          className="shrink-0 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40">
          {t('chat.browser_tab.go')}
        </button>
        <button type="button" aria-label={t('chat.browser_tab.back')}
          disabled={!hasPreviewPage}
          onClick={() => {
            if (useWebview) webviewRef.current?.goBack();
            else iframeRef.current?.contentWindow?.history.back();
          }}
          className="rounded-lg p-1.5 text-muted-foreground enabled:hover:bg-foreground/5 enabled:hover:text-foreground disabled:opacity-40">
          <ArrowLeft className="size-4" />
        </button>
        <button type="button" aria-label={t('chat.browser_tab.forward')}
          disabled={!hasPreviewPage}
          onClick={() => {
            if (useWebview) webviewRef.current?.goForward();
            else iframeRef.current?.contentWindow?.history.forward();
          }}
          className="rounded-lg p-1.5 text-muted-foreground enabled:hover:bg-foreground/5 enabled:hover:text-foreground disabled:opacity-40">
          <ArrowRight className="size-4" />
        </button>
        <div className="group relative shrink-0">
          <button type="button" aria-label={t('chat.browser_tab.pick_element')}
            aria-pressed={inspecting}
            disabled={!useWebview || !hasPreviewPage}
            onClick={() => {
              if (inspecting) { stopInspect(); setMarkTool('select'); }
              else { setToolbarVisible(true); void pickElement(); }
            }}
            className={'rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 ' + (inspecting ? 'bg-muted text-foreground' : '')}>
            <MousePointer2 className="size-4" />
          </button>
          {useWebview && hasPreviewPage && <div role="tooltip" className="pointer-events-none absolute right-0 top-full z-40 mt-2 hidden w-64 rounded-lg bg-incognito-chrome px-3 py-2 text-xs text-white shadow-lg group-hover:block group-focus-within:block">
            <div className="mb-1 flex justify-between font-medium">
              <span>{t('chat.browser_tab.pick_element')}</span><span className="text-incognito-muted">⇧⌘S</span>
            </div>
            <span className="text-incognito-muted">{t('chat.browser_tab.pick_description')}</span>
          </div>}
        </div>
        <button type="button" aria-label={t('chat.browser_tab.reload')}
          disabled={!hasPreviewPage}
          onClick={() => {
            if (useWebview) webviewRef.current?.reload();
            else setReloadNonce((nonce) => nonce + 1);
          }}
          className="rounded-lg p-1.5 text-muted-foreground enabled:hover:bg-foreground/5 enabled:hover:text-foreground disabled:opacity-40">
          <RotateCw className="size-4" />
        </button>
        <div className="relative shrink-0" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setServerOpen(false);
        }}>
          <button type="button" aria-label={t('chat.browser_tab.servers')}
            aria-expanded={serverOpen} title={t('chat.browser_tab.servers')}
            onClick={() => { if (!serverOpen) openOverlay('browser-server-menu'); setServerOpen(!serverOpen); if (!serverOpen) void refresh(); }}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
            <Server className="size-4" />
          </button>
          {serverOpen && <div role="menu" className={`absolute right-0 top-full ${UI_LAYER.popover} mt-1 max-h-[calc(100vh-1rem)] w-56 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-border bg-popover p-2 shadow-lg`}>
            <div className="flex items-center justify-between gap-2 px-2 py-1">
              <p className="text-sm text-muted-foreground">{t('chat.browser_tab.servers')}</p>
              <TooltipProvider delayDuration={250}>
                <div className="flex items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span tabIndex={activeServers.length && bridge?.stopLocalDevServer ? undefined : 0} className="inline-flex">
                        <button type="button" aria-label={t('chat.browser_tab.stop_all')}
                          disabled={busy || activeServers.length === 0 || !bridge?.stopLocalDevServer}
                          onClick={stopAllServers}
                          className="rounded-lg p-1.5 text-status-danger transition-colors hover:bg-status-danger-tint/10 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40">
                          <ServerOff className="size-4" />
                        </button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent variant="inverse" side="top">
                      {t('chat.browser_tab.stop_all')}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span tabIndex={canDetect && !busy ? undefined : 0} className="inline-flex">
                        <button type="button" aria-label={t('chat.browser_tab.add_server')}
                          disabled={!canDetect || busy}
                          onClick={() => {
                            void detectServers();
                            setUrl('');
                            setUrlInput('');
                            setServerOpen(false);
                          }}
                          className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:scale-95 disabled:cursor-not-allowed disabled:opacity-40">
                          <span aria-hidden="true" className="relative block size-4">
                            <Server className="size-4" />
                            <Plus className="absolute -right-1 -top-1 size-2.5 rounded-full bg-popover" />
                          </span>
                        </button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent variant="inverse" side="top">
                      {t('chat.browser_tab.add_server')}
                    </TooltipContent>
                  </Tooltip>
                </div>
              </TooltipProvider>
            </div>
            {(info?.servers ?? []).map(server => {
              const address = server.running?.ready ? server.running.url : null;
              const retrying = previewPending === server.name;
              const ready = Boolean(server.running?.ready && address);
              return <div key={server.name} className="flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-muted">
                <button type="button" disabled={!server.running || !address}
                  onClick={() => { if (address) navigate(address); setServerOpen(false); }}
                  className="min-w-0 flex-1 break-words whitespace-normal rounded-lg py-1.5 text-left text-sm">{server.name}</button>
                <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
                  {retrying
                    ? <RotateCw className="size-4 animate-spin text-muted-foreground" />
                    : ready
                      ? <Check className="size-4 text-primary" />
                      : failedServers.has(server.name)
                        ? <X className="size-4 text-status-danger" />
                        : null}
                </span>
                <button type="button" disabled={busy} aria-label={t(server.running ? 'chat.browser_tab.dev_stop' : 'chat.browser_tab.dev_start')}
                  onClick={() => void devAction(server.running ? 'stop' : 'start', server.name)}
                  className={'rounded-lg px-2 py-1 text-sm ' + (server.running ? 'bg-status-danger-tint/15 text-status-danger' : 'bg-muted hover:bg-foreground/10')}>
                  {server.running ? '■' : '▷'}
                </button>
              </div>;
            })}
            {running && <div className="flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-muted">
              <button type="button" className="min-w-0 flex-1 break-words whitespace-normal rounded-lg py-1.5 text-left text-sm"
                disabled={!running.url} onClick={() => { if (running.url) navigate(running.url); setServerOpen(false); }}>
                {running.script}
              </button>
              {url === running.url && <Check className="size-4 text-primary" />}
              <button type="button" disabled={busy} onClick={() => void devAction('stop')}
                className="rounded-lg bg-status-danger-tint/15 px-2 py-1 text-status-danger" aria-label={t('chat.browser_tab.dev_stop')}>■</button>
            </div>}
            <div className="my-2 border-t border-border" />
            <TooltipProvider delayDuration={250}>
              <div className="flex items-center justify-end gap-1 px-1">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={canDetect ? undefined : 0} className="inline-flex">
                      <button type="button" role="menuitemcheckbox"
                        aria-label={t(showLogs
                          ? 'chat.browser_tab.hide_logs'
                          : 'chat.browser_tab.show_logs')}
                        aria-checked={showLogs}
                        data-server-menu-action="logs"
                        disabled={!canDetect}
                        onClick={() => {
                          setShowLogs(value => !value);
                          void refresh();
                          setServerOpen(false);
                        }}
                        data-state={showLogs ? 'on' : 'off'}
                        className={`rounded-lg p-2 transition-colors active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 ${showLogs
                          ? 'bg-primary/10 text-primary hover:bg-primary/15'
                          : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
                        <ScrollText className="size-4" />
                      </button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent variant="inverse" side="top">
                    {t(showLogs
                      ? 'chat.browser_tab.hide_logs'
                      : 'chat.browser_tab.show_logs')}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={onOpenConfigFile ? undefined : 0} className="inline-flex">
                      <button type="button" role="menuitem"
                        aria-label={t('chat.browser_tab.edit_configuration')}
                        data-server-menu-action="edit-configuration"
                        data-state={onOpenConfigFile ? 'available' : 'unavailable'}
                        disabled={!onOpenConfigFile}
                        onClick={() => {
                          editConfiguration();
                          setServerOpen(false);
                        }}
                        className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:scale-95 focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50">
                        <FileCog className="size-4" />
                      </button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent variant="inverse" side="top">
                    {t(onOpenConfigFile
                      ? 'chat.browser_tab.edit_configuration'
                      : 'chat.browser_tab.edit_configuration_unavailable')}
                  </TooltipContent>
                </Tooltip>
              </div>
            </TooltipProvider>
          </div>}
        </div>
        <PaneMenu label={t('chat.browser_tab.menu')} compact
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
              id: 'more-settings',
              label: t('chat.browser_tab.more_settings'),
              children: [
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
                  setAllowedSites(next);
                }
              },
            },
              ],
            },
            {
              id: 'cookie-settings',
              label: t('chat.browser_tab.keep_cookies'),
              suffix: t('chat.browser_tab.cookies_' + keepCookies.replace('-', '_')),
              separatorBefore: true,
              children: [
            ...(['until-quit', 'always', 'never'] as const).map(
              (value, index) => ({
                id: `cookies-${value}`,
                label: t(`chat.browser_tab.cookies_${value.replace('-', '_')}`),
                checked: keepCookies === value,
                separatorBefore: index === 0,
                // No guest session on this surface: no partition to
                // control, so the tier is stated unavailable.
                disabled: !bridge?.clearLocalBrowserData,
                reason: !bridge?.clearLocalBrowserData
                  ? t('chat.browser_tab.cookies_unavailable')
                  : undefined,
                onSelect: () => selectKeepCookies(value),
              })),
              ],
            },
            {
              id: 'clear-data',
              label: t('chat.browser_tab.clear_data'),
              danger: true,
              disabled: !bridge?.clearLocalBrowserData,
              reason: !bridge?.clearLocalBrowserData
                ? t('chat.browser_tab.clear_data_unavailable')
                : undefined,
              onSelect: () => {
                void bridge?.clearLocalBrowserData?.(partition)
                  .then(() => webviewRef.current?.reload())
                  .catch((err: unknown) => setError(
                    t('chat.browser_tab.failed', {
                      message: err instanceof Error
                        ? err.message : String(err),
                    })));
              },
            },
          ]} />
      </div>

      {error && (
        <p role="alert" className="shrink-0 px-3 pt-2 text-xs text-status-warning">
          {error}
        </p>
      )}
      {confirming === 'save-all' && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-2 text-xs">
          <span>{t('chat.browser_tab.save_all_confirm')}</span>
          <button type="button" onClick={() => void saveAllServers(true)}
            className="rounded-lg bg-muted px-2.5 py-1">{t('chat.browser_tab.confirm')}</button>
          <button type="button" onClick={() => setConfirming(null)}
            className="rounded-lg border border-border px-2.5 py-1">{t('chat.browser_tab.cancel')}</button>
        </div>
      )}
      {(confirming === 'start' || confirming === 'restart') && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-2 text-xs">
          <span>{t('chat.browser_tab.server_confirm')}</span>
          <button type="button" onClick={() => void devAction(confirming, pendingName, pendingDetected, true)}
            className="rounded-lg bg-muted px-2.5 py-1">{t('chat.browser_tab.confirm')}</button>
          <button type="button" onClick={() => setConfirming(null)}
            className="rounded-lg border border-border px-2.5 py-1">{t('chat.browser_tab.cancel')}</button>
        </div>
      )}
      {confirming === 'config' && (
        <div data-browser-config-confirm
          className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-2 text-xs">
          <span>{t('chat.browser_tab.edit_configuration_confirm')}</span>
          <button type="button" onClick={editConfiguration}
            className="rounded-lg bg-muted px-2.5 py-1 text-xs hover:bg-foreground/5">
            {t('chat.browser_tab.confirm')}
          </button>
          <button type="button" onClick={() => setConfirming(null)}
            className="rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-foreground/5">
            {t('chat.browser_tab.cancel')}
          </button>
        </div>
      )}

      {url && !useWebview && parseAllowedSites(allowedSites).length > 0 && (
        <p data-browser-iframe-nav-note
          className="shrink-0 px-3 pt-1.5 text-[11px] text-muted-foreground">
          {t('chat.browser_tab.iframe_nav_note')}
        </p>
      )}
      <div className="relative flex min-h-0 flex-1 justify-center overflow-auto bg-background p-3">
        {loadFailure && url && (
          <div role="alert" data-browser-load-failed
            className="absolute left-1/2 top-3 z-30 w-[min(420px,calc(100%-2rem))] -translate-x-1/2 rounded-xl border border-border bg-popover p-3 shadow-lg">
            <p className="text-sm font-medium">
              {t('chat.browser_tab.load_failed')}
            </p>
            <p className="mt-1 break-all text-xs text-muted-foreground">
              {t('chat.browser_tab.load_failed_detail', {
                url: loadFailure.url, message: loadFailure.message,
              })}
            </p>
            <div className="mt-2 flex gap-2">
              <button type="button" data-browser-retry
                onClick={() => {
                  setLoadFailure(null);
                  setIframeLoaded(false);
                  if (useWebview) webviewRef.current?.reload();
                  else setReloadNonce((nonce) => nonce + 1);
                }}
                className="rounded-lg bg-muted px-2.5 py-1 text-xs hover:bg-foreground/10">
                {t('chat.browser_tab.retry')}
              </button>
              <button type="button" data-browser-open-external
                onClick={() => window.open(
                  loadFailure.url, '_blank', 'noopener')}
                className="rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-foreground/5">
                {t('chat.browser_tab.open_external_retry')}
              </button>
            </div>
          </div>
        )}
        {url ? (
          useWebview ? (
            React.createElement('webview', {
              // Partition is fixed at attach time; the key remounts
              // the guest when the cookie tier changes.
              key: partition,
              ref: webviewRef,
              src: url,
              partition,
              'data-browser-webview': true,
              style: {
                width: '100%', maxWidth: '100%', height: '100%',
                flexShrink: 0,
              },
            })
          ) : (
            <iframe key={`${url}-${reloadNonce}`} ref={iframeRef}
              title={t('chat.workspace_tabs.browser')}
              src={url}
              sandbox={BROWSER_IFRAME_SANDBOX}
              onLoad={() => { setIframeLoaded(true); setLoadFailure(null); }}
              onError={() => setLoadFailure({
                url, message: t('chat.browser_tab.iframe_blocked_note'),
              })}
              style={{ width: '100%', maxWidth: '100%' }}
              className="h-full shrink-0 border-0" />
          )
        ) : (
          busy || previewPending ? (
            <div className="self-center text-center text-sm text-muted-foreground">
              <div className="mx-auto mb-3 size-5 animate-spin rounded-full border-2 border-border border-t-primary" />
              {t('chat.browser_tab.setting_up')}
            </div>
          ) : stoppedPreview ? (
            <div className="w-full max-w-md self-center px-4">
              <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
                <Server className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{stoppedPreview.label}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {t(stoppedPreview.failure
                    ? 'chat.browser_tab.dev_failed'
                    : 'chat.browser_tab.dev_stopped')}
                </span>
                <button type="button"
                  disabled={!bridge?.restartLocalDevServer && !bridge?.startLocalDevServer}
                  onClick={() => void devAction(
                    bridge?.restartLocalDevServer ? 'restart' : 'start',
                    stoppedPreview.name,
                  )}
                  className="shrink-0 rounded-md bg-background px-2 py-1 text-xs hover:bg-foreground/10 disabled:opacity-40">
                  {t('chat.browser_tab.dev_restart')}
                </button>
              </div>
              {stoppedPreview.failure ? (
                null
              ) : (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  {t('chat.browser_tab.dev_stopped_note')}
                </p>
              )}
            </div>
          ) : canDetect ? (
            <div className="w-full max-w-md self-center px-4 text-center text-sm">
              {showDetection ? <>
                <p className="mb-3 text-muted-foreground">{t('chat.browser_tab.detected_servers')}</p>
                <div className="overflow-hidden rounded-xl border border-border text-left">
                  {(info?.detected ?? []).filter(item => !info?.servers?.some(server => server.name === item.script)).map(item =>
                    <div key={item.script} className="flex items-center gap-2 border-b border-border px-3 py-2 last:border-b-0">
                      <Server className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate font-mono">{item.command}</span>
                      <div className="flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground">
                        {item.framework && <span>{item.framework}</span>}
                        <span>{item.port ? ':' + item.port : t('chat.browser_tab.port_unknown')}</span>
                      </div>
                      <button type="button" disabled={Boolean(info?.configError)}
                        onClick={() => {
                          const reachable = info?.candidates.find(candidate => candidate.port === item.port && candidate.reachable);
                          if (reachable) navigate(reachable.url);
                          else void devAction('start', item.script, item.script);
                        }}
                        title={info?.candidates.some(candidate => candidate.port === item.port && candidate.reachable)
                          ? t('chat.browser_tab.port_responding') : undefined}
                        className="rounded-lg bg-muted px-2 py-1 hover:bg-foreground/10 disabled:opacity-40">
                        {t(info?.candidates.some(candidate => candidate.port === item.port && candidate.reachable)
                          ? 'chat.browser_tab.open_server' : 'chat.browser_tab.run_server')}
                      </button>
                    </div>)}
                  {(info?.servers ?? []).map(server =>
                    <div key={server.name} className="flex items-center gap-2 border-b border-border px-3 py-2 last:border-b-0">
                      <Server className="size-4 text-muted-foreground" />
                      <span className="flex-1">{server.name}</span>
                      <span className="w-20 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                        {server.port ? ':' + server.port : t('chat.browser_tab.port_unknown')}
                      </span>
                      <button type="button" onClick={() => {
                        if (server.running?.url && server.running.ready) navigate(server.running.url);
                        else if (server.running) setPreviewPending(server.name);
                        else void devAction('start', server.name);
                      }} className="rounded-lg bg-muted px-2 py-1 hover:bg-foreground/10">
                        {t(server.running ? 'chat.browser_tab.open_server' : 'chat.browser_tab.run_server')}
                      </button>
                    </div>)}
                </div>
                {!(info?.detected?.length || info?.servers?.length) && <p className="text-muted-foreground">{t('chat.browser_tab.no_servers')}</p>}
                {info?.configError && <div className="mt-2 text-status-warning">
                  <p role="alert">{info.configError}</p>
                  {onOpenConfigFile && <button type="button" onClick={editConfiguration}
                    className="mt-1 underline">{t('chat.browser_tab.edit_configuration')}</button>}
                </div>}
                <TooltipProvider>
                <div className="mt-4 flex items-center justify-center gap-2">
                  <Tooltip>
                    <TooltipTrigger asChild><button type="button"
                      onClick={() => setShowDetection(false)}
                      className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-foreground hover:bg-foreground/10">
                      <ArrowLeft className="size-3.5" />
                      {t('chat.browser_tab.back_servers')}
                    </button></TooltipTrigger>
                    <TooltipContent variant="inverse" side="top">
                      {t('chat.browser_tab.back_servers')}
                    </TooltipContent>
                  </Tooltip>
                  {!!info?.detected?.length && (() => {
                    const allSaved = info.detected.every(item => info.servers?.some(server => server.name === item.script));
                    const label = t(allSaved ? 'chat.browser_tab.all_saved' : 'chat.browser_tab.save_all');
                    const unavailable = !bridge?.saveAllLocalDevServers;
                    return <Tooltip>
                      <TooltipTrigger asChild><span tabIndex={busy || allSaved || Boolean(info.configError) || unavailable ? 0 : undefined}>
                      <button type="button" aria-label={label} disabled={busy || allSaved || Boolean(info.configError) || unavailable}
                        onClick={() => void saveAllServers()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-muted px-3 py-2 text-sm font-medium text-foreground enabled:hover:bg-foreground/10 disabled:cursor-not-allowed disabled:text-foreground">
                        {allSaved ? <Check className="size-3.5" /> : <ServerCog className="size-3.5" strokeWidth={1.7} />}
                        {label}
                      </button></span></TooltipTrigger>
                      <TooltipContent variant="inverse" side="top">
                        {unavailable ? t('chat.browser_tab.restart_desktop') : allSaved ? label : t('chat.browser_tab.save_all_tip')}
                      </TooltipContent>
                    </Tooltip>;
                  })()}
                </div>
                </TooltipProvider>
              </> : <>
                <Globe className="mx-auto mb-3 size-6 text-muted-foreground" />
                <p className="font-medium">{t('chat.browser_tab.preview_app')}</p>
                <p className="mt-1 text-muted-foreground">{t('chat.browser_tab.preview_description')}</p>
                <button type="button" onClick={() => void detectServers()}
                  className="mt-3 rounded-lg bg-muted px-3 py-2 hover:bg-foreground/10">{t('chat.browser_tab.detect_servers')}</button>
              </>}
            </div>
          ) : (
            <div className="max-w-md self-center px-4 text-center text-sm text-muted-foreground">
              <Globe className="mx-auto mb-3 size-6" />
              <p>{t(isLocal
                ? 'chat.browser_tab.local_unavailable'
                : 'chat.browser_tab.cloud_note')}</p>
              <p className="mt-1">{t('chat.browser_tab.empty_url_hint')}</p>
            </div>
          )
        )}
        {useWebview && url && toolbarVisible && <>
          {markTool && markTool !== 'select' && <svg ref={markLayer} className="absolute inset-3 z-10 h-[calc(100%-24px)] w-[calc(100%-24px)] touch-none"
            onPointerDown={event => {
              const point = markPoint(event);
              if (markTool === 'text') {
                setTextPosition(point);
                setAnnotationText('');
                return;
              }
              event.currentTarget.setPointerCapture(event.pointerId);
              drawing.current = true;
              setMarks(prev => [...prev, { kind: markTool, points: [point] }]);
            }}
            onPointerMove={event => {
              if (!drawing.current) return;
              const point = markPoint(event);
              setMarks(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last) next[next.length - 1] = { ...last, points: last.kind === 'rect'
                  ? [last.points[0], point] : [...last.points, point] };
                return next;
              });
            }}
            onPointerUp={() => { drawing.current = false; }}
            onPointerCancel={() => { drawing.current = false; }}>
            {marks.map((mark, index) => {
              const first = mark.points[0], last = mark.points[mark.points.length - 1];
              if (!first || !last) return null;
              return mark.kind === 'rect'
                ? <rect key={index} x={Math.min(first.x, last.x)} y={Math.min(first.y, last.y)}
                    width={Math.abs(last.x - first.x)} height={Math.abs(last.y - first.y)} fill="none" stroke="var(--annotation-stroke)" strokeWidth="3" />
                : mark.kind === 'text'
                  ? <text key={index} x={first.x} y={first.y} fill="var(--annotation-stroke)" fontSize="16" fontWeight="bold">{mark.text}</text>
                  : <polyline key={index} points={mark.points.map(p => p.x + ',' + p.y).join(' ')}
                      fill="none" stroke="var(--annotation-stroke)" strokeWidth="3" strokeLinecap="round" />;
            })}
          </svg>}
          {textPosition && markTool === 'text' && <form
            className="absolute z-20 flex gap-1 rounded-lg border border-border bg-popover p-1 shadow-md"
            style={{ left: textPosition.x + 12, top: textPosition.y + 12 }}
            onSubmit={event => {
              event.preventDefault();
              if (annotationText.trim()) setMarks(prev => [...prev, {
                kind: 'text', points: [textPosition], text: annotationText.trim(),
              }]);
              setTextPosition(null);
            }}>
            <input autoFocus value={annotationText} onChange={event => setAnnotationText(event.target.value)}
              placeholder={t('chat.browser_tab.annotation_text')}
              className="w-32 bg-transparent px-1 text-sm outline-none" />
            <button type="submit" aria-label={t('chat.browser_tab.confirm')}><Check className="size-4" /></button>
            <button type="button" onClick={() => setTextPosition(null)} aria-label={t('chat.browser_tab.cancel')}><X className="size-4" /></button>
          </form>}
          <div className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-2xl border border-border bg-popover p-1 shadow-ocean-overlay">
            {(['select', 'pen', 'rect', 'text'] as const).map(tool => {
              const Icon = tool === 'select' ? MousePointer2 : tool === 'pen' ? Pencil : tool === 'rect' ? Square : Type;
              return <button key={tool} type="button" aria-label={t('chat.browser_tab.' + (tool === 'select' ? 'pick_element' : tool))}
                title={t('chat.browser_tab.' + (tool === 'select' ? 'pick_element' : tool))} onClick={() => {
                  if (tool === 'select') { if (!inspecting) void pickElement(); }
                  else { stopInspect(); setMarkTool(tool); }
                }}
                className={'rounded-lg p-2 ' + (markTool === tool ? 'bg-muted' : 'hover:bg-muted')}><Icon className="size-4" /></button>;
            })}
            {marks.length > 0 && <button type="button" title={t('chat.browser_tab.send_marks')}
              onClick={() => void sendMarks()} className="rounded-lg p-2 hover:bg-muted"><Send className="size-4" /></button>}
            <button type="button" title={t('chat.browser_tab.cancel')} onClick={() => { stopInspect(); setMarkTool(null); setMarks([]); setTextPosition(null); setToolbarVisible(false); }}
              className="rounded-lg p-2 hover:bg-muted"><X className="size-4" /></button>
          </div>
        </>}

      </div>
      {showLogs && <div className="shrink-0 border-t border-border p-3">
        <p className="text-xs text-muted-foreground">{t('chat.browser_tab.output')}</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">{logOutput || t('chat.browser_tab.no_logs')}</pre>
      </div>}


    </div>
  );
}

