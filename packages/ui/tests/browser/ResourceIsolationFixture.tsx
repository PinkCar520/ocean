'use client';
import React, { useMemo, useState } from 'react';
import { createApiTransport } from '../../src/lib/api-client';
import { useProjects } from '../../src/lib/useProjects';
import { useInstalledSkills } from '../../src/lib/useInstalledSkills';
import { useSkillCatalog } from '../../src/lib/useSkillCatalog';

type Reply = () => void;
export function ResourceIsolationFixture() {
  const [identity, setIdentity] = useState('alpha');
  const [pending, setPending] = useState<Reply[]>([]);
  const client = useMemo(() => createApiTransport({
    getToken: () => null,
    resolveInput: input => input,
    onUnauthorized: () => { throw new Error('Unexpected unauthorized fixture request'); },
    fetch: async input => {
      const path = String(input);
      const data = [{ id: identity, name: identity + ':' + path, description: '', category: 'Default', createdAt: '', locales: null }];
      const reply = () => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
      if (identity === 'alpha') return new Promise<Response>(resolve => setPending(previous => [...previous, () => resolve(reply())]));
      return reply();
    },
  }).api, [identity]);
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
    <output aria-label="Project loading">{String(isLoading)}</output>
    <button onClick={() => setIdentity('beta')}>Switch resource identity</button>
    <button onClick={() => { pending.forEach(resolve => resolve()); setPending([]); }}>Release old responses</button>
    <button onClick={() => void fetchProjects()}>Refresh projects</button>
  </section>;
}
