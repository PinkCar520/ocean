import React, { useEffect, useRef, useState } from 'react';
import { Eraser, RotateCcw } from 'lucide-react';
import type { LocalSessionBridge } from '../../lib/local-session';
import {
  normalizeTerminalError, terminalSessions,
  type TerminalSessionState,
} from '../../lib/terminal-session';

type Translate = (key: string, options?: any) => string;
type XTerm = InstanceType<typeof import('@xterm/xterm').Terminal>;
type FitAddon = InstanceType<typeof import('@xterm/addon-fit').FitAddon>;

export interface TerminalPaneProps {
  bridge?: LocalSessionBridge;
  workspacePath?: string;
  /** Shell identity: one PTY per chat session, kept alive across
   *  tab/session switches by the store. Defaults to the workspace. */
  sessionKey?: string;
  t: Translate;
}

/** Emulator theme built solely from the `--terminal-pane-*`
 *  tokens (surface/foreground/cursor/selection and the ANSI
 *  palette live in tokens.css, always light in both themes and
 *  incognito). No literal fallbacks: the tokens are defined in
 *  `:root` wherever the pane renders, and a missing stylesheet
 *  leaves the emulator on its own defaults rather than a second,
 *  diverging copy of the palette in code. The emulator also
 *  enforces a minimum contrast ratio. */
function paneTheme() {
  const styles = typeof document === 'undefined' ? null
    : getComputedStyle(document.documentElement);
  const token = (name: string) =>
    styles?.getPropertyValue(name).trim() || undefined;
  const ansi = (name: string) => token(`--terminal-pane-ansi-${name}`);
  return {
    background: token('--terminal-pane-surface'),
    foreground: token('--terminal-pane-foreground'),
    cursor: token('--terminal-pane-cursor'),
    cursorAccent: token('--terminal-pane-surface'),
    selectionBackground: token('--terminal-pane-selection'),
    black: ansi('black'), red: ansi('red'), green: ansi('green'),
    yellow: ansi('yellow'), blue: ansi('blue'),
    magenta: ansi('magenta'), cyan: ansi('cyan'), white: ansi('white'),
    brightBlack: ansi('bright-black'), brightRed: ansi('bright-red'),
    brightGreen: ansi('bright-green'),
    brightYellow: ansi('bright-yellow'),
    brightBlue: ansi('bright-blue'),
    brightMagenta: ansi('bright-magenta'),
    brightCyan: ansi('bright-cyan'),
    brightWhite: ansi('bright-white'),
  };
}

/** Known host failure causes get localized copy; anything else
 *  shows the host detail verbatim rather than a vague failure. */
function localizedError(message: string, t: Translate): string {
  if (message.includes('native PTY')) {
    return t('chat.local.panes.terminal_error_pty');
  }
  if (message.includes('terminals can run at once')) {
    return t('chat.local.panes.terminal_error_limit');
  }
  if (message.includes('Workspace not found')
    || message.includes('not a directory')) {
    return t('chat.local.panes.terminal_error_workspace');
  }
  return message;
}

function openExternalLink(uri: string): void {
  // Only web links leave the terminal; other schemes stay inert.
  if (/^https?:\/\//i.test(uri)) {
    window.open(uri, '_blank', 'noopener,noreferrer');
  }
}

/**
 * Real PTY terminal for a local session: opening the tab starts the
 * shell in the bound workspace and the prompt is the input — block
 * cursor, inline typing, Ctrl+C interrupts through the PTY line
 * discipline, Ctrl+D sends EOF. No start button, no header row, no
 * separate input box. Always light surface with black text.
 *
 * The shell itself is owned by `terminalSessions`, not by this
 * component: unmounting (tab hide, session switch, StrictMode
 * remount) detaches the emulator and replays scrollback on return;
 * only closing the tab ends the shell.
 */
