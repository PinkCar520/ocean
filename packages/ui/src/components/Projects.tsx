import React, { useState, useEffect, useCallback } from 'react';
import {
  Folder, Search, ArrowUpDown, Plus, Loader2, Pin,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { useWorkspace } from '../contexts/WorkspaceContext';
import {
  Dialog, DialogContent, DialogTitle, DialogHeader, DialogFooter,
} from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Skeleton } from './ui/skeleton';

export interface ProjectCreateInput {
  name: string;
  description: string;
  folderPath: string | null;
  category: string;
}

export function Projects({
  initialProjects,
  onOpenProject,
  projectActions,
}: {
  initialProjects?: any[];
  onOpenProject?: (project: any) => void;
  projectActions?: {
    create: (input: ProjectCreateInput) => Promise<any>;
    delete: (id: string) => Promise<any>;
  };
}) {
  const { t } = useTranslation();
  const { setActiveProjectId } = useWorkspace();
  const [projects, setProjects] = useState<any[]>(initialProjects ?? []);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'name'>('newest');
  const [isLoading, setIsLoading] = useState(initialProjects === undefined);
  const [loadError, setLoadError] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [isPicking, setIsPicking] = useState(false);
  const [creationError, setCreationError] = useState<string | null>(null);

  const fetchProjects = useCallback(async () => {
    setIsLoading(true);
    setLoadError(false);
    try {
      const res = await api.get<any>('/api/knowledge-projects');
      if (!res.success || !Array.isArray(res.data)) {
        throw new Error('Project list response was invalid');
      }
      setProjects(res.data);
    } catch {
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialProjects !== undefined) return;
    void fetchProjects();
  }, [fetchProjects, initialProjects]);

  const openProject = (project: any) => {
    if (onOpenProject) onOpenProject(project);
    else setActiveProjectId(project.id);
  };

  const pickFolder = async () => {
    setCreationError(null);
    setIsPicking(true);
    try {
      const bridge = (window as any).api?.openFolderPicker;
      if (!bridge) {
        setCreationError(t('projects.create_modal.folder_unavailable',
          'Folder picking is available in the desktop app.'));
        return;
      }
      const res = await bridge();
      if (res?.success && res.path) setFolderPath(res.path);
    } catch {
      setCreationError(t('ui_management.local_picker_failed',
        'Unable to open the folder picker.'));
    } finally {
      setIsPicking(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreating || !name.trim()) return;
    setCreationError(null);
    setIsCreating(true);
    try {
      const input: ProjectCreateInput = {
        name: name.trim(),
        description: goal.trim(),
        folderPath,
        category: 'general',
      };
      const res = projectActions
        ? await projectActions.create(input)
        : await api.post<any>('/api/knowledge-projects', input);
      if (!res?.success || !res.data?.id) throw new Error('create failed');
      setIsModalOpen(false);
      setName(''); setGoal(''); setFolderPath(null);
      openProject(res.data);
    } catch {
      setCreationError(t('projects.create_modal.create_failed'));
    } finally {
      setIsCreating(false);
    }
  };

  const filtered = projects
    .filter((p) => !p.archivedAt)
    .filter((p) => p.name.toLowerCase().includes(searchQuery.toLowerCase())
      || (p.description ?? '').toLowerCase()
        .includes(searchQuery.toLowerCase()))
    .sort((a, b) => {
      if (Boolean(b.pinned) !== Boolean(a.pinned)) {
        return b.pinned ? 1 : -1;
      }
      return sortBy === 'name'
        ? a.name.localeCompare(b.name)
        : new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });

  return (
    <div className="flex-1 overflow-y-auto bg-background font-sans text-foreground">
      <div className="mx-auto w-full max-w-5xl px-6 py-10 sm:px-10">
        <section className="flex flex-wrap items-center gap-3">
          <h2 className="mr-auto text-2xl font-bold tracking-tight">
            {t('projects.title')}
          </h2>
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/60" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('projects.search_placeholder')}
              className="w-full rounded-lg border border-border/60 bg-transparent py-1.5 pl-9 pr-4 text-sm outline-none focus:ring-1 focus:ring-primary/30"
            />
          </div>
          <button
            type="button"
            onClick={() => setSortBy(sortBy === 'newest' ? 'name' : 'newest')}
            title={t(`projects.sort.${sortBy}`)}
            aria-label={t(`projects.sort.${sortBy}`)}
            className="rounded-lg border border-border/60 p-1.5 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
          >
            <ArrowUpDown className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => { setCreationError(null); setIsModalOpen(true); }}
            className="flex items-center gap-2 rounded-lg bg-foreground px-3 py-1.5 text-sm font-medium text-background hover:bg-foreground/90"
          >
            <Plus className="size-4" />
            {t('projects.new_button')}
          </button>
        </section>

        <section aria-busy={isLoading} className="mt-8">
          {isLoading && projects.length === 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-hidden="true">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-28 w-full rounded-2xl" />
              ))}
            </div>
          ) : loadError && projects.length === 0 ? (
            <div role="alert" className="flex flex-col items-center gap-3 py-20 text-center">
              <p className="text-sm text-muted-foreground">{t('app_status.unavailable_description')}</p>
              <Button variant="outline" onClick={() => void fetchProjects()}>
                {t('app_status.retry')}
              </Button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center py-24 text-center">
              <div className="mb-6 flex size-16 items-center justify-center rounded-2xl border border-border/50">
                <Folder className="size-8 text-muted-foreground/60" />
              </div>
              <h3 className="mb-2 text-lg font-semibold">{t('projects.empty')}</h3>
              <p className="mb-6 max-w-sm text-sm text-muted-foreground">
                {t('projects.empty_desc')}
              </p>
              <button
                type="button"
                onClick={() => setIsModalOpen(true)}
                className="flex items-center gap-2 rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background hover:bg-foreground/90"
              >
                <Plus className="size-4" />
                {t('projects.create_first')}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => openProject(project)}
                  className="rounded-2xl border border-border/60 bg-card p-5 text-left transition-shadow hover:shadow-[0_8px_30px_rgb(0,0,0,0.08)] focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <span className="flex items-center gap-3">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-muted">
                      <Folder className="size-5 text-muted-foreground" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-semibold">
                      {project.name}
                    </span>
                    {project.pinned && (
                      <Pin className="size-4 shrink-0 text-muted-foreground" />
                    )}
                  </span>
                  {project.description && (
                    <span className="mt-3 line-clamp-2 block text-sm text-muted-foreground">
                      {String(project.description)
                        .replace(/\[CLOUD\]|\(path:.*?\)/g, '').trim()}
                    </span>
                  )}
                  <span className="mt-3 block text-xs text-muted-foreground">
                    {new Date(project.updatedAt).toLocaleDateString()}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      <Dialog open={isModalOpen}
        onOpenChange={(open) => { if (!isCreating && !isPicking) setIsModalOpen(open); }}>
        <DialogContent className="max-h-[90vh] max-w-[calc(100%_-_2rem)] overflow-y-auto sm:max-w-md"
          aria-describedby={undefined}>
          <DialogHeader className="text-left">
            <DialogTitle>{t('projects.create_modal.title')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="project-create-name" className="text-sm font-medium">
                {t('projects.create_modal.name_label')}
              </label>
              <Input id="project-create-name" required disabled={isCreating}
                value={name} onChange={(e) => setName(e.target.value)}
                placeholder={t('projects.create_modal.name_placeholder')}
                className="h-10 rounded-xl" />
            </div>
            <div className="space-y-1">
              <label htmlFor="project-create-goal" className="text-sm font-medium">
                {t('projects.create_modal.goal_label')}
              </label>
              <textarea id="project-create-goal" disabled={isCreating}
                value={goal} onChange={(e) => setGoal(e.target.value)}
                placeholder={t('projects.create_modal.goal_placeholder')}
                rows={3}
                className="w-full rounded-xl border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary/30" />
            </div>
            <div className="space-y-1">
              <span className="text-sm font-medium">
                {t('projects.create_modal.folder_label')}
              </span>
              <div className="flex gap-2">
                <div className="flex min-w-0 flex-1 items-center truncate rounded-lg border border-border px-3 text-xs text-muted-foreground">
                  {folderPath ?? t('projects.create_modal.folder_placeholder')}
                </div>
                {folderPath ? (
                  <Button type="button" variant="outline" disabled={isCreating}
                    onClick={() => setFolderPath(null)}>
                    {t('projects.create_modal.folder_clear')}
                  </Button>
                ) : (
                  <Button type="button" variant="outline"
                    disabled={isPicking || isCreating} onClick={() => void pickFolder()}>
                    {isPicking && <Loader2 className="size-4 animate-spin" />}
                    {t('projects.create_modal.folder_browse')}
                  </Button>
                )}
              </div>
            </div>
            {creationError && (
              <p role="alert" className="text-sm text-destructive">{creationError}</p>
            )}
            <DialogFooter className="flex-row justify-end gap-2 sm:space-x-0">
              <Button type="button" variant="outline" disabled={isCreating}
                onClick={() => setIsModalOpen(false)}>
                {t('projects.page.cancel')}
              </Button>
              <Button type="submit" disabled={isCreating || !name.trim()}
                className="bg-foreground text-background hover:bg-foreground/90">
                {isCreating && <Loader2 className="size-4 animate-spin" />}
                {t('projects.create_modal.submit')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
