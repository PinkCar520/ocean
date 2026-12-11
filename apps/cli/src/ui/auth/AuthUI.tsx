import { cliHints, selectionMarker } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React, { useState, useRef, useEffect } from 'react';
import { Box, Text, useInput } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import { renderTerminal } from '../terminal/renderTerminal.js';
import { CursorText } from '../terminal/CursorText.js';
import { useExitOnCtrlCD } from '../../hooks/useExitOnCtrlCD.js';

export type AuthAction = 'browser' | 'headless' | 'apiKey' | 'exit' | 'cancel';
type LoginAction = Exclude<AuthAction, 'exit' | 'cancel'>;
export type AuthCredentials = { apiKey: string; userId?: string };
export type AuthOperations = {
  authorize(action: 'browser' | 'headless', signal: AbortSignal, status: (message: string, url?: string) => void): Promise<AuthCredentials>;
  save(credentials: AuthCredentials): Promise<void>;
};
interface AuthAppProps {
  onSelect: (action: AuthAction, userId?: string) => void;
  operations?: AuthOperations;
}
const options = [
  { label: '1. Sign in with Browser (Recommended)', value: 'browser' },
  { label: '2. Sign in with Device Code', value: 'headless' },
  { label: '3. Provide your own API Key', value: 'apiKey' },
  { label: '4. Cancel', value: 'cancel' },
] as const;
type Phase = 'menu' | 'key' | 'waiting' | 'error' | 'saving';

