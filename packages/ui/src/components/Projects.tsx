import React, { useState, useEffect, useCallback } from 'react';
import {
  FolderRoot, Search, ArrowUpDown, Plus,
  Loader2, ArrowRight, Trash2, Database, Clock
} from 'lucide-react';
import { cn } from '../lib/utils';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogFooter } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { AsyncConfirmDialog } from './ui/async-confirm-dialog';
import { Skeleton } from './ui/skeleton';

export function Projects({
  initialProjects,
  onOpenProject,
  projectActions,
}: {
  initialProjects?: any[];
  onOpenProject?: (project: any) => void;
  projectActions?: {
    create: (input: { name: string; category: string; description: string }) => Promise<any>;
    delete: (id: string) => Promise<any>;
  };
}) {
  const { t } = useTranslation();
  const { setActiveProjectId } = useWorkspace();

  // State
  const [projects, setProjects] = useState<any[]>(initialProjects ?? []);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'assets'>('newest');
  const [isLoading, setIsLoading] = useState(initialProjects === undefined);
  const [loadError, setLoadError] = useState(false);

  // New Project Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [creationMode, setCreationMode] = useState<'CLOUD' | 'LOCAL'>('CLOUD');
  const [newProject, setNewProject] = useState({ name: '', category: 'Engineering', description: '' });
  const [isCreating, setIsCreating] = useState(false);
  const [creationError, setCreationError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const openCreate = (mode: 'CLOUD' | 'LOCAL') => {
    setCreationError(null);
    if (mode !== creationMode) setNewProject(previous => ({ ...previous, description: '' }));
    setCreationMode(mode);
    setIsModalOpen(true);
  };
  const changeCreateOpen = (open: boolean) => { if (!isCreating && !isPickingPath) { setIsModalOpen(open); if (!open) setCreationError(null); } };

  const fetchProjects = useCallback(async () => {
    setIsLoading(true);
    setLoadError(false);
    try {
      const res = await api.get<any>('/api/knowledge-projects');
      if (!res.success || !Array.isArray(res.data)) throw new Error('Project list response was invalid');
      setProjects(res.data);
    } catch (err) {
      console.error('Failed to fetch projects:', err);
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialProjects !== undefined) return;
    fetchProjects();
  }, [fetchProjects, initialProjects]);

  const [isPickingPath, setIsPickingPath] = useState(false);

  const handlePickLocalPath = async () => {
    setCreationError(null);
    setIsPickingPath(true);
    try {
      // 发起 RPC 请求，要求本地助手打开文件夹选择器
      const res = await api.post<any>('/api/user/node/open-folder-picker');
      if (res.success && res.path) {
        setNewProject(previous => ({ ...previous, description: `(path:${res.path})` }));
      }
    } catch (err) {
      console.error('Failed to trigger local picker:', err);
      // 如果助手未连接，给出友好提示
      setCreationError(t('ui_management.local_picker_failed', 'Unable to open the folder picker. Ensure the Ocean local assistant is running and signed in.'));
    } finally {
      setIsPickingPath(false);
    }
  };


  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreating || isPickingPath) return;
    setCreationError(null);
    setIsCreating(true);
    try {
      let finalDescription = newProject.description || '';

      // 如果是本地模式，且未选择路径，则报错
      if (creationMode === 'LOCAL' && !finalDescription.includes('(path:')) {
         setCreationError(t('ui_management.local_path_required', 'Select a local project folder.'));
         setIsCreating(false);
         return;
      }

      // 如果是云端项目，加上标识
      if (creationMode === 'CLOUD') {
         finalDescription += ' [CLOUD]';
      }

      // 1. 本地模式下的目录创建（可选扩展）
      // ...

      // 2. 将项目元数据存入云端数据库
      const input = { ...newProject, description: finalDescription };
      const res = projectActions
        ? await projectActions.create(input)
        : await api.post<any>('/api/knowledge-projects', input);

      if (res.success) {
        setIsModalOpen(false);
        setNewProject({ name: '', category: 'Engineering', description: '' });
        await fetchProjects();
      } else {
        setCreationError(t('ui_management.create_failed', 'Project creation failed. Please try again.'));
      }
    } catch (err) {
      console.error('Failed to create project:', err);
      setCreationError(t('ui_management.create_failed', 'Project creation failed. Please try again.'));
    } finally {
      setIsCreating(false);
    }
  };

  const filteredProjects = projects
    .filter(p => p.name.toLowerCase().includes(searchQuery.toLowerCase()) || p.category.toLowerCase().includes(searchQuery.toLowerCase()))
    .sort((a, b) => {
      if (sortBy === 'newest') return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      return (b._count?.documents || 0) - (a._count?.documents || 0);
    });

  return (
    <div className="flex-1 overflow-y-auto bg-background font-sans text-foreground p-10 relative pb-32">
      <div className="max-w-7xl mx-auto space-y-10 w-full">

        {/* Header Section */}
        <section className="flex flex-col md:flex-row justify-between items-center gap-6 pb-6 border-b border-border/50">
          <div className="flex items-center gap-4">
            <div>
              <h2 className="text-2xl font-bold tracking-tight text-foreground">{t('projects.title', 'Projects')}</h2>
              <p className="text-sm text-muted-foreground mt-1">{t('projects.subtitle', 'Manage and orchestrate your enterprise knowledge assets.')}</p>
            </div>
          </div>

          <div className="flex items-center gap-3 w-full md:w-auto">
            {/* Search */}
            <div className="relative flex-1 md:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground/60" />
              <input
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder={t('projects.search_placeholder', 'Search projects...')}
                className="w-full bg-transparent border border-border/60 hover:border-border rounded-lg pl-9 pr-4 py-1.5 text-sm outline-none focus:ring-1 focus:ring-primary/30 transition-all placeholder:text-muted-foreground/50"
              />
            </div>

            {/* Sort Toggle */}
            <button
              onClick={() => setSortBy(sortBy === 'newest' ? 'assets' : 'newest')}
              className="p-1.5 bg-transparent border border-border/60 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
              title={sortBy === 'newest' ? t('projects.sort.newest') : t('projects.sort.assets')}
            >
              <ArrowUpDown className="w-4 h-4" />
            </button>

            {/* Create Dropdown or Buttons */}
            <div className="flex items-center gap-2">
              <button
                onClick={() => openCreate('CLOUD')}
                className="bg-foreground text-background px-3 py-1.5 rounded-lg text-sm font-medium flex items-center gap-2 hover:bg-foreground/90 transition-all shadow-sm"
              >
                <Plus className="w-4 h-4" />
                {t('projects.new_cloud', 'New Cloud Project')}
              </button>
              <button
                onClick={() => openCreate('LOCAL')}
                className="bg-transparent border border-border/60 text-foreground px-3 py-1.5 rounded-lg text-sm font-medium flex items-center gap-2 hover:bg-muted/50 transition-all"
              >
                <FolderRoot className="w-4 h-4 text-muted-foreground" />
                {t('projects.import_local', 'Import Local')}
              </button>
            </div>
          </div>
        </section>

        {/* Projects Grid */}
        <section aria-busy={isLoading} className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-4 gap-6 pt-4">
          {isLoading && projects.length === 0 && !loadError && (
            <p className="sr-only" role="status">{t('app_status.loading')}</p>
          )}
          {isLoading && projects.length > 0 && (
            <p role="status" className="col-span-full flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('common.syncing')}
            </p>
          )}
          {isLoading && projects.length === 0 && !loadError ? (
            <div className="col-span-full grid grid-cols-1 md:grid-cols-3 lg:grid-cols-4 gap-6" aria-hidden="true">
              {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="overflow-hidden rounded-[16px] border border-border/50 bg-card">
                  <Skeleton className="h-48 w-full rounded-none" />
                  <div className="grid gap-3 p-4">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-full" />
                    <Skeleton className="h-3 w-4/5" />
                    <div className="flex justify-between pt-2">
                      <Skeleton className="h-3 w-16" />
                      <Skeleton className="h-3 w-20" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : loadError && projects.length === 0 ? (
            <div role="alert" className="col-span-full flex flex-col items-center gap-3 py-20 text-center">
              <p className="text-sm text-muted-foreground">{t('app_status.unavailable_description')}</p>
              <Button variant="outline" onClick={() => void fetchProjects()}>{t('app_status.retry')}</Button>
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="col-span-full py-24 flex flex-col items-center justify-center text-center">
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-foreground/5 to-transparent border border-border/50 flex items-center justify-center mb-6 shadow-sm">
                <FolderRoot className="w-8 h-8 text-muted-foreground/60" />
              </div>
              <h3 className="text-lg font-semibold text-foreground mb-2">{t('projects.empty', 'No projects found')}</h3>
              <p className="text-sm text-muted-foreground max-w-sm mb-6 leading-relaxed">
                {t('projects.empty_desc', 'Get started by creating a new cloud project or importing an existing local one.')}
              </p>
              <button
                onClick={() => openCreate('CLOUD')}
                className="bg-foreground text-background px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 hover:bg-foreground/90 transition-all shadow-sm"
              >
                <Plus className="w-4 h-4" />
                {t('projects.create_first', 'Create Project')}
              </button>
            </div>
          ) : (
            filteredProjects.map((project) => (
              <motion.div
                layoutId={project.id}
                key={project.id}
                className="bg-card flex flex-col rounded-[16px] border border-border/50 hover:border-border hover:shadow-[0_8px_30px_rgb(0,0,0,0.08)] dark:hover:shadow-[0_8px_30px_rgb(0,0,0,0.2)] transition-all overflow-hidden group cursor-pointer relative"
              >
                {/* Delete Button Overlay */}
                <div className="absolute top-3 right-3 z-20 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button 
                    onClick={e => { e.stopPropagation(); setDeleteTarget({ id: project.id, name: project.name }); }}
                    aria-label={t('common.delete', 'Delete') + ' ' + project.name}
                    className="bg-background/80 backdrop-blur-md text-muted-foreground p-1.5 rounded-md border border-border/50 hover:bg-destructive hover:text-destructive-foreground hover:border-destructive shadow-sm transition-all"
                    title="删除项目"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div
                  className="relative h-48 w-full shrink-0 overflow-hidden bg-muted/30"
                  onClick={() => onOpenProject ? onOpenProject(project) : setActiveProjectId(project.id)}
                >
                  <div className="absolute inset-0 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.05)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.05)] z-10 pointer-events-none mix-blend-overlay"></div>
                  <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/20 to-transparent z-10 pointer-events-none"></div>
                  <img
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700 ease-out"
                    src={project.iconUrl || "https://images.unsplash.com/photo-1589829085413-56de8ae18c73?auto=format&fit=crop&q=80&w=800"}
                    alt={project.name}
                  />
                </div>
                
                <div className="p-4 flex flex-col flex-1">
                  <div className="flex items-center gap-2 mb-3">
                    <span className={cn(
                      "px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-md border",
                      project.description?.includes('(path:') 
                        ? "bg-muted text-muted-foreground border-border/50" 
                        : "bg-status-info-tint/10 text-status-info border-status-info-tint/20"
                    )}>
                      {project.description?.includes('(path:') ? 'Local' : 'Cloud'}
                    </span>
                    <span className="px-2 py-0.5 bg-muted/50 text-muted-foreground border border-border/50 text-[10px] font-semibold uppercase tracking-wider rounded-md">
                      {project.category}
                    </span>
                  </div>
                  
                  <h4 className="text-lg font-bold group-hover:text-primary transition-colors truncate mb-1" title={project.name}>{project.name}</h4>
                  
                  {(() => {
                    const desc = project.description?.replace(/\[CLOUD\]|\(path:.*?\)/g, '').trim();
                    return desc ? (
                      <p className="text-muted-foreground text-xs line-clamp-2 leading-relaxed mb-4 flex-1">{desc}</p>
                    ) : (
                      <div className="mb-4 flex-1"></div>
                    );
                  })()}
                  
                  <div className="flex items-center justify-between pt-3 mt-auto border-t border-border/40">
                    <div className="flex items-center gap-1.5 text-muted-foreground">
                      <Database className="w-3.5 h-3.5" />
                      <span className="text-xs font-medium">{project._count?.documents || 0} Assets</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-muted-foreground/60">
                      <Clock className="w-3.5 h-3.5" />
                      <span className="text-[10px] font-medium">{new Date(project.updatedAt).toLocaleDateString()}</span>
                    </div>
                  </div>
                </div>
              </motion.div>
            ))
          )}
        </section>

      </div>

      <AsyncConfirmDialog open={deleteTarget !== null} onOpenChange={open => { if (!open) setDeleteTarget(null); }}
        title={t('ui_management.delete_project', 'Delete project')}
        description={t('ui_management.delete_project_desc', { name: deleteTarget?.name ?? '', defaultValue: 'Delete "{{name}}"? This cannot be undone.' })}
        cancelLabel={t('common.cancel', 'Cancel')} confirmLabel={t('common.delete', 'Delete')}
        errorMessage={t('ui_management.delete_failed', 'Deletion failed. Please try again.')}
        onConfirm={async () => {
          if (!deleteTarget) return;
          if (projectActions) {
            const result = await projectActions.delete(deleteTarget.id);
            if (result?.success === false) throw new Error('Project deletion failed');
          } else {
            const result = await api.delete<{ success?: boolean }>(`/api/knowledge-projects/${deleteTarget.id}`);
            if (result?.success === false) throw new Error('Project deletion failed');
          }
          await fetchProjects();
        }} />
      <Dialog open={isModalOpen} onOpenChange={changeCreateOpen}>
        <DialogContent className="max-w-[calc(100%_-_2rem)] sm:max-w-md max-h-[90vh] overflow-y-auto" aria-describedby={undefined}
          showCloseButton={!isCreating && !isPickingPath}
          onEscapeKeyDown={event => { if (isCreating || isPickingPath) event.preventDefault(); }}
          onPointerDownOutside={event => { if (isCreating || isPickingPath) event.preventDefault(); }}>
          <DialogHeader className="pr-8 text-left">
            <DialogTitle>{creationMode === 'LOCAL' ? t('projects.import_local', 'Import Local') : t('projects.new_cloud', 'New Cloud Project')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateProject} className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="project-create-name" className="text-sm font-medium">{t('projects.create_modal.name_label')}</label>
              <Input id="project-create-name" required disabled={isCreating} value={newProject.name} onChange={e => setNewProject({ ...newProject, name: e.target.value })} placeholder={t('projects.create_modal.name_placeholder')} className="h-10 rounded-xl" />
            </div>
            <div className="space-y-1">
              <label htmlFor="project-create-category" className="text-sm font-medium">{t('projects.create_modal.category_label')}</label>
              <Select value={newProject.category} disabled={isCreating} onValueChange={category => setNewProject({ ...newProject, category })}>
                <SelectTrigger id="project-create-category"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {['Finance', 'HR', 'Legal', 'Engineering', 'Operations'].map(category => <SelectItem key={category} value={category}>{t('ui_management.project_categories.' + category, category)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {creationMode === 'LOCAL' && (
              <div className="space-y-2 rounded-xl border border-border bg-muted/50 p-3">
                <p className="text-sm font-medium">{t('ui_management.local_folder', 'Local workspace folder')}</p>
                <div className="flex gap-2">
                  <div className="flex min-w-0 flex-1 items-center truncate rounded-lg border border-border bg-card px-3 text-xs text-muted-foreground">
                    {newProject.description?.includes('path:') ? newProject.description.split('path:')[1].split(')')[0] : t('ui_management.choose_folder', 'Choose a folder...')}
                  </div>
                  <Button type="button" variant="outline" onClick={handlePickLocalPath} disabled={isPickingPath || isCreating}>
                    {isPickingPath && <Loader2 className="size-4 animate-spin" />}{t('ui_management.browse', 'Browse')}
                  </Button>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{t('ui_management.local_hint', 'Use a local workspace folder.')}</p>
              </div>
            )}
            {creationMode === 'CLOUD' && <p className="text-xs leading-relaxed text-muted-foreground">{t('ui_management.cloud_hint', 'Create a cloud collaboration project.')}</p>}
            {creationError && <p role="alert" className="text-sm text-destructive">{creationError}</p>}
            <DialogFooter className="flex-row justify-end gap-2 sm:space-x-0">
              <Button type="button" variant="outline" disabled={isCreating || isPickingPath} onClick={() => changeCreateOpen(false)}>{t('common.cancel', 'Cancel')}</Button>
              <Button type="submit" disabled={isCreating || isPickingPath} className="shadow-none">{isCreating && <Loader2 className="size-4 animate-spin" />}{t('projects.create_modal.submit')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
