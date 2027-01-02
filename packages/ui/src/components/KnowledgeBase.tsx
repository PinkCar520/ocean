import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  ArrowLeft, ArrowUp, Brain, ChevronRight, FileText, Loader2,
  MoreHorizontal, Pencil, Pin, Plus, Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { queuePendingPrompt } from '../lib/notification-reliability';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { AsyncConfirmDialog } from './ui/async-confirm-dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from './ui/dialog';
import { WorkspacePageSkeleton } from './WorkspaceShellSkeleton';

interface KnowledgeBaseProps {
  projectId: string;
  onBack: () => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenMemory?: () => void;
  initialProject?: any;
  initialDocuments?: any[];
  initialStats?: any;
}

export function KnowledgeBase({
  projectId, onBack, onOpenSession, onOpenMemory,
  initialProject, initialDocuments,
}: KnowledgeBaseProps) {
  const { t } = useTranslation();
  const { setActiveProjectId } = useWorkspace();
  const [project, setProject] = useState<any>(initialProject ?? null);
  const [documents, setDocuments] = useState<any[]>(initialDocuments ?? []);
  const [sessions, setSessions] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(initialProject === undefined);
  const [loadError, setLoadError] = useState(false);
  const [composer, setComposer] = useState('');
  const [sending, setSending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editGoal, setEditGoal] = useState('');
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState('');
  const [deleteProjectOpen, setDeleteProjectOpen] = useState(false);
  const [deleteDoc, setDeleteDoc] = useState<any>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    setLoadError(false);
    try {
      const [projectRes, docsRes, sessionsRes] = await Promise.all([
        api.get<any>(`/api/knowledge-projects/${projectId}`),
        api.get<any>(`/api/rag/documents?projectId=${projectId}`),
        api.get<any>(`/api/knowledge-projects/${projectId}/sessions`),
      ]);
      if (!projectRes.success || !projectRes.data) {
        throw new Error('project missing');
      }
      setProject(projectRes.data);
      setDocuments(docsRes.success ? docsRes.data : []);
      setSessions(sessionsRes.success ? sessionsRes.data : []);
    } catch {
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void fetchData(); }, [fetchData]);

  const patchProject = async (patch: Record<string, unknown>) => {
    const res = await api.patch<any>(
      `/api/knowledge-projects/${projectId}`, patch);
    if (!res?.success) throw new Error('patch failed');
    setProject(res.data);
    return res.data;
  };

  const startSession = async () => {
    const text = composer.trim();
    if (!text || sending) return;
    setSending(true);
    setActionError(null);
    try {
      const res = await api.post<any>('/api/sessions', {
        channel: 'web', title: text.slice(0, 80),
        spaceId: 'work', projectId,
      });
      const id = res?.data?.id;
      if (!res?.success || !id) throw new Error('session create failed');
      queuePendingPrompt(text, id);
      setComposer('');
      onOpenSession?.(id);
    } catch {
      setActionError(t('projects.create_modal.create_failed'));
    } finally {
      setSending(false);
    }
  };

  const upload = async (file: File) => {
    setUploading(true);
    setActionError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('projectId', projectId);
      const res = await api.post<any>('/api/upload/rag', formData);
      if (!res?.success) throw new Error('upload failed');
      await fetchData();
    } catch {
      setActionError(t('projects.create_modal.create_failed'));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  if (!project && isLoading) {
    return <WorkspacePageSkeleton page="project_detail" label={t('app_status.loading')} />;
  }
  if (!project) {
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 bg-background p-8 text-center">
        <p className="text-sm text-muted-foreground">{t('projects.page.load_failed')}</p>
        <Button variant="outline" onClick={() => void fetchData()}>
          {t('projects.page.retry')}
        </Button>
      </div>
    );
  }

  return (
    <div aria-busy={isLoading} className="flex-1 overflow-y-auto bg-background font-sans text-foreground">
      <div className="mx-auto w-full max-w-6xl px-6 py-8 sm:px-10">
        <nav className="flex items-center gap-1 text-sm text-muted-foreground">
          <button type="button" className="flex items-center gap-1 hover:text-foreground"
            onClick={() => { setActiveProjectId(null); onBack(); }}>
            <ArrowLeft className="size-4" />
            {t('projects.page.breadcrumb')}
          </button>
          <ChevronRight className="size-4" />
          <span className="truncate text-foreground">{project.name}</span>
        </nav>

        <header className="mt-4 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-3xl font-bold tracking-tight">{project.name}</h2>
            {project.description && (
              <p className="mt-1 text-muted-foreground">{project.description}</p>
            )}
            {project.folderPath && (
              <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                {project.folderPath}
              </p>
            )}
          </div>
          <button type="button"
            aria-label={project.pinned ? t('projects.page.unpin') : t('projects.page.pin')}
            title={project.pinned ? t('projects.page.unpin') : t('projects.page.pin')}
            onClick={() => void patchProject({ pinned: !project.pinned })
              .catch(() => setActionError(t('projects.create_modal.create_failed')))}
            className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground">
            <Pin className={project.pinned ? 'size-5 fill-current' : 'size-5'} />
          </button>
          <div className="relative">
            <button type="button" aria-label={t('projects.page.more')}
              onClick={() => setMenuOpen(!menuOpen)}
              className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground">
              <MoreHorizontal className="size-5" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 z-20 mt-1 w-48 rounded-xl border border-border bg-popover p-1 shadow-lg">
                <button type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted"
                  onClick={() => {
                    setMenuOpen(false);
                    setEditName(project.name);
                    setEditGoal(project.description ?? '');
                    setEditOpen(true);
                  }}>
                  <Pencil className="size-4" />{t('projects.page.edit_details')}
                </button>
                <button type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-destructive hover:bg-muted"
                  onClick={() => { setMenuOpen(false); setDeleteProjectOpen(true); }}>
                  <Trash2 className="size-4" />{t('projects.page.delete')}
                </button>
              </div>
            )}
          </div>
        </header>

        {loadError && (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {t('projects.page.load_failed')}
          </p>
        )}
        {actionError && (
          <p role="alert" className="mt-4 text-sm text-destructive">{actionError}</p>
        )}

        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          <main className="min-w-0">
            <div className="rounded-2xl border border-border bg-card p-3 shadow-sm">
              <textarea
                value={composer}
                onChange={(e) => setComposer(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void startSession();
                  }
                }}
                placeholder={t('projects.page.composer_placeholder')}
                rows={3}
                className="w-full resize-none bg-transparent px-2 py-1 text-sm outline-none"
              />
              <div className="flex justify-end">
                <button type="button" disabled={!composer.trim() || sending}
                  aria-label={t('projects.page.send')}
                  onClick={() => void startSession()}
                  className="flex size-8 items-center justify-center rounded-full bg-foreground text-background disabled:opacity-40">
                  {sending
                    ? <Loader2 className="size-4 animate-spin" />
                    : <ArrowUp className="size-4" />}
                </button>
              </div>
            </div>

            <h3 className="mb-3 mt-10 text-base font-semibold">
              {t('projects.page.recent')}
            </h3>
            {sessions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('projects.page.recent_empty')}
              </p>
            ) : (
              <ul className="divide-y divide-border/60">
                {sessions.map((session) => (
                  <li key={session.id}>
                    <button type="button" onClick={() => onOpenSession?.(session.id)}
                      className="flex w-full items-center gap-3 py-3 text-left hover:bg-muted/40">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">
                        {session.title}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {new Date(session.updatedAt).toLocaleDateString()}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </main>

          <aside className="space-y-4">
            <section className="rounded-2xl border border-border/60 bg-card p-4">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold">{t('projects.page.instructions')}</h3>
                <button type="button" aria-label={t('projects.page.instructions_edit')}
                  onClick={() => {
                    setInstructionsDraft(project.instructions ?? '');
                    setInstructionsOpen(true);
                  }}
                  className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                  {project.instructions
                    ? <Pencil className="size-4" /> : <Plus className="size-4" />}
                </button>
              </div>
              <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">
                {project.instructions || t('projects.page.instructions_empty')}
              </p>
              {!project.instructions && (
                <button type="button"
                  onClick={() => { setInstructionsDraft(''); setInstructionsOpen(true); }}
                  className="mt-3 text-sm font-medium underline">
                  {t('projects.page.instructions_add')}
                </button>
              )}
            </section>

            <section className="rounded-2xl border border-border/60 bg-card p-4">
              <h3 className="flex items-center gap-2 font-semibold">
                <Brain className="size-4" />{t('projects.page.memory')}
              </h3>
              <p className="mt-2 text-sm text-muted-foreground">
                {t('projects.page.memory_desc')}
              </p>
              {onOpenMemory && (
                <button type="button" onClick={onOpenMemory}
                  className="mt-3 text-sm font-medium underline">
                  {t('projects.page.memory_view')}
                </button>
              )}
            </section>

            <section className="rounded-2xl border border-border/60 bg-card p-4">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold">{t('projects.page.context')}</h3>
                <button type="button" disabled={uploading}
                  aria-label={t('projects.page.context_add')}
                  onClick={() => fileRef.current?.click()}
                  className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40">
                  {uploading
                    ? <Loader2 className="size-4 animate-spin" />
                    : <Plus className="size-4" />}
                </button>
                <input ref={fileRef} type="file" className="hidden"
                  accept=".txt,.md,.json,.csv,.js,.ts,.jsx,.tsx,.py,.yml,.yaml,.xml,.html,.htm,.log,.sql,.sh"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void upload(file);
                  }} />
              </div>
              {documents.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  {t('projects.page.context_empty')}
                </p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {documents.map((doc) => (
                    <li key={doc.id} className="group flex items-center gap-2 py-1">
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-sm">{doc.title}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{doc.status}</span>
                      <button type="button"
                        aria-label={`${t('projects.page.context_delete')} ${doc.title}`}
                        onClick={() => setDeleteDoc(doc)}
                        className="rounded p-1 text-muted-foreground opacity-0 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100">
                        <Trash2 className="size-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>
      </div>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
          <DialogHeader className="text-left">
            <DialogTitle>{t('projects.page.edit_details')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="project-edit-name" className="text-sm font-medium">
                {t('projects.page.name_label')}
              </label>
              <Input id="project-edit-name" value={editName}
                onChange={(e) => setEditName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label htmlFor="project-edit-goal" className="text-sm font-medium">
                {t('projects.page.goal_label')}
              </label>
              <textarea id="project-edit-goal" value={editGoal} rows={3}
                onChange={(e) => setEditGoal(e.target.value)}
                className="w-full rounded-xl border border-border bg-transparent px-3 py-2 text-sm outline-none" />
            </div>
          </div>
          <DialogFooter className="flex-row justify-end gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={() => setEditOpen(false)}>
              {t('projects.page.cancel')}
            </Button>
            <Button type="button" disabled={!editName.trim()}
              onClick={() => void patchProject({
                name: editName.trim(), description: editGoal.trim() || null,
              }).then(() => setEditOpen(false))
                .catch(() => setActionError(t('projects.create_modal.create_failed')))}>
              {t('projects.page.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={instructionsOpen} onOpenChange={setInstructionsOpen}>
        <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
          <DialogHeader className="text-left">
            <DialogTitle>{t('projects.page.instructions_edit')}</DialogTitle>
          </DialogHeader>
          <textarea value={instructionsDraft} rows={6}
            aria-label={t('projects.page.instructions')}
            placeholder={t('projects.page.instructions_placeholder')}
            onChange={(e) => setInstructionsDraft(e.target.value)}
            className="w-full rounded-xl border border-border bg-transparent px-3 py-2 text-sm outline-none" />
          <DialogFooter className="flex-row justify-end gap-2 sm:space-x-0">
            <Button type="button" variant="outline"
              onClick={() => setInstructionsOpen(false)}>
              {t('projects.page.cancel')}
            </Button>
            <Button type="button"
              onClick={() => void patchProject({
                instructions: instructionsDraft.trim() || null,
              }).then(() => setInstructionsOpen(false))
                .catch(() => setActionError(t('projects.create_modal.create_failed')))}>
              {t('projects.page.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AsyncConfirmDialog open={deleteProjectOpen}
        onOpenChange={setDeleteProjectOpen}
        title={t('projects.page.delete')}
        description={t('projects.page.delete_confirm', { name: project.name })}
        cancelLabel={t('projects.page.cancel')}
        confirmLabel={t('projects.page.delete')}
        errorMessage={t('projects.create_modal.create_failed')}
        onConfirm={async () => {
          const res = await api.delete<any>(
            `/api/knowledge-projects/${projectId}`);
          if (res?.success === false) throw new Error('delete failed');
          setActiveProjectId(null);
          onBack();
        }} />
      <AsyncConfirmDialog open={deleteDoc !== null}
        onOpenChange={(open) => { if (!open) setDeleteDoc(null); }}
        title={t('projects.page.context_delete')}
        description={deleteDoc?.title ?? ''}
        cancelLabel={t('projects.page.cancel')}
        confirmLabel={t('projects.page.context_delete')}
        errorMessage={t('projects.create_modal.create_failed')}
        onConfirm={async () => {
          const res = await api.delete<any>(
            `/api/rag/documents/${deleteDoc.id}`);
          if (res?.success === false) throw new Error('delete failed');
          await fetchData();
        }} />
    </div>
  );
}
