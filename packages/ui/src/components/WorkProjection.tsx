"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../lib/api-client";
import { cn } from "../lib/utils";
import { CodeProjection } from "./CodeProjection";
import { WorkspacePageSkeleton } from "./WorkspaceShellSkeleton";
import { Loader2 } from "lucide-react";

interface Task {
  id: string;
  title: string;
  status: "todo" | "in_progress" | "done" | "blocked";
  assigneeId?: string | null;
}

interface Project {
  id: string;
  name: string;
  description?: string | null;
  status: "active" | "paused" | "archived";
  _count?: { tasks: number };
  tasks?: Task[];
}

interface Overview {
  projectCount: number;
  inFlightTasks: number;
  myTasks: number;
}

const STATUS_STYLE: Record<string, string> = {
  todo: "bg-muted text-muted-foreground",
  in_progress: "bg-status-info-tint/10 text-status-info",
  done: "bg-status-success-tint/10 text-status-success",
  blocked: "bg-status-danger-tint/10 text-status-danger",
};

/**
 * Shared Work projection —— Phase 6 6d：项目 / 任务。
 * 挂在 Sidebar 的 Workflows 入口；数据归属 Work Space。
 */
export function WorkProjection({ token }: { token: string | null }) {
  const { t } = useTranslation();
  const [activeView, setActiveView] = useState<"tasks" | "code">("tasks");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [newProject, setNewProject] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [ov, rp] = await Promise.all([
        api.get<any>("/api/work/overview"),
        api.get<any>("/api/work/projects"),
      ]);
      setOverview(Array.isArray(ov?.data) ? ov.data : ov);
      setProjects(Array.isArray(rp?.data) ? rp.data : []);
      setError(false);
    } catch (err) {
      console.error("[Work] failed to load projection:", err);
      setError(true);
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  };

  useEffect(() => {
    void load(); // eslint-disable-line react-hooks/set-state-in-effect
  }, [token]);

  const createProject = async () => {
    if (!newProject.trim()) return;
    setBusy(true);
    try {
      await api.post<any>("/api/work/projects", { name: newProject.trim() });
      setNewProject("");
      setLoading(true);

      await load();
    } catch (err) {
      console.error("[Work] create project failed:", err);
    } finally {
      setBusy(false);
    }
  };

  const createTask = async (projectId: string, title: string) => {
    setBusy(true);
    try {
      await api.post<any>(`/api/work/projects/${projectId}/tasks`, { title });
      setLoading(true);

      await load();
    } catch (err) {
      console.error("[Work] create task failed:", err);
    } finally {
      setBusy(false);
    }
  };

  const moveTask = async (taskId: string, status: string) => {
    setBusy(true);
    try {
      await api.patch<any>(`/api/work/tasks/${taskId}`, { status });
      setLoading(true);

      await load();
    } catch (err) {
      console.error("[Work] move task failed:", err);
    } finally {
      setBusy(false);
    }
  };

  const statCard = (label: string, value: number, accent: string) => (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-2xl font-bold text-foreground">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className={cn("mt-2 h-1 w-full rounded-full", accent)} />
    </div>
  );

  if (loading && !hasLoaded) {
    return <WorkspacePageSkeleton page="workflows" label={t('workflows.loading')} />;
  }

  return (
    <div aria-busy={loading} className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-6">
        {loading && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('workflows.loading')}
          </p>
        )}
        <div className="flex items-center gap-2 border-b border-border">
          <button
            type="button"
            onClick={() => setActiveView("tasks")}
            className={cn(
              "border-b-2 px-3 py-2 text-sm font-medium",
              activeView === "tasks"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground",
            )}
          >
            {t('workflows.tasks')}
          </button>
          <button
            type="button"
            onClick={() => setActiveView("code")}
            className={cn(
              "border-b-2 px-3 py-2 text-sm font-medium",
              activeView === "code"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground",
            )}
          >
            {t('workflows.code')}
          </button>
        </div>
        {activeView === "code" ? (
          <CodeProjection token={token} />
        ) : (
          <>
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-xl font-bold text-foreground">{t('workflows.title')}</h1>
                <p className="text-sm text-muted-foreground">
                  {t('workflows.description')}
                </p>
              </div>
              <div className="flex gap-2">
                <input
                  value={newProject}
                  onChange={(e) => setNewProject(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && createProject()}
                  placeholder={t('workflows.project_placeholder')}
                  className="rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground outline-none focus:border-primary"
                />
                <button
                  type="button"
                  disabled={busy || !newProject.trim()}
                  onClick={createProject}
                  className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {t('workflows.new_project')}
                </button>
              </div>
            </div>

            {error && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {t('workflows.load_error')}
              </div>
            )}

            {overview && (
              <div className="grid grid-cols-3 gap-3">
                {statCard(t('workflows.project_count'), overview.projectCount ?? 0, "bg-status-info-tint")}
                {statCard(
                  t('workflows.in_progress_count'),
                  overview.inFlightTasks ?? 0,
                  "bg-status-warning-tint",
                )}
                {statCard(t('workflows.my_tasks'), overview.myTasks ?? 0, "bg-status-success-tint")}
              </div>
            )}

            <div className="space-y-3">
              {projects.length === 0 && !error && (
                <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                  {t('workflows.empty')}
                </div>
              )}
              {projects.map((project) => (
                <div
                  key={project.id}
                  className="rounded-xl border border-border bg-card p-4"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-semibold text-foreground">
                        {project.name}
                        <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                          {t('workflows.task_count', { count: project._count?.tasks ?? 0 })}
                        </span>
                      </p>
                      {project.description && (
                        <p className="text-xs text-muted-foreground">
                          {project.description}
                        </p>
                      )}
                    </div>
                  </div>
                  {project.tasks && project.tasks.length > 0 && (
                    <div className="mt-3 space-y-1.5 border-t border-border pt-3">
                      {project.tasks.map((task) => (
                        <div
                          key={task.id}
                          className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={cn(
                                "rounded-full px-2 py-0.5 text-xs font-medium",
                                STATUS_STYLE[task.status],
                              )}
                            >
                              {t(`workflows.status.${task.status}`)}
                            </span>
                            <span className="truncate text-sm text-foreground">
                              {task.title}
                            </span>
                          </div>
                          {task.status !== "done" && (
                            <div className="flex shrink-0 items-center gap-1.5">
                              {task.status !== "in_progress" && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    moveTask(task.id, "in_progress")
                                  }
                                  className="rounded-md bg-status-info-action px-2 py-1 text-xs font-medium text-white hover:bg-status-info-action/90 disabled:opacity-50"
                                >
                                  {t('workflows.start')}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => moveTask(task.id, "done")}
                                className="rounded-md bg-status-success-action px-2 py-1 text-xs font-medium text-white hover:bg-status-success-action/90 disabled:opacity-50"
                              >
                                {t('workflows.complete')}
                              </button>
                              {task.status === "in_progress" && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => moveTask(task.id, "blocked")}
                                  className="rounded-md bg-status-danger-action px-2 py-1 text-xs font-medium text-white hover:bg-status-danger-action/90 disabled:opacity-50"
                                >
                                  {t('workflows.block')}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <AddTaskBar
                    projectId={project.id}
                    disabled={busy}
                    onAdd={createTask}
                  />
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function AddTaskBar({
  projectId,
  disabled,
  onAdd,
}: {
  projectId: string;
  disabled: boolean;
  onAdd: (projectId: string, title: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const submit = () => {
    if (!title.trim()) return;
    onAdd(projectId, title.trim()).then(() => setTitle(""));
  };
  return (
    <div className="mt-2 flex gap-2">
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && submit()}
        placeholder={t('workflows.task_placeholder')}
        className="flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground outline-none focus:border-primary"
      />
      <button
        type="button"
        disabled={disabled || !title.trim()}
        onClick={submit}
        className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
      >
        {t('workflows.add')}
      </button>
    </div>
  );
}