export function AuthUI({ onSelect, operations }: AuthAppProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>('menu');
  const phaseRef = useRef<Phase>('menu');
  const [status, setStatus] = useState('');
  const [keyValue, setKeyValue] = useState('');
  const active = useRef<AbortController | null>(null);
  const completed = useRef(false);
  const { write, stdout } = useStdout();
  const [terminalColumns, setTerminalColumns] = useState(() => stdout.columns || 80);
  useEffect(() => {
    const resize = () => setTerminalColumns(stdout.columns || 80);
    resize();
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);
  // Reserve the label and its separating space in addition to both frames.
  // Only stack on exceptionally narrow terminals that cannot fit a useful field.
  const inlineKey = terminalColumns >= 32;
  const keyColumns = Math.max(2, Math.min(60, terminalColumns - 8 - (inlineKey ? 'Enter API Key:'.length + 1 : 0)));
  const maskedKey = '*'.repeat(Math.min(keyValue.length, 32, keyColumns - 1));
  const transition = (next: Phase) => { phaseRef.current = next; setPhase(next); };
  const cancelAttempt = () => { const previous = active.current; active.current = null; previous?.abort(); };
  const finish = (action: AuthAction, userId?: string) => {
    if (completed.current) return;
    completed.current = true;
    cancelAttempt();
    if (userId !== undefined) onSelect(action, userId);
    else onSelect(action);
  };
  const exit = useExitOnCtrlCD(() => {
    // Credential installation is a short, non-interruptible commit boundary.
    // An accepted login must not report cancellation while writing credentials.
    if (phaseRef.current !== 'saving') finish('exit');
  });
  useEffect(() => () => {
    completed.current = true;
    active.current?.abort();
    active.current = null;
  }, []);
  const menu = () => {
    cancelAttempt(); exit.reset(); setKeyValue(''); setStatus(''); transition('menu');
  };
  const start = (action: LoginAction, key?: string) => {
    if (!operations || completed.current) return;
    cancelAttempt();
    exit.reset();
    const controller = new AbortController();
    active.current = controller;
    const current = () => !completed.current && active.current === controller && !controller.signal.aborted;
    transition('waiting'); setStatus('Starting browser login...');
    setKeyValue('');
    void (async () => {
      try {
        const creds: AuthCredentials = action === 'apiKey' ? { apiKey: key! } : await operations.authorize(action, controller.signal, (message, url) => {
          if (!current()) return;
          // Keep the complete authorization URL on one logical line for
          // device-code workflows and native terminal consumers.
          if (url) write('\nOpen this URL in a browser on this machine to authorize:\n  ' + url + '\n');
          setStatus(message);
        });
        if (!current()) return;
        transition('saving'); setStatus('Saving credentials...');
        exit.reset();
        await operations.save(creds);
        if (current()) finish(action, creds.userId);
      } catch {
        if (!current()) return;
        active.current = null;
        setStatus('Login failed. Please try again.');
        transition('error');
      }
    })();
  };
  const choose = (action: AuthAction) => {
    if (action === 'exit' || action === 'cancel' || !operations) { finish(action); return; }
    exit.reset();
    if (action === 'apiKey') { setKeyValue(''); transition('key'); return; }
    start(action);
  };

  useInput((input, key) => {
    if (completed.current || phaseRef.current === 'saving') return;
    if (key.ctrl && (input === 'c' || input === 'd')) {
      exit.press(input === 'c' ? 'Ctrl-C' : 'Ctrl-D'); return;
    }
    if (key.escape) {
      if (phaseRef.current === 'menu') finish('cancel');
      else menu();
      return;
    }
    if (phaseRef.current === 'waiting') return;
    if (phaseRef.current === 'error') { if (key.return) menu(); return; }
    if (phaseRef.current === 'key') {
      if (key.return) { if (keyValue.trim()) start('apiKey', keyValue.trim()); else menu(); }
      else if (key.backspace || key.delete) setKeyValue(prev => prev.slice(0, -1));
      else if (!key.ctrl && !key.meta && !key.upArrow && !key.downArrow && !key.leftArrow && !key.rightArrow && !key.tab && !/[\x00-\x1f\x7f]/.test(input)) setKeyValue(prev => (prev + input).slice(0, 16384));
      return;
    }
    if (key.upArrow) setSelectedIndex(prev => (prev > 0 ? prev - 1 : options.length - 1));
    else if (key.downArrow) setSelectedIndex(prev => (prev < options.length - 1 ? prev + 1 : 0));
    else if (key.return) choose(options[selectedIndex].value);
    else if (/^[1-4]$/.test(input)) choose(options[Number(input) - 1].value);
  });

  const hint = exit.pending ? 'Press ' + exit.pending + ' again to exit'
    : phase === 'menu' ? cliHints.auth
    : phase === 'error' ? 'Enter to retry · Esc to cancel'
    : phase === 'key' ? 'Enter to confirm · Esc to cancel'
    : phase === 'saving' ? 'Completing login...'
    : 'Esc to cancel';
  return (
    <Box flexDirection="column" padding={1} borderStyle="round" borderColor={cliColors.accent}>
      <Box marginBottom={1}>
        <Text bold>Welcome to </Text>
        <Text bold color={cliColors.accent}>Ocean Code</Text>
        <Text dimColor>, Ocean Code's command-line AI assistant</Text>
      </Box>
      {phase === 'menu' ? <>
        <Box marginBottom={1}><Text dimColor>Sign in to get started with your AI workspace.</Text></Box>
        {options.map((opt, i) => (
          <Box key={opt.value} marginLeft={2}>
            <Text color={i === selectedIndex ? cliColors.accent : undefined}>
              {selectionMarker(i === selectedIndex)}{opt.label}
            </Text>
          </Box>
        ))}
      </> : phase === 'key' ? <Box flexDirection={inlineKey ? 'row' : 'column'} alignItems={inlineKey ? 'center' : 'flex-start'}>
        <Box marginRight={inlineKey ? 1 : 0} flexShrink={0}><Text>Enter API Key:</Text></Box>
        <Box borderStyle="round" borderColor={cliColors.muted} paddingX={1} flexShrink={0} width={keyColumns + 4}>
          <CursorText value={maskedKey} offset={maskedKey.length} columns={keyColumns}
            active maxLines={1} placeholder={'Paste your API key'.slice(0, Math.max(0, keyColumns - 2))} />
        </Box>
      </Box>
        : <Text color={phase === 'error' ? 'red' : undefined}>{status}</Text>}
      <Box marginTop={1}><Text dimColor italic>{hint}</Text></Box>
    </Box>
  );
}

/** One Ink host owns every login phase and releases the terminal on exit. */
export async function runAuthMenu(operations?: AuthOperations): Promise<{ action: AuthAction; userId?: string }> {
  let result: { action: AuthAction; userId?: string } = { action: 'exit' };
  const app = await renderTerminal(<AuthUI operations={operations} onSelect={(action, userId) => {
    result = { action, userId };
    app.unmount();
  }} />, { exitOnCtrlC: false });
  try { await app.waitUntilExit(); return result; }
  finally { app.unmount(); }
}
