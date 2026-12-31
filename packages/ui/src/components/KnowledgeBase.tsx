import React, { useState, useEffect, useCallback } from 'react';
import { 
  Database, Cloud, UploadCloud, ArrowRight,
  FileText, Sparkles, Trash2, RefreshCw, Loader2,
  ArrowLeft
} from 'lucide-react';
import { cn } from '../lib/utils';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { AsyncConfirmDialog } from './ui/async-confirm-dialog';
import { Status } from './ui/status';
import { WorkspacePageSkeleton } from './WorkspaceShellSkeleton';

interface KnowledgeBaseProps {
  projectId: string;
  onBack: () => void;
  initialProject?: any;
  initialDocuments?: any[];
  initialStats?: any;
}

export function KnowledgeBase({ projectId, onBack, initialProject, initialDocuments, initialStats }: KnowledgeBaseProps) {
  const { t } = useTranslation();
  const { setActiveProjectId } = useWorkspace();
  
  // Logic State
  const [documents, setDocuments] = useState<any[]>(initialDocuments ?? []);
  const [project, setProject] = useState<any>(initialProject ?? null);
  const [loadError, setLoadError] = useState(false);
  const [stats, setStats] = useState<any>(() => initialStats
    ? { ...initialStats, activeSources: initialDocuments?.length ?? 0 }
    : { activeSources: 0, orphanedCount: 0, categories: [], dataIndexedMb: '0.0' });
  const [isLoading, setIsLoading] = useState(initialProject === undefined);
  const hasServerDataRef = React.useRef(initialProject !== undefined);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    setLoadError(false);
    try {
      // 获取项目详情和该项目的文档
      const [docsRes, statsRes, projectsRes] = await Promise.all([
        api.get<any>(`/api/rag/documents?projectId=${projectId}`),
        api.get<any>('/api/rag/stats'),
        api.get<any>('/api/knowledge-projects')
      ]);
      
      if (!docsRes.success || !projectsRes.success || !statsRes.success) {
        throw new Error('Project data response was invalid');
      }
      const currentProject = projectsRes.data.find((p: any) => p.id === projectId);
      if (!currentProject) throw new Error(`Project ${projectId} was not found`);
      setDocuments(docsRes.data);
      setProject(currentProject);
      setStats({
        activeSources: docsRes.data.length, // 只显示当前项目的资产数
        dataIndexedMb: statsRes.data.dataIndexedMb || '0.00'
      });
    } catch (err) {
      console.error('Failed to fetch project data:', err);
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (hasServerDataRef.current) {
      hasServerDataRef.current = false;
      return;
    }
    fetchData();
  }, [fetchData]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadError(null);
    setIsUploading(true);
    const formData = new FormData();
    formData.append('file', file);
    formData.append('projectId', projectId);

    try {
      const res = await api.post<any>('/api/upload/rag', formData);
      if (res.success) {
        // Claude Experience: Immediate feedback and stop loader
        setIsUploading(false);
        await fetchData(); 
      } else {
        setIsUploading(false);
        setUploadError(`Upload failed: ${res.message || 'Unknown error'}`);
      }
    } catch (err: any) {
      setIsUploading(false);
      console.error('Upload failed:', err);
      setUploadError(`Upload failed: ${err.message || 'Network error'}`);
    } finally {
      e.target.value = '';
    }
  };

  // Smart Polling: Only poll when there are documents in 'processing' status
  useEffect(() => {
    const hasProcessing = documents.some(doc => doc.status === 'processing');
    
    if (hasProcessing) {
      const interval = setInterval(() => {
        // Silently refresh project data and documents
        fetchData();
      }, 3000); // Poll every 3 seconds
      
      return () => clearInterval(interval);
    }
    return undefined;
  }, [documents, fetchData]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const res = await api.delete<any>(`/api/rag/documents/${deleteTarget.id}`);
    if (res?.success === false) throw new Error('Document deletion failed');
    await fetchData();
  };

  if (!project && isLoading) {
    return <WorkspacePageSkeleton page="project_detail" label={t('app_status.loading')} />;
  }

  if (!project && loadError) {
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 bg-background p-8 text-center">
        <p className="text-sm text-muted-foreground">{t('app_status.unavailable_description')}</p>
        <button type="button" onClick={() => void fetchData()} className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted">
          {t('app_status.retry')}
        </button>
      </div>
    );
  }

  return (
    <div aria-busy={isLoading} className="flex-1 overflow-y-auto bg-background font-sans text-foreground p-10 relative pb-32">
      <div className="max-w-7xl mx-auto space-y-12 w-full">
        {loadError && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <span>{t('app_status.unavailable_description')}</span>
            <button type="button" onClick={() => void fetchData()} className="shrink-0 underline">{t('app_status.retry')}</button>
          </div>
        )}
        
        {/* Breadcrumbs / Header Section */}
        <section className="flex flex-col md:flex-row justify-between items-end gap-6">
          <div className="max-w-2xl">
            <div className="flex items-center gap-4 mb-2 -ml-2">
              <button 
                onClick={() => {
                  setActiveProjectId(null);
                  onBack();
                }}
                className="p-1.5 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                title={t('knowledge_base.back_link')}
              >
                <ArrowLeft className="w-6 h-6" />
              </button>
              <h2 className="text-4xl font-display font-extrabold tracking-tight text-foreground">{project?.name}</h2>
              <span className="px-2.5 py-0.5 bg-primary/10 text-primary text-[10px] font-bold uppercase tracking-widest rounded-md">{project?.category}</span>
            </div>
            <p className="text-muted-foreground text-lg">{t('knowledge_base.subtitle')}</p>
          </div>
          <div className="flex gap-3">
            <button 
                onClick={fetchData}
                className="p-2 hover:bg-card/50 rounded-full transition-colors"
            >
                <RefreshCw className={cn("w-5 h-5 text-muted-foreground", isLoading && "animate-spin")} />
            </button>
            <div className="px-4 py-2 bg-secondary text-secondary-foreground rounded-lg text-sm font-semibold flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-primary animate-pulse"></span>
              {t('knowledge_base.status.healthy')}
            </div>
          </div>
        </section>

        {/* Stats & Ingest Bento Grid */}
        <section className="grid grid-cols-1 md:grid-cols-12 gap-6">
          {/* Stats Column */}
          <div className="md:col-span-4 space-y-6">
            <div className="bg-card p-6 rounded-xl shadow-[0_2px_10px_rgba(0,0,0,0.02)] flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground mb-1">{t('knowledge_base.stats.active_sources')}</p>
                <h3 className="text-3xl font-display font-bold">{documents.length}</h3>
              </div>
              <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center">
                <Database className="text-primary w-6 h-6" />
              </div>
            </div>
            
            <div className="bg-card p-6 rounded-xl shadow-[0_2px_10px_rgba(0,0,0,0.02)] flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground mb-1">{t('knowledge_base.stats.data_indexed')}</p>
                <h3 className="text-3xl font-display font-bold">{stats.dataIndexedMb} <span className="text-lg font-medium text-muted-foreground">{t('knowledge_base.stats.unit_mb')}</span></h3>
              </div>
              <div className="w-12 h-12 rounded-lg bg-status-info-tint/10 flex items-center justify-center">
                <Cloud className="text-status-info w-6 h-6" />
              </div>
            </div>
          </div>

          {/* Ingest Area */}
          <div className="md:col-span-8 bg-card rounded-xl shadow-[0_2px_10px_rgba(0,0,0,0.02)] p-8 flex flex-col items-center justify-center border-2 border-dashed border-border hover:border-primary/40 group hover:bg-background transition-all cursor-pointer relative overflow-hidden">
            {isUploading && (
                <div className="absolute inset-0 bg-card/80 z-20 flex flex-col items-center justify-center backdrop-blur-sm">
                    <Loader2 className="w-10 h-10 text-primary animate-spin mb-2" />
                    <p className="font-bold text-primary">{t('knowledge_base.ingest.indexing')}</p>
                </div>
            )}
            <input 
                type="file" 
                className="absolute inset-0 opacity-0 cursor-pointer z-10" 
                onChange={handleFileUpload}
                accept=".txt,.md,.json,.csv,.js,.ts,.jsx,.tsx,.py,.yml,.yaml,.xml,.html,.htm,.log,.sql,.sh"
            />
            <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
               <UploadCloud className="text-primary w-8 h-8" />
            </div>
            <h4 className="text-xl font-display font-bold mb-2">{t('knowledge_base.ingest.title')}</h4>
            <p className="text-muted-foreground text-center max-w-sm mb-6">{t('knowledge_base.ingest.desc')}</p>
            <button className="bg-foreground text-background px-6 py-2.5 rounded-lg font-semibold text-sm shadow-md hover:bg-foreground/80 transition-colors">{t('knowledge_base.ingest.button')}</button>
          </div>
        </section>

        {uploadError && <p role="alert" className="rounded-xl border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">{uploadError}</p>}

        {/* Knowledge Assets Table */}
        <section className="grid grid-cols-1 lg:grid-cols-4 gap-8">
          <div className="lg:col-span-3 bg-card rounded-xl shadow-[0_2px_10px_rgba(0,0,0,0.02)] p-8 overflow-hidden">
            <h3 className="text-2xl font-display font-bold mb-6">{t('knowledge_base.assets.title')}</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="text-muted-foreground text-xs font-bold uppercase tracking-widest border-b border-border">
                    <th className="pb-4 font-bold">{t('knowledge_base.assets.table.name')}</th>
                    <th className="pb-4 font-bold">{t('knowledge_base.assets.table.type')}</th>
                    <th className="pb-4 font-bold">{t('knowledge_base.assets.table.last_synced')}</th>
                    <th className="pb-4 font-bold text-right">{t('knowledge_base.assets.table.status')}</th>
                    <th className="pb-4 font-bold text-right">{t('common.delete')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {documents.length === 0 && !isLoading && (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-muted-foreground italic font-medium">
                        {t('knowledge_base.assets.status.empty')}
                      </td>
                    </tr>
                  )}
                  {documents.map((doc) => (
                    <tr key={doc.id} className="group hover:bg-background transition-colors cursor-default">
                      <td className="py-4 flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                           <FileText className="text-primary w-4 h-4" />
                        </div>
                        <span className="font-semibold text-sm">{doc.title}</span>
                      </td>
                      <td className="py-4 text-muted-foreground text-sm uppercase">{doc.title.split('.').pop()}</td>
                      <td className="py-4 text-muted-foreground text-sm">{new Date(doc.createdAt).toLocaleDateString()}</td>
                      <td className="py-4 text-right">
                        <Status tone={doc.status === "indexed" ? "success" : doc.status === "failed" ? "danger" : "warning"}>
                            {doc.status === 'indexed' ? t('knowledge_base.assets.status.indexed') : 
                             doc.status === 'failed' ? t('knowledge_base.assets.status.failed') : 
                             t('knowledge_base.assets.status.syncing')}
                        </Status>
                      </td>
                      <td className="py-4 text-right">
                        <button 
                          onClick={() => setDeleteTarget({ id: doc.id, title: doc.title })}
                          aria-label={t("common.delete", "Delete") + " " + doc.title}
                          className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-md transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Sidebar Insights */}
          <div className="space-y-6">
            <div className="bg-gradient-to-br from-brand-action to-primary p-6 rounded-[16px] text-white shadow-lg shadow-primary/20 relative overflow-hidden group">
               <div className="absolute -right-4 -top-4 w-24 h-24 bg-card/20 rounded-full blur-2xl group-hover:scale-150 transition-transform duration-700"></div>
              <h4 className="text-lg font-display font-bold mb-2 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-primary-foreground/80" />
                {t('knowledge_base.sidebar.insight_title')}
              </h4>
              <p className="text-sm text-white/90 leading-relaxed mb-6 font-medium">
                {documents.length > 0 
                  ? t('knowledge_base.sidebar.insight_organized')
                  : t('knowledge_base.assets.status.empty')}
              </p>
            </div>
          </div>
        </section>

      </div>
      <AsyncConfirmDialog open={deleteTarget !== null} onOpenChange={open => { if (!open) setDeleteTarget(null); }}
        title={t('ui_management.delete_document', 'Delete document')}
        description={t('ui_management.delete_document_desc', { name: deleteTarget?.title ?? '', defaultValue: 'Delete "{{name}}"? This cannot be undone.' })}
        cancelLabel={t('common.cancel', 'Cancel')} confirmLabel={t('common.delete', 'Delete')}
        errorMessage={t('ui_management.delete_failed', 'Deletion failed. Please try again.')}
        onConfirm={handleDelete} />
    </div>
  );
}
