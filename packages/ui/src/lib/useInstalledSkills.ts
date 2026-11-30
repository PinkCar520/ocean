import { api } from './api-client';
import { createScopedResource } from './scoped-resource';
import { useScopedResource } from './useScopedResource';

export interface SkillCard {
  id: string;
  name: string;
  description: string;
  category: string;
  icon?: string;
  color?: string;
}

const resource = createScopedResource<SkillCard>();
export function useInstalledSkills(client = api, scope = 'legacy') {
  const { data: installedSkills, isLoading, refresh } = useScopedResource(resource, client, scope, '/api/skills?installed=true');
  return { installedSkills, isLoading, fetchInstalledSkills: refresh };
}
