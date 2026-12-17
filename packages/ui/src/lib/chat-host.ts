// Host capabilities used by shared chat. No browser globals at import time.
import { api, authFetch } from './api-client';
export interface ChatTransport {
  api: typeof api;
  fetch: typeof authFetch;
}
export const browserChatTransport: ChatTransport = { api, fetch: authFetch };
export type ChatMode = 'search' | 'knowledge' | 'auto-escalation';
export interface ChatHost {
  transport: ChatTransport;
  readMode(mode: ChatMode): boolean;
  writeMode(mode: ChatMode, enabled: boolean): void;
  consumeHomepagePrompt(): string | null;
  copyText(text: string): Promise<void>;
}
export function createBrowserChatHost(getWindow: () => Window | undefined = () => typeof window === 'undefined' ? undefined : window, transport: ChatTransport = browserChatTransport): ChatHost {
  return {
    transport,
    readMode(mode) {
      try {
        const value = getWindow()?.sessionStorage.getItem('ocean_' + mode + '_mode');
        // Auto-escalation defaults on; only an explicit off disables it.
        return mode === 'auto-escalation' ? value !== '0' : value === '1';
      } catch { return mode === 'auto-escalation'; }
    },
    writeMode(mode, enabled) {
      try { getWindow()?.sessionStorage.setItem('ocean_' + mode + '_mode', enabled ? '1' : '0'); }
      catch { /* Storage may be unavailable in a restricted host. */ }
    },
    consumeHomepagePrompt() {
      const host = getWindow();
      if (!host) return null;
      const params = new URLSearchParams(host.location.search);
      const prompt = params.get('prompt');
      if (!prompt) return null;
      params.delete('prompt');
      const remaining = params.toString();
      host.history.replaceState(host.history.state, '', host.location.pathname + (remaining ? '?' + remaining : '') + host.location.hash);
      return prompt.slice(0, 8000);
    },
    async copyText(text) {
      const clipboard = getWindow()?.navigator.clipboard;
      if (!clipboard) throw new Error('Clipboard unavailable');
      await clipboard.writeText(text);
    },
  };
}
export const browserChatHost = createBrowserChatHost();
