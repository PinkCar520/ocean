import { api } from './api-client';
import { createScopedResource } from './scoped-resource';
import { useScopedResource } from './useScopedResource';

export interface Project {
  id: string;
  name: string;
  description: string;
  category: string;
  createdAt: string;
  pinned?: boolean;
  archivedAt?: string | null;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
}

const resource = createScopedResource<Project>();
export function useProjects(initialProjects?: Project[], client = api, scope = 'legacy') {
  const { data: projects, isLoading, refresh } = useScopedResource(resource, client, scope, '/api/knowledge-projects', initialProjects);
  return { projects, isLoading, fetchProjects: refresh };
}
