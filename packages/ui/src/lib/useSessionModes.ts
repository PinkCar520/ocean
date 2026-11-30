'use client';

import { useEffect, useState } from 'react';
import type { ChatHost } from './chat-host';
export function useSessionModes(host: ChatHost) {
  const [isSearchMode, setIsSearchMode] = useState(false);
  const [isKnowledgeMode, setIsKnowledgeMode] = useState(false);
  const [hydratedHost, setHydratedHost] = useState<ChatHost>();
  useEffect(() => {
    setIsSearchMode(host.readMode('search'));
    setIsKnowledgeMode(host.readMode('knowledge'));
    setHydratedHost(host);
  }, [host]);
  useEffect(() => {
    if (hydratedHost === host) host.writeMode('search', isSearchMode);
  }, [host, hydratedHost, isSearchMode]);
  useEffect(() => {
    if (hydratedHost === host) host.writeMode('knowledge', isKnowledgeMode);
  }, [host, hydratedHost, isKnowledgeMode]);
  return { isSearchMode, setIsSearchMode, isKnowledgeMode, setIsKnowledgeMode };
}
