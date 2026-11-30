'use client';

// Stable chat feature entry point; retain legacy subpaths for compatibility.
export { ChatSession } from './components/ChatSession';
export type { ChatSessionProps } from './components/ChatSession';
export { createBrowserChatHost } from './lib/chat-host';
export type { ChatHost, ChatMode, ChatTransport } from './lib/chat-host';
export { createApiTransport, resolveDesktopApiInput, redirectUnauthorized } from './lib/api-client';
export type { ApiTransportPolicy } from './lib/api-client';

export { useIdentityChatHost, selectIdentityBootstrap } from './lib/useIdentityChatHost';
