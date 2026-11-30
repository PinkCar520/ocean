import { api } from './api-client';
import { createScopedResource } from './scoped-resource';
import { useScopedResource } from './useScopedResource';
import { useTranslation } from 'react-i18next';

export interface SkillCatalogEntry {
  id: string;
  name: string;
  description: string;
  locales: Record<string, { displayName?: string; description?: string }> | null;
}

const resource = createScopedResource<SkillCatalogEntry>();
export function useSkillCatalog(client = api, scope = 'legacy') {
  const { data: catalog, isLoading, refresh } = useScopedResource(resource, client, scope, '/api/skills/catalog');
  const { i18n } = useTranslation();
  const getLocalizedName = (skillId: string, fallbackName?: string): string => {
    const entry = catalog.find(c => c.id === skillId || c.name === skillId);
    if (!entry) return fallbackName || skillId;

    const targetLocale = i18n?.language ? i18n.language.split('-')[0] : 'en';
    const localized = entry.locales?.[targetLocale];
    return localized?.displayName || fallbackName || entry.name;
  };

  return { catalog, isLoading, getLocalizedName };
}
