import { Suspense } from 'react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { WorkspaceShellSkeleton } from '@ocean/ui/components/WorkspaceShellSkeleton';
import ServerOceanShell from '../../../components/ServerOceanShell';
import { hasOceanSession } from '../../../lib/server-session';

export const metadata: Metadata = {
  title: {
    default: 'Ocean',
    template: '%s · Ocean',
  },
};

export default async function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Gate on cookie presence only so an unauthenticated visit redirects instead
  // of streaming a skeleton that would be discarded. Everything network-bound
  // stays inside the Suspense boundary, which keeps the first byte free of the
  // gateway bootstrap (see getOceanServerBootstrap).
  if (!(await hasOceanSession())) redirect('/auth');

  return (
    <Suspense fallback={<WorkspaceShellSkeleton page="app" />}>
      <ServerOceanShell preloadAll />
      {children}
    </Suspense>
  );
}
