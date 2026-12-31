'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { cn } from '../lib/utils';
import { Loader2 } from 'lucide-react';
import { WorkspacePageSkeleton } from './WorkspaceShellSkeleton';

interface Repo {
  id: string;
  name: string;
  url?: string | null;
  defaultBranch: string;
  provider: string;
  description?: string | null;
  _count?: { diffs: number };
  diffs?: Array<{
    id: string;
    title?: string | null;
    headRef: string;
    status: string;
    _count?: { reviews: number };
  }>;
}

interface Overview {
  repoCount: number;
  openDiffs: number;
  myPending: number;
}

interface Terminal {
  id: string;
  title: string;
  cwd?: string | null;
  status: string;
  repository?: { id: string; name: string } | null;
  _count?: { commands: number };
  commands?: Array<{ id: string; input: string; exitCode?: number | null; createdAt: string }>;
}

/**
 * Shared Code projection —— Phase 6 6c：仓库 / Diff / Review 概览。
 * 数据暂由 Gateway Code API 提供；后端归属迁移另行实施。
 */
export function CodeProjection({ token }: { token: string | null }) {
  const { t } = useTranslation();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [terminals, setTerminals] = useState<Terminal[]>([]);

  const load = async () => {
    try {
      const [ov, rp, tm] = await Promise.all([
        api.get<any>('/api/code/overview'),
        api.get<any>('/api/code/repositories'),
        api.get<any>('/api/code/terminals'),
      ]);
      setOverview(Array.isArray(ov?.data) ? ov.data : ov);
      setRepos(Array.isArray(rp?.data) ? rp.data : []);
      setTerminals(Array.isArray(tm?.data) ? tm.data : []);
      setError(false);
    } catch (err) {
      console.error('[Code] failed to load projection:', err);
      setError(true);
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  };

  useEffect(() => {
    void load(); // eslint-disable-line react-hooks/set-state-in-effect
  }, [token]);

  const decide = async (diffId: string, status: string) => {
    setDeciding(diffId);
    try {
      await api.post<any>(`/api/code/diffs/${diffId}/reviews`, { status });
      setLoading(true);

      await load();
    } catch (err) {
      console.error('[Code] review decision failed:', err);
    } finally {
      setDeciding(null);
    }
  };

  const statCard = (label: string, value: number, accent: string) => (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-2xl font-bold text-foreground">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className={cn('mt-2 h-1 w-full rounded-full', accent)} />
    </div>
  );

  if (loading && !hasLoaded) {
    return <WorkspacePageSkeleton page="code" label={t('workflows.code_view.loading')} />;
  }

  return (
    <div aria-busy={loading} className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-6">
        {loading && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('workflows.code_view.loading')}
          </p>
        )}
        <div>
          <h1 className="text-xl font-bold text-foreground">{t('workflows.code_view.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('workflows.code_view.description')}</p>
        </div>

        {error && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{t('workflows.code_view.load_error')}</div>}

        {overview && (
          <div className="grid grid-cols-3 gap-3">
            {statCard(t('workflows.code_view.repository_count'), overview.repoCount ?? 0, 'bg-status-info-tint')}
            {statCard(t('workflows.code_view.open_diff_count'), overview.openDiffs ?? 0, 'bg-status-warning-tint')}
            {statCard(t('workflows.code_view.my_pending'), overview.myPending ?? 0, 'bg-status-success-tint')}
          </div>
        )}

        <div className="space-y-3">
          {terminals.length > 0 && (
            <div className="rounded-xl border border-border bg-card p-4">
              <p className="text-sm font-semibold text-foreground">{t('workflows.code_view.terminals')}</p>
              <p className="text-xs text-muted-foreground">{t('workflows.code_view.terminal_description')}</p>
              <div className="mt-3 space-y-2">
                {terminals.map((term) => (
                  <div key={term.id} className="rounded-lg bg-muted/50 px-3 py-2">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-medium text-foreground">
                        {term.title}
                        {term.repository && <span className="ml-2 text-xs text-muted-foreground">{term.repository.name}</span>}
                      </p>
                      <p className="text-xs text-muted-foreground">{t('workflows.code_view.command_count', { count: term._count?.commands ?? 0 })}</p>
                    </div>
                    {term.commands && term.commands.length > 0 && (
                      <div className="mt-1.5 space-y-1">
                        {term.commands.map((cmd) => (
                          <div key={cmd.id} className="flex items-center gap-2 font-mono text-xs">
                            <span className={cmd.exitCode === 0 ? 'text-status-success' : 'text-status-danger'}>
                              {cmd.exitCode === 0 ? '$' : '✗'}
                            </span>
                            <span className="truncate text-foreground">{cmd.input}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
          {repos.length === 0 && !error && (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              {t('workflows.code_view.empty')}
            </div>
          )}
          {repos.map((repo) => (
            <div key={repo.id} className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold text-foreground">{repo.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {repo.provider} · {repo.defaultBranch} · {t('workflows.code_view.diff_count', { count: repo._count?.diffs ?? 0 })}
                  </p>
                </div>
                {repo.url && (
                  <a href={repo.url} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">
                    {t('workflows.code_view.open_repository')}
                  </a>
                )}
              </div>
              {repo.diffs && repo.diffs.length > 0 && (
                <div className="mt-3 space-y-2 border-t border-border pt-3">
                  <p className="text-xs font-medium text-muted-foreground">{t('workflows.code_view.open_diffs')}</p>
                  {repo.diffs.map((diff) => (
                    <div key={diff.id} className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm text-foreground">
                          {diff.title || diff.headRef}
                          <span className="ml-2 text-xs text-muted-foreground">{diff.headRef}</span>
                        </p>
                        <p className="text-xs text-muted-foreground">{t('workflows.code_view.review_count', { count: diff._count?.reviews ?? 0 })}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deciding === diff.id}
                          onClick={() => decide(diff.id, 'approved')}
                          className="rounded-md bg-status-success-action px-2.5 py-1 text-xs font-medium text-white hover:bg-status-success-action/90 disabled:opacity-50"
                        >
                          {t('workflows.code_view.approve')}
                        </button>
                        <button
                          type="button"
                          disabled={deciding === diff.id}
                          onClick={() => decide(diff.id, 'changes_requested')}
                          className="rounded-md bg-status-warning-action px-2.5 py-1 text-xs font-medium text-white hover:bg-status-warning-action/90 disabled:opacity-50"
                        >
                          {t('workflows.code_view.request_changes')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
