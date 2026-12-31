import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera, ChevronDown, Circle, Home, PenLine, Power, RefreshCw, RotateCw,
  Search, Smartphone, Square,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';
import type {
  LocalSessionBridge, LocalSimulatorInfo,
} from '../../lib/local-session';
import {
  simulatorScreenshotStale, type SimulatorScreenshot,
} from '../../lib/workspace-panel-boundary';

type Translate = (key: string, options?: any) => string;

export interface SimulatorPaneProps {
  bridge?: LocalSessionBridge;
  t: Translate;
}

/**
 * iOS Simulator tab (DESIGN.md §5.2): real host detection through
 * `xcrun simctl` — device list, boot/shutdown, screenshot, screen
 * recording and annotation on the captured image are real; Home and
 * rotate have no simctl control, so they stay disabled with the
 * reason and Simulator.app is one click away. Non-macOS or missing
 * Xcode shows install guidance. Nothing pretends to embed a device.
 */
export function SimulatorPane({ bridge, t }: SimulatorPaneProps) {
  const [info, setInfo] = useState<LocalSimulatorInfo | null>(null);
  const [selected, setSelected] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [screenshot, setScreenshot] =
    useState<SimulatorScreenshot | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingPath, setRecordingPath] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [eraseConfirming, setEraseConfirming] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const drawingRef = useRef(false);
  const available = Boolean(bridge?.getLocalSimulator);

  const refresh = useCallback(async (retake = false) => {
    if (!bridge?.getLocalSimulator) return;
    try {
      const next = await bridge.getLocalSimulator();
      setInfo(next);
      const target = selected
        && next.devices.some((device) => device.udid === selected)
        ? selected
        : next.devices.find((device) => device.state === 'Booted')
          ?.udid ?? next.devices[0]?.udid ?? '';
      setSelected(target);
      // Refresh also retakes when the (possibly reselected) device
      // is booted, so the shot never silently ages behind a fresh
      // device list.
      const targetDevice = next.devices.find(
        (device) => device.udid === target);
      if (retake && targetDevice?.state === 'Booted'
          && bridge.screenshotLocalSimulator) {
        const shot = await bridge.screenshotLocalSimulator(target);
        setScreenshot({
          dataUrl: shot.dataUrl, capturedAt: Date.now(),
          udid: target, deviceName: targetDevice.name,
        });
        setAnnotating(false);
      }
    } catch (err) {
      setError(t('chat.simulator.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    }
  }, [bridge, selected, t]);

  useEffect(() => { void refresh(); }, [refresh]);

  const device = info?.devices.find((entry) => entry.udid === selected);
  const booted = device?.state === 'Booted';

  const act = async (run: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError(t('chat.simulator.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setBusy(false);
    }
  };

  const markScreenshotStale = () => {
    setScreenshot((prev) => (prev && !prev.stale
      ? { ...prev, stale: true } : prev));
  };

  const takeScreenshot = () => act(async () => {
    if (!bridge?.screenshotLocalSimulator || !selected) return;
    const shot = await bridge.screenshotLocalSimulator(selected);
    setScreenshot({
      dataUrl: shot.dataUrl, capturedAt: Date.now(),
      udid: selected, deviceName: device?.name ?? selected,
    });
    setAnnotating(false);
  });

  const toggleRecording = () => act(async () => {
    if (!bridge || !selected) return;
    if (recording) {
      const done = await bridge.stopLocalSimulatorRecording?.();
      setRecording(false);
      if (done?.path) setRecordingPath(done.path);
    } else {
      await bridge.startLocalSimulatorRecording?.(selected);
      setRecording(true);
      setRecordingPath(null);
    }
  });

  const drawPoint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const rect = canvas.getBoundingClientRect();
    if (canvas.width !== img.naturalWidth) {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
    }
    const x = (event.clientX - rect.left) / rect.width * canvas.width;
    const y = (event.clientY - rect.top) / rect.height * canvas.height;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.strokeStyle = getComputedStyle(document.documentElement)
      .getPropertyValue('--status-danger').trim() || 'red';
    context.lineWidth = Math.max(3, canvas.width / 200);
    context.lineCap = 'round';
    if (drawingRef.current) {
      context.lineTo(x, y);
      context.stroke();
    } else {
      context.beginPath();
      context.moveTo(x, y);
    }
  };

  const saveAnnotated = () => {
    const img = imgRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas || !screenshot) return;
    const out = document.createElement('canvas');
    out.width = img.naturalWidth;
    out.height = img.naturalHeight;
    const context = out.getContext('2d');
    if (!context) return;
    context.drawImage(img, 0, 0);
    context.drawImage(canvas, 0, 0);
    const link = document.createElement('a');
    link.href = out.toDataURL('image/png');
    link.download = `ocean-simulator-${Date.now()}.png`;
    link.click();
  };

  if (!available) {
    return (
      <div data-simulator-unavailable
        className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
        <p className="text-sm text-muted-foreground">
          {t('chat.simulator.unavailable')}
        </p>
        <p className="text-xs text-muted-foreground">
          {t('chat.simulator.install_guide')}
        </p>
      </div>
    );
  }

  const toolButton = (
    id: string, icon: React.ReactNode, label: string,
    onClick?: () => void, disabled = false, title?: string,
  ) => (
    <button key={id} type="button" data-simulator-tool={id}
      disabled={disabled || busy} onClick={onClick}
      aria-label={label} title={title ?? label}
      className="flex h-[34px] w-[38px] items-center justify-center rounded-[9px] text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40">
      {icon}
    </button>
  );

  return (
    <div data-simulator-pane className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[46px] shrink-0 items-center gap-0.5 border-b border-border/60 px-3 py-1.5">
        {([
          ['edit', t('chat.simulator.edit'), [
            {
              id: 'copy', label: `${t('chat.simulator.copy')}  ⌘C`,
              disabled: !booted,
              run: () => act(async () => {
                const got = await bridge
                  ?.getLocalSimulatorPasteboard?.(selected);
                if (got) await navigator.clipboard.writeText(got.text);
              }),
            },
            {
              id: 'paste', label: `${t('chat.simulator.paste')}  ⌘V`,
              disabled: !booted,
              run: () => act(async () => {
                const text = await navigator.clipboard.readText();
                await bridge?.setLocalSimulatorPasteboard?.(
                  selected, text);
              }),
            },
          ]],
          ['device', t('chat.simulator.device'), [
            {
              id: 'restart', label: t('chat.simulator.restart'),
              disabled: !device,
              run: () => act(async () => {
                await bridge?.shutdownLocalSimulator?.(selected)
                  .catch(() => undefined);
                const next = await bridge?.bootLocalSimulator?.(selected);
                if (next) setInfo(next);
                markScreenshotStale();
              }),
            },
            {
              id: 'erase', label: t('chat.simulator.erase'),
              disabled: !device,
              run: () => setEraseConfirming(true),
            },
          ]],
          ['view', t('chat.simulator.view'), [
            {
              id: 'actual', label: `${t('chat.simulator.actual_size')}  ⌘1`,
              run: () => setZoom(1),
            },
            {
              id: 'fit', label: t('chat.simulator.fit_window'),
              run: () => setZoom(0.85),
            },
          ]],
        ] as const).map(([id, label, items]) => (
          <div key={id} className="relative">
            <button type="button" data-simulator-menu={id}
              aria-haspopup="menu" aria-expanded={openMenu === id}
              onClick={() => setOpenMenu(
                openMenu === id ? null : id)}
              className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-[13px] font-semibold hover:bg-foreground/5">
              {label}
              <ChevronDown className="size-3.5 text-muted-foreground" />
            </button>
            {openMenu === id && (
              <div role="menu"
                className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
                  'absolute left-0 top-full mt-1 w-64 border p-1.5')}>
                {items.map((item) => (
                  <button key={item.id} type="button" role="menuitem"
                    disabled={'disabled' in item && item.disabled}
                    onClick={() => { setOpenMenu(null); item.run(); }}
                    className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                      'flex w-full items-center text-left disabled:opacity-50')}>
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        <span className="flex-1" />
        <button type="button" aria-label="zoom out"
          onClick={() => setZoom((value) =>
            Math.max(0.6, Math.round((value - 0.1) * 10) / 10))}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-foreground/5">
          <Search className="size-4" />
        </button>
        <span className="text-xs tabular-nums text-muted-foreground">
          {Math.round(zoom * 100)}%
        </span>
        <button type="button" aria-label="zoom in"
          onClick={() => setZoom((value) =>
            Math.min(1.2, Math.round((value + 0.1) * 10) / 10))}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-foreground/5">
          <Search className="size-4" />
        </button>
      </div>
      {eraseConfirming && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2 text-sm">
          <span className="flex-1">
            {t('chat.simulator.erase_confirm')}
          </span>
          <button type="button" disabled={busy}
            onClick={() => {
              setEraseConfirming(false);
              void act(async () => {
                const next = await bridge?.eraseLocalSimulator?.(selected);
                if (next) setInfo(next);
                markScreenshotStale();
              });
            }}
            className="rounded-lg bg-muted px-3 py-1 text-xs hover:bg-foreground/5">
            {t('chat.simulator.erase')}
          </button>
          <button type="button" onClick={() => setEraseConfirming(false)}
            className="rounded-lg border border-border px-3 py-1 text-xs hover:bg-foreground/5">
            {t('chat.browser_tab.cancel')}
          </button>
        </div>
      )}
      <div className="flex min-h-[42px] shrink-0 items-center gap-2 border-b border-border/60 px-3 py-1.5">
        <select value={selected} aria-label={t('chat.simulator.select')}
          data-simulator-select
          onChange={(event) => setSelected(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-border bg-transparent px-2.5 py-1.5 text-sm outline-none">
          {(info?.devices ?? []).map((entry) => (
            <option key={entry.udid} value={entry.udid}>
              {entry.name} · {entry.runtime} · {t(
                entry.state === 'Booted'
                  ? 'chat.simulator.booted'
                  : 'chat.simulator.shutdown_state')}
            </option>
          ))}
        </select>
        <button type="button" data-simulator-refresh
          onClick={() => void act(() => refresh(true))}
          aria-label={t('chat.simulator.refresh_retake')}
          title={t('chat.simulator.refresh_retake')}
          className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground">
          <RefreshCw className="size-4" />
        </button>
      </div>

      {info && !info.available && (
        <div data-simulator-guidance
          className="mx-3 mt-3 shrink-0 rounded-xl border border-border px-3 py-2 text-sm">
          <p>
            {info.reason === 'not-macos'
              ? t('chat.simulator.not_macos', { platform: info.platform })
              : info.reason === 'xcode-missing'
                ? t('chat.simulator.xcode_missing')
                : t('chat.simulator.simctl_failed', {
                    detail: info.detail ?? '',
                  })}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('chat.simulator.install_guide')}
          </p>
        </div>
      )}
      {info?.available && info.devices.length === 0 && (
        <p data-simulator-no-devices
          className="mx-3 mt-3 shrink-0 rounded-xl border border-border px-3 py-2 text-sm text-muted-foreground">
          {t('chat.simulator.no_devices')}
        </p>
      )}
      {info?.xcodeVersion && (
        <p className="shrink-0 px-3 pt-2 text-xs text-muted-foreground">
          {info.xcodeVersion}
        </p>
      )}

      <div className="mx-auto mt-3 flex shrink-0 items-center gap-1 rounded-[14px] border border-border bg-card p-1.5 shadow-sm">
        {toolButton('boot', <Power className="size-4" />,
          booted ? t('chat.simulator.shutdown') : t('chat.simulator.boot'),
          () => act(async () => {
            const next = booted
              ? await bridge?.shutdownLocalSimulator?.(selected)
              : await bridge?.bootLocalSimulator?.(selected);
            if (next) setInfo(next);
            markScreenshotStale();
          }),
          !device)}
        {toolButton('open-app', <Square className="size-4" />,
          t('chat.simulator.open_app'),
          () => act(async () => {
            await bridge?.openLocalSimulatorApp?.();
          }),
          !info?.available)}
        {toolButton('home', <Home className="size-4" />,
          t('chat.simulator.home'), undefined, true,
          t('chat.simulator.home_rotate_unavailable'))}
        {toolButton('rotate', <RotateCw className="size-4" />,
          t('chat.simulator.rotate'), undefined, true,
          t('chat.simulator.home_rotate_unavailable'))}
        {toolButton('screenshot', <Camera className="size-4" />,
          t('chat.simulator.screenshot'),
          () => void takeScreenshot(), !booted)}
        {toolButton('record',
          recording
            ? <Square className="size-4" />
            : <Circle className="size-4" />,
          recording
            ? t('chat.simulator.record_stop')
            : t('chat.simulator.record'),
          () => void toggleRecording(), !booted && !recording)}
        {toolButton('annotate', <PenLine className="size-4" />,
          t('chat.simulator.annotate'),
          () => setAnnotating((value) => !value), !screenshot)}
      </div>
      <p className="shrink-0 px-3 pt-2 text-center text-xs text-muted-foreground">
        {t('chat.simulator.home_rotate_unavailable')}
      </p>
      {recordingPath && (
        <p className="shrink-0 break-all px-3 pt-2 text-xs text-muted-foreground">
          {t('chat.simulator.recording_saved', { path: recordingPath })}
        </p>
      )}
      {error && (
        <p role="alert" className="shrink-0 px-3 pt-2 text-xs text-status-warning">
          {error}
        </p>
      )}

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-background px-3 py-4">
        {screenshot ? (
          <>
            <p data-simulator-screenshot-meta
              className="mb-2 shrink-0 text-center text-xs text-muted-foreground">
              {t('chat.simulator.screenshot_meta', {
                device: screenshot.deviceName,
                time: new Date(screenshot.capturedAt).toLocaleTimeString(),
              })}
              {simulatorScreenshotStale(
                screenshot, selected, device?.state) && (
                <span data-simulator-screenshot-stale
                  className="ml-2 text-status-warning">
                  {t('chat.simulator.screenshot_stale')}
                </span>
              )}
            </p>
            <div className="relative max-h-full" style={{ transform: `scale(${zoom})` }}>
              <img ref={imgRef} src={screenshot.dataUrl}
                alt={t('chat.simulator.screenshot')}
                className={cn('max-h-full max-w-full object-contain',
                  simulatorScreenshotStale(
                    screenshot, selected, device?.state) && 'opacity-50')} />
              <canvas ref={canvasRef} data-simulator-annotation
                onPointerDown={(event) => {
                  if (!annotating) return;
                  drawingRef.current = false;
                  drawPoint(event);
                  drawingRef.current = true;
                }}
                onPointerMove={(event) => {
                  if (annotating && drawingRef.current) drawPoint(event);
                }}
                onPointerUp={() => { drawingRef.current = false; }}
                className={`absolute inset-0 h-full w-full ${
                  annotating ? 'cursor-crosshair touch-none' : 'pointer-events-none'}`} />
            </div>
            {annotating && (
              <div className="mt-2 flex shrink-0 items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  {t('chat.simulator.annotate_hint')}
                </span>
                <button type="button" onClick={saveAnnotated}
                  className="rounded-lg bg-muted px-3 py-1 text-xs hover:bg-foreground/5">
                  {t('chat.simulator.save_annotated')}
                </button>
                <button type="button"
                  onClick={() => {
                    const canvas = canvasRef.current;
                    canvas?.getContext('2d')
                      ?.clearRect(0, 0, canvas.width, canvas.height);
                  }}
                  className="rounded-lg border border-border px-3 py-1 text-xs hover:bg-foreground/5">
                  {t('chat.simulator.clear_annotation')}
                </button>
              </div>
            )}
          </>
        ) : (
          <div data-simulator-phone
            style={{ transform: `scale(${zoom})` }}
            className="w-[248px] shrink-0 rounded-[44px] border-[3px] border-foreground bg-card px-5 pb-5 pt-3.5 text-center text-foreground shadow-xl">
            <div className="mx-auto mb-6 h-5 w-[74px] rounded-full bg-foreground" />
            <span className="inline-flex size-[58px] items-center justify-center rounded-2xl bg-foreground text-background">
              <Smartphone className="size-6" />
            </span>
            <h3 className="mb-2 mt-4 text-[19px] font-semibold">
              {info?.available && device
                ? device.name
                : t('chat.simulator.install_title')}
            </h3>
            <p className="mb-3.5 text-xs leading-relaxed text-muted-foreground">
              {info?.available && device
                ? `${device.runtime} · ${device.state}`
                : t('chat.simulator.install_body')}
            </p>
            {info?.xcodeVersion && (
              <span className="inline-flex rounded-full bg-status-success/15 px-3 py-1 text-xs font-bold text-status-success">
                {t('chat.simulator.xcode_installed', {
                  version: info.xcodeVersion,
                })}
              </span>
            )}
            <p className="mb-2.5 mt-10 text-[9.5px] leading-relaxed text-muted-foreground">
              Xcode is a trademark of Apple Inc.,<br />
              registered in the U.S. and other countries.
            </p>
            <button type="button" data-simulator-open-xcode
              disabled={!bridge?.openLocalXcode}
              onClick={() => void act(async () => {
                await bridge?.openLocalXcode?.();
              })}
              className="min-h-11 w-full rounded-full bg-foreground py-3 text-[13.5px] font-bold text-background disabled:opacity-40">
              {t('chat.simulator.open_xcode')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
