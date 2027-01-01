import { SidebarToggle } from './chat/SidebarToggle';
import { Skeleton } from './ui/skeleton';

export type WorkspaceSkeletonPage =
  | 'app'
  | 'chat'
  | 'all_chats'
  | 'workflows'
  | 'code'
  | 'library'
  | 'skill_studio'
  | 'projects'
  | 'project_detail';

function SkeletonLines({ count = 3 }: { count?: number }) {
  const widths = ['w-full', 'w-11/12', 'w-4/5', 'w-2/3'];
  return (
    <div className="grid gap-2">
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} className={`h-3 ${widths[index % widths.length]}`} />
      ))}
    </div>
  );
}

function CardGridSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="grid gap-4 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-3">
            <Skeleton className="size-9 shrink-0 rounded-lg" />
            <Skeleton className="h-4 w-2/5" />
          </div>
          <SkeletonLines count={2} />
          <div className="flex justify-between">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-3 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}

function RowListSkeleton({ count = 5 }: { count?: number }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex items-center gap-3 border-b border-border/60 px-4 py-4 last:border-b-0">
          <Skeleton className="size-4 shrink-0 rounded" />
          <div className="grid min-w-0 flex-1 gap-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-3 w-12 shrink-0" />
        </div>
      ))}
    </div>
  );
}

function PageSkeletonContents({ page }: { page: WorkspaceSkeletonPage }) {
  // 'app' is the pre-hydration fallback: the server cannot know which tab the
  // URL resolves to, so it draws the shell without claiming a page shape.
  if (page === 'app') {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-6 md:p-10">
        <div className="grid gap-2">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-64 max-w-full" />
        </div>
        <SkeletonLines count={3} />
        <Skeleton className="h-32 w-full rounded-xl" />
        <SkeletonLines count={2} />
      </div>
    );
  }

  if (page === 'chat') {
    return (
      <div className="flex h-full min-h-0 flex-col px-4 py-5 md:px-8">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="size-8 rounded-full" />
        </div>
        <div className="mx-auto grid w-full max-w-3xl flex-1 content-center gap-8 py-8">
          <Skeleton className="ml-auto h-14 w-2/3 rounded-2xl" />
          <div className="flex gap-3">
            <Skeleton className="size-8 shrink-0 rounded-xl" />
            <div className="grid flex-1 gap-3 pt-1">
              <SkeletonLines count={4} />
              <Skeleton className="h-24 w-full rounded-xl" />
            </div>
          </div>
        </div>
        <div className="mx-auto grid w-full max-w-3xl gap-2">
          <Skeleton className="h-14 w-full rounded-3xl" />
          <div className="flex justify-end gap-3 px-2">
            <Skeleton className="h-5 w-20" />
            <Skeleton className="h-5 w-16" />
          </div>
        </div>
      </div>
    );
  }

  if (page === 'all_chats') {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-6 p-6 md:p-10">
        <div className="grid gap-2">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
        <div className="flex flex-wrap justify-between gap-3">
          <Skeleton className="size-9 rounded-lg" />
          <Skeleton className="h-10 w-full max-w-sm rounded-xl" />
        </div>
        <RowListSkeleton />
      </div>
    );
  }

  if (page === 'projects') {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-6 p-6 md:p-10">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="grid gap-2">
            <Skeleton className="h-7 w-40" />
            <Skeleton className="h-4 w-64 max-w-full" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-9 w-28 rounded-lg" />
            <Skeleton className="h-9 w-32 rounded-lg" />
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <Skeleton className="h-9 w-56 rounded-xl" />
          <Skeleton className="h-9 w-32 rounded-lg" />
        </div>
        <CardGridSkeleton count={6} />
      </div>
    );
  }

  if (page === 'project_detail') {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-7 p-6 md:p-10">
        <div className="grid gap-4">
          <Skeleton className="h-4 w-32" />
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="grid gap-2">
              <Skeleton className="h-7 w-56" />
              <Skeleton className="h-4 w-80 max-w-full" />
            </div>
            <Skeleton className="h-9 w-28 rounded-lg" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="grid gap-3 rounded-xl border border-border bg-card p-4">
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-6 w-1/2" />
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-9 w-28 rounded-lg" />
        </div>
        <RowListSkeleton count={4} />
      </div>
    );
  }

  if (page === 'workflows') {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-6 p-6">
        <div className="flex gap-3 border-b border-border pb-2">
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-28" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="grid gap-2">
            <Skeleton className="h-6 w-44" />
            <Skeleton className="h-4 w-64 max-w-full" />
          </div>
          <Skeleton className="h-9 w-48 rounded-lg" />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="grid gap-3 rounded-xl border border-border bg-card p-4">
              <Skeleton className="h-6 w-12" />
              <Skeleton className="h-3 w-28" />
            </div>
          ))}
        </div>
        <CardGridSkeleton count={2} />
      </div>
    );
  }

  if (page === 'code') {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-6 p-6">
        <div className="grid gap-2">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-64 max-w-full" />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="grid gap-3 rounded-xl border border-border bg-card p-4">
              <Skeleton className="h-6 w-12" />
              <Skeleton className="h-3 w-28" />
            </div>
          ))}
        </div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(240px,1fr)]">
          <RowListSkeleton count={4} />
          <CardGridSkeleton count={2} />
        </div>
      </div>
    );
  }

  if (page === 'library') {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-6 p-6 md:p-10">
        <div className="grid gap-2">
          <Skeleton className="h-7 w-44" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-8 w-20 rounded-lg" />
          ))}
        </div>
        <CardGridSkeleton count={6} />
      </div>
    );
  }

  if (page === 'skill_studio') {
    return (
      <div className="grid h-full min-h-0 grid-cols-1 md:grid-cols-[280px_minmax(0,1fr)]">
        <div className="space-y-4 border-b border-border p-5 md:border-b-0 md:border-r">
          <Skeleton className="h-7 w-36" />
          <Skeleton className="h-9 w-full rounded-lg" />
          <RowListSkeleton count={6} />
        </div>
        <div className="space-y-6 overflow-hidden p-6 md:p-8">
          <div className="flex items-center justify-between gap-4">
            <Skeleton className="h-7 w-44" />
            <Skeleton className="h-9 w-24 rounded-lg" />
          </div>
          <Skeleton className="h-24 w-full rounded-xl" />
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="grid gap-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-10 w-full rounded-lg" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-6 md:p-10">
      <Skeleton className="h-7 w-48" />
      <CardGridSkeleton />
    </div>
  );
}