export function TerminalPane({
  bridge, workspacePath, sessionKey, t,
}: TerminalPaneProps) {
  const key = sessionKey ?? workspacePath ?? '';
  const available = Boolean(
    bridge?.startLocalTerminal && bridge?.onLocalTerminalEvent
    && workspacePath && key);
  const [state, setState] = useState<TerminalSessionState | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;
  const tRef = useRef(t);
  tRef.current = t;
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    if (!available || !workspacePath) {
      setState(null);
      return;
    }
    const host = hostRef.current;
    const currentBridge = bridgeRef.current;
    if (!host || !currentBridge) return;
    let cancelled = false;
    let term: XTerm | null = null;
    let fit: FitAddon | null = null;
    let ready = false;
    let observer: ResizeObserver | null = null;
    let unsubscribe: (() => void) | null = null;
    let wasVisible = false;

    const formatExit = (code: string) =>
      tRef.current('chat.local.panes.terminal_exited', { code });

    const attach = async () => {
      const [{ Terminal }, { FitAddon: Fit }, { Unicode11Addon },
        { WebLinksAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/addon-unicode11'),
        import('@xterm/addon-web-links'),
        import('@xterm/xterm/css/xterm.css'),
      ]);
      if (cancelled) return;
      term = new Terminal({
        cursorStyle: 'block',
        cursorBlink: true,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, '
          + '"PingFang SC", "Microsoft YaHei", "Noto Sans Mono CJK SC", monospace',
        fontSize: 13,
        lineHeight: 1.4,
        scrollback: 10_000,
        macOptionIsMeta: true,
        rightClickSelectsWord: false,
        drawBoldTextInBrightColors: false,
        minimumContrastRatio: 4.5,
        allowProposedApi: true,
        theme: paneTheme(),
        linkHandler: {
          activate: (_event, uri) => openExternalLink(uri),
          allowNonHttpProtocols: false,
        },
      });
      termRef.current = term;
      fit = new Fit();
      term.loadAddon(fit);
      term.loadAddon(new Unicode11Addon());
      term.unicode.activeVersion = '11';
      term.loadAddon(new WebLinksAddon((_event, uri) => openExternalLink(uri)));
      term.open(host);

      const fitAndResize = () => {
        if (!term || !fit || host.clientWidth === 0
          || host.clientHeight === 0) return;
        fit.fit();
        terminalSessions.resize(key, term.cols, term.rows);
      };
      // Size the PTY to the pane before the shell prints its first
      // prompt, when the pane is already laid out.
      if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit();
      const initial = terminalSessions.ensure(
        key, currentBridge, workspacePath, formatExit,
        term ? { cols: term.cols, rows: term.rows } : undefined);
      setState(initial);
      unsubscribe = terminalSessions.subscribe(key, (next, chunk) => {
        setState(next);
        if (ready && chunk && term) term.write(chunk);
      });
      // Replay scrollback (chunks that arrived during load are
      // already in the buffer), then go live. Same tick, so no
      // chunk can slip between replay and live writes.
      const buffer = terminalSessions.state(key)?.buffer ?? '';
      if (buffer) term.write(buffer);
      ready = true;
      fitAndResize();
      wasVisible = host.clientWidth > 0;
      if (wasVisible) term.focus();

      term.onData((data) => {
        const status = stateRef.current?.status
          ?? terminalSessions.state(key)?.status;
        if ((status === 'exited' || status === 'error')
          && data.includes('\r')) {
          terminalSessions.restart(key);
          return;
        }
        terminalSessions.write(key, data);
      });
      term.onResize(({ cols, rows }) =>
        terminalSessions.resize(key, cols, rows));
      term.attachCustomKeyEventHandler((event) => {
        if (event.type !== 'keydown' || !term) return true;
        const copy = (event.metaKey && event.key.toLowerCase() === 'c')
          || (event.ctrlKey && event.shiftKey
            && event.key.toLowerCase() === 'c');
        if (copy) {
          const selection = term.getSelection();
          if (selection) {
            void navigator.clipboard?.writeText(selection)
              .catch(() => undefined);
            return false;
          }
          return !event.metaKey;
        }
        const paste = (event.metaKey && event.key.toLowerCase() === 'v')
          || (event.ctrlKey && event.shiftKey
            && event.key.toLowerCase() === 'v');
        if (paste) {
          void navigator.clipboard?.readText()
            .then((text) => { if (text) term?.paste(text); })
            .catch(() => undefined);
          return false;
        }
        const clear = (event.metaKey && event.key.toLowerCase() === 'k')
          || (event.ctrlKey && event.shiftKey
            && event.key.toLowerCase() === 'k');
        if (clear) {
          term.clear();
          return false;
        }
        // Ctrl+C / Ctrl+D and everything else go to the PTY as-is:
        // interrupt and EOF are line-discipline semantics, not UI.
        return true;
      });

      observer = new ResizeObserver(() => {
        const visible = host.clientWidth > 0 && host.clientHeight > 0;
        if (visible) {
          fitAndResize();
          // Returning to a hidden tab refocuses only when nothing
          // else owns the keyboard, so expanding the sidebar while
          // typing in the composer never steals focus.
          if (!wasVisible && term
            && (document.activeElement === document.body
              || host.contains(document.activeElement))) {
            term.focus();
          }
        }
        wasVisible = visible;
      });
      observer.observe(host);
    };
    void attach().catch((err) => {
      if (!cancelled) {
        setState({
          status: 'error', buffer: '', exitCode: null, signal: null,
          error: normalizeTerminalError(err),
          shell: null, cwd: null,
        });
      }
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
      unsubscribe?.();
      term?.dispose();
      if (termRef.current === term) termRef.current = null;
      // The shell keeps running in the store; closing the tab is
      // what ends it (see WorkspaceTabs onCloseTabs wiring).
    };
  }, [available, key, workspacePath]);

  if (!available) {
    return (
      <div data-terminal-unavailable className="px-5 py-5 text-sm leading-relaxed text-muted-foreground">
        <p>{t('chat.local.panes.terminal_unavailable')}</p>
        <p className="mt-1">{t('chat.local.panes.terminal_cloud_alternative')}</p>
      </div>
    );
  }

  const menuItem = (
    action: string, label: string, run: () => void, disabled = false,
  ) => (
    <button key={action} type="button" role="menuitem"
      data-terminal-menu={action} disabled={disabled}
      onClick={() => { setMenu(null); run(); termRef.current?.focus(); }}
      className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[13px] text-foreground hover:bg-muted disabled:opacity-50">
      {label}
    </button>
  );

  return (
    <div data-terminal-pane
      className="group relative flex h-full min-h-0 flex-col bg-terminal-pane-surface text-terminal-pane-foreground"
      onClick={() => termRef.current?.focus()}
      onContextMenu={(event) => {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu({
          x: Math.min(event.clientX - rect.left, rect.width - 176),
          y: Math.min(event.clientY - rect.top, rect.height - 196),
        });
      }}>
      <div ref={hostRef} data-terminal-host
        role="application"
        aria-label={t('chat.local.panes.terminal_label')}
        aria-busy={state?.status === 'starting'}
        className="min-h-0 flex-1 px-3 py-2 [&_.xterm]:h-full" />
      {/* Ghost actions only: no header row, no permanent controls. */}
      <div className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <button type="button"
          aria-label={t('chat.local.panes.terminal_clear')}
          title={t('chat.local.panes.terminal_clear')}
          onClick={(event) => {
            event.stopPropagation();
            termRef.current?.clear();
            termRef.current?.focus();
          }}
          className="rounded-md bg-terminal-pane-surface/90 p-1.5 text-terminal-pane-control shadow-sm ring-1 ring-terminal-pane-foreground/5 hover:text-terminal-pane-control-hover">
          <Eraser className="size-3.5" />
        </button>
        <button type="button"
          aria-label={t('chat.local.panes.terminal_restart')}
          title={t('chat.local.panes.terminal_restart')}
          onClick={(event) => {
            event.stopPropagation();
            terminalSessions.restart(key);
            termRef.current?.focus();
          }}
          className="rounded-md bg-terminal-pane-surface/90 p-1.5 text-terminal-pane-control shadow-sm ring-1 ring-terminal-pane-foreground/5 hover:text-terminal-pane-control-hover">
          <RotateCcw className="size-3.5" />
        </button>
      </div>
      {state?.status === 'error' && (
        <div data-terminal-error role="alert"
          className="absolute inset-x-3 bottom-3 rounded-xl border border-border bg-card px-3.5 py-3 font-sans text-[13px] leading-relaxed text-foreground shadow-ocean-overlay">
          <p>{t('chat.local.panes.terminal_error', {
            message: localizedError(state.error ?? '', t),
          })}</p>
          <p className="mt-0.5 text-muted-foreground">
            {t('chat.local.panes.terminal_error_alternative')}
          </p>
          <button type="button"
            onClick={(event) => {
              event.stopPropagation();
              terminalSessions.restart(key);
              termRef.current?.focus();
            }}
            className="mt-2 rounded-full bg-muted px-3 py-1 text-xs font-medium hover:bg-muted/70">
            {t('chat.local.panes.terminal_retry')}
          </button>
        </div>
      )}
      {menu && (
        <>
          <div className="absolute inset-0 z-10" aria-hidden="true"
            onClick={(event) => { event.stopPropagation(); setMenu(null); }}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu(null);
            }} />
          <div role="menu" data-terminal-context-menu
            style={{ left: Math.max(4, menu.x), top: Math.max(4, menu.y) }}
            className="absolute z-20 w-44 rounded-2xl border border-border bg-card p-1.5 font-sans shadow-ocean-overlay"
            onClick={(event) => event.stopPropagation()}>
            {menuItem('copy', t('chat.local.panes.terminal_copy'), () => {
              const selection = termRef.current?.getSelection();
              if (selection) {
                void navigator.clipboard?.writeText(selection)
                  .catch(() => undefined);
              }
            }, !termRef.current?.getSelection())}
            {menuItem('paste', t('chat.local.panes.terminal_paste'), () => {
              void navigator.clipboard?.readText()
                .then((text) => { if (text) termRef.current?.paste(text); })
                .catch(() => undefined);
            })}
            {menuItem('select-all',
              t('chat.local.panes.terminal_select_all'),
              () => termRef.current?.selectAll())}
            {menuItem('clear', t('chat.local.panes.terminal_clear'),
              () => termRef.current?.clear())}
            {menuItem('restart', t('chat.local.panes.terminal_restart'),
              () => terminalSessions.restart(key))}
          </div>
        </>
      )}
    </div>
  );
}
