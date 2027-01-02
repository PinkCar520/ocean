/** Canonical Web workspace URL contract. Keep route pages and navigation in sync. */
const TAB_PATHS = {
  chat: '/app',
  all_chats: '/app/chats',
  library: '/app/library',
  explore: '/app/skills',
  skill_studio: '/app/skills/studio',
  projects: '/app/projects',
  workflows: '/app/workflows',
} as const;

export function workspaceTabPath(tab: string): string {
  return Object.hasOwn(TAB_PATHS, tab) ? TAB_PATHS[tab as keyof typeof TAB_PATHS] : TAB_PATHS.chat;
}

export function workspaceProjectPath(id: string): string {
  return `/app/projects/${encodeURIComponent(id)}`;
}

export function normalizeWorkspacePath(path: string): string {
  return path === '/chat' || path.startsWith('/chat/') ? `/app${path}` : path;
}

export function workspaceNavigationKey(path: string): string {
  return `ocean_navigation_state:${path.split(/[?#]/, 1)[0]}`;
}

export function resolveWorkspaceRoute(pathname: string, sessionIdFromUrl?: string, initialTab?: string) {
  const matches = (path: string) => pathname === path || pathname.startsWith(path + '/');
  const routeSessionId = pathname.match(/^\/app\/chat\/([^/]+)$/)?.[1];
  const routeProjectId = pathname.match(/^\/app\/projects\/([^/]+)$/)?.[1];
  const activeSessionId = sessionIdFromUrl ?? routeSessionId;
  const activeTab = initialTab ?? (
    matches(TAB_PATHS.all_chats) ? 'all_chats'
      : matches(TAB_PATHS.skill_studio) ? 'skill_studio'
        : matches(TAB_PATHS.library) ? 'library'
          : matches(TAB_PATHS.explore) ? 'explore'
          : matches(TAB_PATHS.projects) ? 'projects'
            : matches(TAB_PATHS.workflows) ? 'workflows'
              : 'chat'
  );
  return { activeSessionId, routeProjectId, activeTab };
}
