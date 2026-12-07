import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatTransport } from './chat-host';
import { messageSpeechText, readMessageAloud } from './messageSpeech';

export function useMessageSpeech(fetcher: ChatTransport['fetch'], scope: string, onError: () => void) {
  const active = useRef<{ id: string; controller: AbortController } | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const discard = useCallback(() => {
    const previous = active.current;
    active.current = null;
    previous?.controller.abort();
  }, []);
  const stop = useCallback(() => {
    discard();
    setSpeakingId(null);
  }, [discard]);
  useEffect(() => {
    setSpeakingId(null);
    return discard;
  }, [scope, fetcher, discard]);
  const toggle = useCallback(async (message: { id?: string; role?: string; content?: unknown; parts?: unknown }) => {
    if (!message.id) return;
    if (active.current?.id === message.id) { stop(); return; }
    const text = messageSpeechText(message);
    if (!text) return;
    discard();
    const owner = { id: message.id, controller: new AbortController() };
    active.current = owner;
    setSpeakingId(owner.id);
    try {
      await readMessageAloud(text, fetcher, owner.controller.signal);
    } catch {
      if (active.current === owner && !owner.controller.signal.aborted) errorRef.current();
    } finally {
      if (active.current === owner) {
        active.current = null;
        setSpeakingId(null);
      }
    }
  }, [fetcher, stop, discard]);
  return { speakingId, toggle };
}
