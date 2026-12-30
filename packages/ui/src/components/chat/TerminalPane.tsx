import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalSessionBridge } from '../../lib/local-session';

type Translate = (key: string, options?: any) => string;

const MAX_OUTPUT_CHARS = 200_000;
// No xterm/PTY in the repo: output is plain text, ANSI escapes stripped.
const ANSI_PATTERN = /[\u001b\u009b][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export interface TerminalPaneProps {
  bridge?: LocalSessionBridge;
  workspacePath?: string;
  permissionMode: 'manual' | 'auto' | 'bypass';
  t: Translate;
}

/**
 * Real user shell for a local session (A7): a persistent shell process
 * in the bound workspace over pipes. Manual tier asks for an explicit
 * confirmation before starting (main process enforces it too).
 */
export function TerminalPane({ bridge, workspacePath, permissionMode, t }: TerminalPaneProps) {
  const [output, setOutput] = useState('');
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const idRef = useRef<string | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const available = Boolean(bridge?.startLocalTerminal && bridge?.onLocalTerminalEvent
    && workspacePath);

  useEffect(() => {
    if (!bridge?.onLocalTerminalEvent) return;
    return bridge.onLocalTerminalEvent(({ id, event }) => {
      if (id !== idRef.current) return;
      if (event.type === 'data') {
        setOutput((prev) => (prev + stripAnsi(event.data)).slice(-MAX_OUTPUT_CHARS));
      } else if (event.type === 'exit') {
        setRunning(false);
        setOutput((prev) => `${prev}\n[${t('chat.local.panes.terminal_exited', {
          code: event.exitCode ?? event.signal ?? '?',
        })}]\n`);
      } else {
        setRunning(false);
        setError(event.message);
      }
    });
  }, [bridge, t]);

  useEffect(() => {
    const pre = preRef.current;
    if (pre) pre.scrollTop = pre.scrollHeight;
  }, [output]);

  // Kill the shell when the pane unmounts (session switch / close).
  // Bridge object identity is unstable across renders; go through a ref
  // so a re-render never kills a live shell.
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;
  useEffect(() => () => {
    if (idRef.current) void bridgeRef.current?.killLocalTerminal?.(idRef.current);
  }, []);

  const startedRef = useRef(false);
  const start = useCallback(async (confirmed: boolean) => {
    if (!bridge?.startLocalTerminal || !workspacePath) return;
    setConfirming(false);
    setError(null);
    const id = `term-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    idRef.current = id;
    try {
      const started = await bridge.startLocalTerminal({
        id, workspace: workspacePath, permissionMode, confirmed,
      });
      setRunning(true);
      setOutput((prev) => `${prev}${started.shell} · ${started.cwd}\n`);
    } catch (err) {
      idRef.current = null;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [bridge, workspacePath, permissionMode]);

  const sendLine = useCallback(async () => {
    if (!idRef.current || !bridge?.writeLocalTerminal) return;
    const line = input;
    setInput('');
    setOutput((prev) => `${prev}${line}\n`);
    try {
      await bridge.writeLocalTerminal(idRef.current, `${line}\n`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [bridge, input]);

  // Preview form: the terminal is already running when the tab
  // opens. Manual tier still asks first; auto/bypass start at once.
  useEffect(() => {
    if (!available || startedRef.current || permissionMode === 'manual') {
      return;
    }
    startedRef.current = true;
    void start(false);
  }, [available, permissionMode, start]);

  if (!available) {
    return (
      <div data-terminal-unavailable className="px-5 py-5 text-sm leading-relaxed text-muted-foreground">
        <p>{t('chat.local.panes.terminal_unavailable')}</p>
        <p className="mt-1">{t('chat.local.panes.terminal_cloud_alternative')}</p>
      </div>
    );
  }

  return (
    <div data-terminal-pane
      className="flex h-full min-h-0 flex-col bg-card px-4 py-3.5 font-mono text-[13px] leading-[1.75] text-foreground">
      {!running && !confirming && (
        <div>
          <button type="button"
            onClick={() => (permissionMode === 'manual' ? setConfirming(true) : void start(false))}
            className="rounded-full bg-muted px-3 py-1 text-xs hover:bg-muted/70">
            {t('chat.local.panes.terminal_start')}
          </button>
          <p className="mt-2 font-sans text-[11px] text-muted-foreground">
            {t('chat.local.panes.terminal_no_pty')}
          </p>
        </div>
      )}
      {confirming && (
        <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
          <span>{t('chat.local.panes.terminal_confirm')}</span>
          <button type="button" onClick={() => void start(true)}
            className="rounded-full bg-muted px-2.5 py-0.5 hover:bg-muted/70">
            {t('chat.local.panes.confirm')}
          </button>
          <button type="button" onClick={() => setConfirming(false)}
            className="rounded-full px-2.5 py-0.5 text-muted-foreground hover:bg-muted">
            {t('chat.local.panes.cancel')}
          </button>
        </div>
      )}
      {(output || running) && (
        <pre ref={preRef} data-terminal-output
          className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all leading-5">
          {output}
        </pre>
      )}
      {running && (
        <div className="group mt-1 flex items-center gap-1 pt-1">
          <span aria-hidden="true" data-terminal-prompt
            className="shrink-0 select-none">
            {workspacePath?.split('/').filter(Boolean).pop() ?? ''} %
          </span>
          <input value={input} onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void sendLine(); }}
            placeholder={t('chat.local.panes.terminal_input')}
            aria-label={t('chat.local.panes.terminal_input')}
            className="min-w-0 flex-1 bg-transparent px-1 py-0.5 font-mono text-xs outline-none" />
          <button type="button"
            onClick={() => idRef.current && void bridge?.interruptLocalTerminal?.(idRef.current)}
            className="shrink-0 rounded-md px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus:opacity-100 group-hover:opacity-100">
            {t('chat.local.panes.terminal_interrupt')}
          </button>
          <button type="button"
            onClick={() => idRef.current && void bridge?.killLocalTerminal?.(idRef.current)}
            className="shrink-0 rounded-md px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus:opacity-100 group-hover:opacity-100">
            {t('chat.local.panes.terminal_stop')}
          </button>
        </div>
      )}
      {error && <div className="mt-1 text-xs text-status-warning">{error}</div>}
    </div>
  );
}