function normalizePage(page: string): WorkspaceSkeletonPage {
  switch (page) {
    case 'app':
    case 'chat':
    case 'all_chats':
    case 'workflows':
    case 'code':
    case 'library':
    case 'skill_studio':
    case 'projects':
    case 'project_detail':
      return page;
    default:
      return 'projects';
  }
}

export function WorkspacePageSkeleton({ page, label = 'Loading…' }: {
  page: string;
  label?: string;
}) {
  return (
    <div aria-busy="true" className="h-full min-h-0">
      <p className="sr-only" role="status">{label}</p>
      <PageSkeletonContents page={normalizePage(page)} />
    </div>
  );
}

export function WorkspaceShellSkeleton({
  page = 'chat',
  label = 'Loading…',
  isElectron = false,
  isFullscreen = false,
  sidebarCollapsed = false,
}: {
  page?: string;
  label?: string;
  isElectron?: boolean;
  isFullscreen?: boolean;
  sidebarCollapsed?: boolean;
}) {
  return (
    <main aria-busy="true" aria-label={label}
      className="flex h-screen w-full overflow-hidden bg-background font-sans text-foreground">
      {/* Same geometry as the mounted control, drawn as an inert block. */}
      <SidebarToggle
        isElectron={isElectron}
        isFullscreen={isFullscreen}
        collapsed={sidebarCollapsed}
        placeholder
      />
      <aside aria-hidden="true"
        className="hidden w-64 shrink-0 flex-col border-r border-border bg-muted md:flex">
        <div className="h-14 shrink-0 border-b border-border/60" />
        <div className="flex min-h-0 flex-1 flex-col gap-6 p-4">
          <div className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-lg" />
            <Skeleton className="h-4 w-24" />
          </div>
          <div className="grid gap-3">
            {Array.from({ length: 5 }, (_, index) => (
              <div key={index} className="flex items-center gap-3 px-2 py-1">
                <Skeleton className="size-4 rounded" />
                <Skeleton className="h-3.5 w-28" />
              </div>
            ))}
          </div>
          <Skeleton className="h-px w-full" />
          <div className="grid gap-3">
            <Skeleton className="h-3 w-20" />
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-8 w-full rounded-lg" />
            ))}
          </div>
          <div className="mt-auto flex items-center gap-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="grid gap-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-14" />
            </div>
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4 md:hidden">
          <Skeleton className="size-8 rounded-lg" />
          <span className="font-semibold">Ocean</span>
          <Skeleton className="size-8 rounded-lg" />
        </header>
        <div className="min-h-0 flex-1 overflow-hidden">
          <WorkspacePageSkeleton page={page} label={label} />
        </div>
      </div>
    </main>
  );
}
