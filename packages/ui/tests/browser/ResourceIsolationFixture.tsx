'use client';
import React, { useCallback, useState } from 'react';
import { useIdentityChatHost, selectIdentityBootstrap } from '../../src/lib/useIdentityChatHost';
import { useProjects } from '../../src/lib/useProjects';
import { useInstalledSkills } from '../../src/lib/useInstalledSkills';
import { useSkillCatalog } from '../../src/lib/useSkillCatalog';

type Reply = () => void;
const resolveInput = (input: RequestInfo | URL) => input;
const alphaSeed = [{ id: 'alpha-seed', name: 'alpha-seed', description: '', category: 'Default', createdAt: '' }];
export function ResourceIsolationFixture() {
  const [identity, setIdentity] = useState('alpha');
  const [pending, setPending] = useState<Reply[]>([]);
  const [unauthorized, setUnauthorized] = useState(0);
  const [expiryResult, setExpiryResult] = useState('none');
  const onUnauthorized = useCallback(() => setUnauthorized(n => n + 1), []);
  const fetcher = useCallback<typeof fetch>(async input => {
      const path = String(input);
      if (path === '/api/identity-expiry') {
        const expired = () => Response.json({ message: 'expired' }, { status: 401 });
        if (identity === 'alpha') return new Promise<Response>(resolve => setPending(previous => [...previous, () => resolve(expired())]));
        return expired();
      }
      const data = [{ id: identity, name: identity + ':' + path, description: '', category: 'Default', createdAt: '', locales: null }];
      const reply = () => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
      if (identity === 'alpha') return new Promise<Response>(resolve => setPending(previous => [...previous, () => resolve(reply())]));
      return reply();
  }, [identity]);
  const client = useIdentityChatHost(identity, null, resolveInput, onUnauthorized, undefined, fetcher).transport.api;
  const seeded = useProjects(selectIdentityBootstrap(identity, 'alpha', alphaSeed), client, 'bootstrap');
  const expire = () => {
    setExpiryResult('pending');
    void client.get('/api/identity-expiry').catch(error => setExpiryResult(String(error.status)));
  };
  const { projects, isLoading, fetchProjects } = useProjects(undefined, client);
  const { installedSkills } = useInstalledSkills(client);
  const { catalog } = useSkillCatalog(client);
  // A second consumer must observe the same snapshot and must not issue a duplicate request.
  const second = useProjects(undefined, client);
  return <section aria-label="Resource identity isolation">
    <output aria-label="Resource identity">{identity}</output>
    <output aria-label="Project snapshot">{projects.map(x => x.name).join(',')}</output>
    <output aria-label="Second project snapshot">{second.projects.map(x => x.name).join(',')}</output>
    <output aria-label="Skill snapshot">{installedSkills.map(x => x.name).join(',')}</output>
    <output aria-label="Catalog snapshot">{catalog.map(x => x.name).join(',')}</output>
    <output aria-label="Pending old responses">{pending.length}</output>
    <output aria-label="Bootstrap snapshot">{seeded.projects.map(x => x.name).join(',')}</output>
    <output aria-label="Unauthorized count">{unauthorized}</output>
    <output aria-label="Expiry result">{expiryResult}</output>
    <button onClick={expire}>Request expiry</button>
    <output aria-label="Project loading">{String(isLoading)}</output>
    <button onClick={() => setIdentity('beta')}>Switch resource identity</button>
    <button onClick={() => { pending.forEach(resolve => resolve()); setPending([]); }}>Release old responses</button>
    <button onClick={() => void fetchProjects()}>Refresh projects</button>
  </section>;
}
