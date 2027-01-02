import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, FolderOpen, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { Card } from './ui/card';
import { Input } from './ui/input';
import { EmptyState } from './ui/empty-state';
import { Skeleton } from './ui/skeleton';

interface Doc { id: string; title?: string; name?: string; projectId?: string; status?: string; createdAt?: string }
interface Project { id: string; name: string }

/** 资料库：知识项目与文档同源展示（docs/specs/library-and-explore.md）。 */
export function ResourceLibrary({ resourceClient = api, onMainTabChange }: {
  resourceClient?: typeof api;
  onMainTabChange?: (tab: string) => void;
}) {
  const { t } = useTranslation();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [docsRes, projectsRes] = await Promise.all([
        resourceClient.get<any>('/api/rag/documents'),
        resourceClient.get<any>('/api/knowledge-projects'),
      ]);
      if (!docsRes?.success || !projectsRes?.success) throw new Error(t('library_page.load_failed', 'Failed to load library'));
      setDocs(Array.isArray(docsRes.data) ? docsRes.data : []);
      setProjects(Array.isArray(projectsRes.data) ? projectsRes.data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setLoading(false); }
  }, [resourceClient, t]);

  useEffect(() => { void load(); }, [load]);

  const projectName = useCallback((id?: string) => projects.find(p => p.id === id)?.name, [projects]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter(d => (d.title || d.name || '').toLowerCase().includes(q));
  }, [docs, query]);

  return (
    <div className="flex-1 overflow-y-auto bg-background p-10 font-sans text-foreground">
      <div className="mx-auto w-full max-w-[1400px]">
        <h2 className="text-2xl font-medium tracking-tight">{t('library_page.title', 'Library')}</h2>
        <p className="mt-1.5 text-sm text-muted-foreground">{t('library_page.desc', 'Files and knowledge documents in one place.')}</p>
        <div className="relative mt-6 w-full sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('library_page.search', 'Search documents...')} aria-label={t('library_page.search', 'Search documents...')} className="h-9 rounded-xl pl-9" />
        </div>
        {error && !loading ? (
          <div role="alert" className="mt-6 flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <span>{t('library_page.load_failed', 'Failed to load library')}: {error}</span>
            <button type="button" className="shrink-0 underline" onClick={() => void load()}>{t('app_status.retry', 'Retry')}</button>
          </div>
        ) : loading ? (
          <div className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4">
            {Array.from({ length: 4 }).map((_, i) => <Card key={i} className="p-4"><Skeleton className="h-4 w-1/2" /><Skeleton className="mt-3 h-3 w-3/4" /></Card>)}
          </div>
        ) : filtered.length === 0 ? (
          <div className="mt-6">
            <EmptyState icon={<FolderOpen />} title={t('library_page.empty', 'No documents yet')} />
            <div className="mt-4 text-center">
              <button type="button" className="rounded-lg bg-muted px-3 py-1.5 text-sm font-medium hover:bg-muted-foreground/15" onClick={() => onMainTabChange?.('projects')}>
                {t('library_page.import', 'Import from a project')}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4">
            {filtered.map(doc => (
              <Card key={doc.id} className="p-4">
                <div className="flex items-center gap-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><FileText className="size-4" /></span>
                  <h3 className="min-w-0 truncate text-base font-medium" title={doc.title || doc.name}>{doc.title || doc.name || doc.id}</h3>
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  {projectName(doc.projectId) ?? t('library_page.unfiled', 'Unfiled')}
                  {doc.status ? ` · ${doc.status}` : ''}
                </p>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
