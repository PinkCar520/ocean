'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChatSession, createApiTransport, createBrowserChatHost } from '../../src/chat';
import { WorkspaceProvider } from '../../src/contexts/WorkspaceContext';
import { TooltipProvider } from '../../src/components/ui/tooltip';

const t = (key: string) => key;
const navigation = { navigate: () => {}, pathname: '/engineering-ui-fixture' };
const models = [{ id: 'ocean-provider-contract', name: 'Provider contract', provider: 'local' }];

export default function GatewayChatFixture() {
  const [identity, setIdentity] = useState<{ sessionId: string; token: string; spaceId: string }>();
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get('session');
    const spaceId = params.get('space');
    const token = params.get('host') === 'desktop' ? sessionStorage.getItem('engineering-token') : 'cookie';
    if (sessionId && spaceId && token) setIdentity({ sessionId, spaceId, token });
  }, []);
  return identity ? <BoundSession {...identity} /> : <p>Waiting for gateway fixture identity</p>;
}

function BoundSession({ sessionId, token, spaceId }: { sessionId: string; token: string; spaceId: string }) {
  const host = useMemo(() => createBrowserChatHost(undefined, createApiTransport({
    getToken: () => token === 'cookie' ? null : token,
    resolveInput: input => input,
    onUnauthorized: () => { throw new Error('Unexpected fixture authentication failure'); },
  })), [token]);
  const [messages, setMessages] = useState<any[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [recovered, setRecovered] = useState('');
  const refresh = useCallback(async (id: string) => {
    const result = await host.transport.api.get<{ data: any[] }>('/api/sessions/' + encodeURIComponent(id) + '/messages');
    setMessages(result.data);
  }, [host]);
  useEffect(() => { void refresh(sessionId).then(() => setLoaded(true)); }, [refresh, sessionId]);
  const onStreamFinished = useCallback(async (id: string) => {
    await refresh(id);
    setRecovered(id);
  }, [refresh]);
  const [model, setModel] = useState(models[0].id);
  const [selectedTab, setSelectedTab] = useState('');
  if (!loaded) return <p>Loading persisted history</p>;
  return <TooltipProvider><WorkspaceProvider token={token} client={host.transport.api}>
    <main className="flex h-screen flex-col">
      <output aria-label="Recovered gateway session">{recovered}</output>
      <output aria-label="Selected host tab">{selectedTab}</output>
      <ChatSession host={host} navigation={navigation} sessionId={sessionId}
        initialMessages={messages} models={models} selectedModelId={model}
        setSelectedModelId={setModel} token={token} user={null}
        createSession={async () => null} onStreamFinished={onStreamFinished}
        onMainTabChange={setSelectedTab} spaceId={spaceId} t={t} />
    </main>
  </WorkspaceProvider></TooltipProvider>;
}
