'use client';
import React, { useMemo, useState } from 'react';
import { WorkspaceProvider, useWorkspace } from '../../src/contexts/WorkspaceContext';
import { Sidebar } from '../../src/components/Sidebar';
import { createApiTransport } from '../../src/lib/api-client';
import { TooltipProvider } from '../../src/components/ui/tooltip';

const projects = [
  { id: 'fixture-first', name: 'First project', category: 'Engineering' as const, description: '', createdAt: '' },
  { id: 'fixture-slow', name: 'Slow project', category: 'Engineering' as const, description: '', createdAt: '' },
  { id: 'fixture-fast', name: 'Fast project', category: 'Engineering' as const, description: '', createdAt: '' },
];

function Navigation({ client, pending, release }: { client: ReturnType<typeof createApiTransport>['api']; pending: boolean; release: () => void }) {
  const { activeProject } = useWorkspace();
  const [destination, setDestination] = useState('');
  const [tab, setTab] = useState('chat');
  return <TooltipProvider>
    <section aria-label="Project navigation fixture">
      <Sidebar resourceClient={client} initialProjects={projects} isOpen isCollapsed={false}
        onClose={() => {}} onToggle={() => {}} onOpenSettings={() => {}} onNewChat={() => {}}
        conversations={[]} token={null} activeMainTab={tab} onMainTabChange={setTab}
        onOpenProject={(id: string) => { setDestination(id); setTab('projects'); }}
        user={{ name: 'Navigation fixture', avatar: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }} />
      <output aria-label="Project destination">{destination}</output>
      <output aria-label="Active project ID">{activeProject?.id ?? 'none'}</output>
      <output aria-label="Pending project request">{String(pending)}</output>
      <button onClick={release}>Release slow project</button>
    </section>
  </TooltipProvider>;
}

export function ProjectNavigationFixture() {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const client = useMemo(() => createApiTransport({
    getToken: () => null,
    resolveInput: input => input,
    onUnauthorized: () => {},
    fetch: async input => {
      const path = String(input);
      if (path === '/api/knowledge-projects') return Response.json({ success: true, data: projects });
      const project = projects.find(p => path === '/api/knowledge-projects/' + p.id);
      if (!project) return Response.json({ success: false }, { status: 404 });
      if (project.id === 'fixture-slow') return new Promise<Response>(resolve => {
        setPending(() => () => resolve(Response.json({ success: true, data: project })));
      });
      return Response.json({ success: true, data: project });
    },
  }).api, []);
  return <WorkspaceProvider token={null} client={client} initialActiveProject={projects[0]}>
    <Navigation client={client} pending={Boolean(pending)} release={() => { pending?.(); setPending(null); }} />
  </WorkspaceProvider>;
}
