import React, { useState, useMemo, useEffect, useId } from 'react';
import {
  CheckCircle2, Rocket, GitPullRequest, MessageSquare,
  Star, Box, Mail, Loader2, LayoutGrid, Server, Search, AppWindow
} from 'lucide-react';
import { cn } from '../lib/utils';
import { motion, AnimatePresence } from 'framer-motion';

import * as Tabs from '@radix-ui/react-tabs';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { MCPServerManager } from './MCPServerManager';
import { useInstalledSkills } from '../lib/useInstalledSkills';
import { Card } from './ui/card';
import { Input } from './ui/input';

type Category = 'all' | 'pm' | 'cicd' | 'vc' | 'communication' | 'data_science';
type SubTab = 'apps' | 'marketplace' | 'mcp';

interface SkillCard {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: string | null;
  source: string;
  version: string | null;
  author: string | null;
  license: string | null;
  isFeatured: boolean;
  isPublic: boolean;
  icon: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

const ICON_STYLE_MAP: Record<string, { bg: string; color: string }> = {
  CheckCircle2: { bg: 'bg-primary/10', color: 'text-primary' },
  Rocket: { bg: 'bg-blue-500/10', color: 'text-blue-600 dark:text-blue-400' },
  GitPullRequest: { bg: 'bg-red-500/10', color: 'text-red-500 dark:text-red-400' },
  MessageSquare: { bg: 'bg-purple-500/10', color: 'text-purple-600 dark:text-purple-400' },
  Box: { bg: 'bg-sky-500/10', color: 'text-sky-500 dark:text-sky-400' },
  Mail: { bg: 'bg-emerald-500/10', color: 'text-emerald-600 dark:text-emerald-400' },
};

const SOURCE_LABEL_KEYS: Record<string, string> = {
  'openclaw-hub': 'library.source_labels.openclaw_hub',
  'claude-code': 'library.source_labels.claude_code',
  'git': 'library.source_labels.git',
  'local': 'library.source_labels.local',
  'internal': 'library.source_labels.internal',
};

export function SkillLibrary({
  resourceClient = api,
  token,
  onMainTabChange,
  initialSkills,
  initialStats,
  skillActions,
}: {
  resourceClient?: typeof api;
  token?: string | null;
  onMainTabChange?: (tab: string) => void;
  initialSkills?: SkillCard[];
  initialStats?: { total: number; newThisWeek: number };
  skillActions?: {
    install: (id: string) => Promise<any>;
    uninstall: (id: string) => Promise<any>;
  };
}) {
  const { t } = useTranslation();
  const indicatorId = useId();
  const [activeSubTab, setActiveSubTab] = useState<SubTab>('marketplace');
  const [activeFilter, setActiveFilter] = useState<Category>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [skills, setSkills] = useState<SkillCard[]>(initialSkills ?? []);
  const [stats, setStats] = useState(initialStats ?? { total: 0, newThisWeek: 0 });
  const [loading, setLoading] = useState(initialSkills === undefined);
  const initialFetchRef = React.useRef(true);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installedIds, setInstalledIds] = useState<Set<string>>(new Set());
  const installingRef = React.useRef<string | null>(null);
  const { fetchInstalledSkills } = useInstalledSkills(resourceClient);

  useEffect(() => {
    if (activeSubTab !== 'marketplace') return;
    const isInitialFetch = initialFetchRef.current;
    // 切换筛选时先显示骨架屏
    if (!isInitialFetch) {
      setLoading(true);
    }
    initialFetchRef.current = false;

    let active = true;
    const controller = new AbortController();
    const fetchData = async () => {
      const start = Date.now();
      try {
        const useServerData = isInitialFetch && activeFilter === 'all' && initialSkills !== undefined;
        const [skillsData, statsData] = useServerData
          ? [{ data: initialSkills }, { data: initialStats }]
          : await Promise.all([
              resourceClient.get<any>(`/api/skills${activeFilter !== 'all' ? `?category=${activeFilter}` : ''}`, { signal: controller.signal }),
              resourceClient.get<any>('/api/skills/stats', { signal: controller.signal }),
            ]);
        
        if (!active) return;
        setSkills(skillsData.data || []);
        setStats(statsData.data || { total: 0, newThisWeek: 0 });

        // Fetch installation status for each skill
        const skillIds = (skillsData.data || []).map((s: SkillCard) => s.id);
        const statusResults = await Promise.all(
          skillIds.map(async (id: string) => {
            try {
              const data = await resourceClient.get<any>(`/api/skills/${id}/install/status`, { signal: controller.signal });
              return { id, installed: data.data?.installed };
            } catch {
              return { id, installed: false };
            }
          }),
        );
        const installed = new Set(statusResults.filter((r: any) => r.installed).map((r: any) => r.id));
        if (active) setInstalledIds(installed);
      } catch (err) {
        if (active) console.error('Failed to fetch skills:', err);
      } finally {
        // 保证骨架屏至少显示 300ms
        const elapsed = Date.now() - start;
        const remaining = Math.max(0, 300 - elapsed);
        await new Promise((resolve) => setTimeout(resolve, remaining));
        if (active) setLoading(false);
      }
    };
    fetchData();
    return () => { active = false; controller.abort(); };
  }, [activeFilter, token, activeSubTab, initialSkills, initialStats, resourceClient]);

  const handleInstall = async (skillId: string) => {
    if (installingRef.current) return;
    installingRef.current = skillId;
    setInstallingId(skillId);

    try {
      const data = skillActions
        ? await skillActions.install(skillId)
        : await resourceClient.post<any>(`/api/skills/${skillId}/install`);
      if (data.success) {
        setInstalledIds((prev) => new Set([...prev, skillId]));
        fetchInstalledSkills();
      }
    } catch (err) {
      console.error('Install failed:', err);
    } finally {
      installingRef.current = null;
      setInstallingId(null);
    }
  };

  const handleUninstall = async (skillId: string) => {
    if (installingRef.current) return;
    installingRef.current = skillId;
    setInstallingId(skillId);

    try {
      const data = skillActions
        ? await skillActions.uninstall(skillId)
        : await resourceClient.delete<any>(`/api/skills/${skillId}/install`);
      if (data.success) {
        setInstalledIds((prev) => {
          const next = new Set(prev);
          next.delete(skillId);
          return next;
        });
        fetchInstalledSkills();
      }
    } catch (err) {
      console.error('Uninstall failed:', err);
    } finally {
      installingRef.current = null;
      setInstallingId(null);
    }
  };

  const filters: { id: Category; label: string }[] = [
    { id: 'all', label: t('library.filters.all_skills', 'All') },
    { id: 'pm', label: t('library.filters.pm') },
    { id: 'cicd', label: t('library.filters.cicd') },
    { id: 'vc', label: t('library.filters.vc') },
    { id: 'communication', label: t('library.filters.communication') },
    { id: 'data_science', label: t('library.filters.data_science') },
  ];

  const subTabs = [
    { id: 'apps', label: t('library.common.apps', 'Apps'), icon: AppWindow },
    { id: 'marketplace', label: t('library.common.skillset'), icon: LayoutGrid },
    { id: 'mcp', label: t('library.common.mcp_servers', 'MCP Servers'), icon: Server },
  ];

  const filteredSkills = useMemo(() => {
    if (!searchQuery.trim()) return skills;
    const q = searchQuery.toLowerCase();
    return skills.filter(
      (skill) =>
        (skill.name || '').toLowerCase().includes(q) ||
        (skill.description || '').toLowerCase().includes(q)
    );
  }, [skills, searchQuery]);

  return (
    <div className="flex-1 overflow-y-auto bg-background p-10 font-sans text-foreground relative pb-32">
      <div className="max-w-[1400px] mx-auto w-full">
        <section className="mb-6">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <h2 className="text-2xl font-medium tracking-tight leading-tight text-foreground">
              {activeSubTab === 'marketplace' ? t('library.common.skillset') : activeSubTab === 'mcp' ? t('library.common.mcp_servers', 'MCP Servers') : t('library.common.apps', 'Apps')}
            </h2>
            <Tabs.Root
              value={activeSubTab}
              onValueChange={(val) => setActiveSubTab(val as SubTab)}
            >
              <Tabs.List aria-label={t('library.common.navigation', 'Library navigation')} className="flex h-10 items-stretch bg-muted rounded-2xl border border-border/50 p-1 gap-1">
                {subTabs.map((tab) => {
                  const isActive = activeSubTab === tab.id;
                  return (
                    <Tabs.Trigger
                      key={tab.id}
                      value={tab.id}
                      className={cn(
                        'relative isolate flex items-center gap-1.5 px-3 rounded-xl text-sm font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-primary',
                        isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {isActive && (
                        <motion.span
                          aria-hidden="true"
                          layoutId={indicatorId}
                          className="pointer-events-none absolute inset-0 -z-10 bg-card rounded-xl shadow-sm"
                          transition={{ duration: 0.3, ease: 'easeOut' }}
                        />
                      )}
                      <tab.icon className="size-4 shrink-0" />
                      {tab.label}
                    </Tabs.Trigger>
                  );
                })}
              </Tabs.List>
            </Tabs.Root>
          </div>
          <p className="mt-1.5 text-sm font-normal leading-relaxed text-muted-foreground">
            {activeSubTab === 'marketplace'
              ? t('library.common.skillset_desc', 'Browse, search and manage Ocean agent skills.')
              : activeSubTab === 'mcp'
                ? t('library.common.mcp_desc', 'Configure and manage MCP connectors.')
                : t('library.common.apps_desc', 'Explore intelligent applications.')}
          </p>
          {activeSubTab === 'marketplace' && (
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{t('library.stats.total_skills', { count: stats.total })}</span>
                <span>{t('library.stats.new_this_week', { count: stats.newThisWeek })}</span>
              </div>
              <div className="relative w-full min-w-0 sm:max-w-sm sm:flex-1 sm:ml-auto">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="text"
                  aria-label={t('library.common.search_skills', 'Search skills...')}
                  placeholder={t('library.common.search_skills', 'Search skills...')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-9 pl-9 pr-4 rounded-xl"
                />
              </div>
            </div>
          )}
        </section>

        {activeSubTab === 'marketplace' ? (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-2">
              {filters.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  aria-pressed={activeFilter === filter.id}
                  onClick={() => setActiveFilter(filter.id)}
                  className={cn(
                    'inline-flex h-8 items-center rounded-lg px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                    activeFilter === filter.id
                      ? 'bg-muted font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  )}
                >
                  {filter.label}
                </button>
              ))}
            </div>

            <AnimatePresence mode="wait">
              {loading ? (
                <motion.div
                  key="skeletons"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.15 }}
                  className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4"
                >
                  {Array.from({ length: 4 }).map((_, i) => (
                    <Card key={i} className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="size-9 shrink-0 rounded-lg bg-muted animate-pulse" />
                        <div className="h-4 w-1/2 rounded bg-muted animate-pulse" />
                      </div>
                      <div className="mt-3 h-3 w-full rounded bg-muted animate-pulse" />
                      <div className="mt-2 h-3 w-3/4 rounded bg-muted animate-pulse" />
                      <div className="mt-4 flex justify-between">
                        <div className="h-3 w-16 rounded bg-muted animate-pulse" />
                        <div className="h-3 w-16 rounded bg-muted animate-pulse" />
                      </div>
                    </Card>
                  ))}
                </motion.div>
              ) : (
                <motion.div key="cards" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4">
                    <AnimatePresence mode="popLayout">
                      {filteredSkills.map((card) => {
                        const iconStyle = (card.icon && ICON_STYLE_MAP[card.icon]) ? ICON_STYLE_MAP[card.icon] : { bg: 'bg-muted', color: 'text-muted-foreground' };
                        const brands = ['gitlab', 'jenkins', 'github', 'slack', 'jira', 'confluence', 'notion', 'figma', 'linear', 'trello'];
                        const matchedBrand = brands.find(brand => card.name.toLowerCase().includes(brand));
                        const isBuiltIn = card.source === 'local' || card.source === 'internal';
                        const isInstalled = installedIds.has(card.id) || isBuiltIn;
                        const openSkill = () => {
                          localStorage.setItem('ocean_active_skill_name', card.name);
                          onMainTabChange?.('skill_studio');
                        };
                        return (
                          <motion.div layout initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.2 }} key={card.id} className="min-w-0">
                            <Card onClick={openSkill} className="group h-full flex cursor-pointer flex-col p-4 transition-colors hover:border-muted-foreground/40">
                              <div className="flex min-w-0 items-center gap-3">
                                {matchedBrand ? (
                                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card">
                                    <img src={`https://cdn.simpleicons.org/${matchedBrand}`} alt="" className="size-5 opacity-90" />
                                  </div>
                                ) : (
                                  <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg text-base font-medium uppercase', iconStyle.bg, iconStyle.color)}>
                                    {card.name.charAt(0)}
                                  </div>
                                )}
                                <h3 className="min-w-0 text-base font-medium">
                                  <button type="button" title={card.name} className="block max-w-full truncate text-left rounded-sm focus-visible:outline-2 focus-visible:outline-primary" onClick={event => { event.stopPropagation(); openSkill(); }}>
                                    {card.name}
                                  </button>
                                </h3>
                              </div>
                              <p className="mt-3 min-h-[2.5rem] flex-1 text-[13px] font-normal leading-5 text-muted-foreground line-clamp-2" title={card.description ?? undefined}>{card.description}</p>
                              <div className="mt-4 flex items-center justify-between gap-2">
                                <span className="text-xs font-normal text-muted-foreground">{t(SOURCE_LABEL_KEYS[card.source] || card.source)}</span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    isInstalled ? handleUninstall(card.id) : handleInstall(card.id);
                                  }}
                                  disabled={installingId === card.id || isBuiltIn}
                                  className={cn(
                                    'inline-flex min-h-7 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                                    isInstalled
                                      ? 'text-muted-foreground enabled:hover:text-destructive enabled:hover:bg-destructive/10 disabled:cursor-default'
                                      : 'bg-muted text-foreground enabled:hover:bg-muted-foreground/15 disabled:opacity-60 disabled:cursor-not-allowed'
                                  )}
                                >
                                  {installingId === card.id ? (
                                    <>
                                      <Loader2 className="size-4 shrink-0 animate-spin" />
                                      <span>{t('library.actions.loading', 'Loading...')}</span>
                                    </>
                                  ) : isInstalled ? (
                                    <>
                                      <CheckCircle2 className="size-4 shrink-0" />
                                      <span>{t('library.actions.installed')}</span>
                                    </>
                                  ) : (
                                    <span>{t('library.common.install')}</span>
                                  )}
                                </button>
                              </div>
                            </Card>
                          </motion.div>
                        );
                      })}
                    </AnimatePresence>
                    {filteredSkills.length === 0 && (
                      <div className="col-span-full flex flex-col items-center justify-center py-16 text-muted-foreground">
                        <Search className="mb-3 size-8" />
                        <p className="text-sm">{t('library.common.no_results', 'No skills found')}</p>
                      </div>
                    )}
                  </div>
                  {activeFilter === 'all' && !searchQuery.trim() && (
                    <section className="mt-8 border-t border-border/50 pt-5">
                      <h3 className="mb-3 text-sm font-medium text-muted-foreground">{t('library.common.discover', 'Discover')}</h3>
                      <Card className="flex items-start gap-3 p-4">
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Star className="size-4" /></div>
                        <div className="min-w-0">
                          <h4 className="text-sm font-medium text-foreground">{t('library.featured.title')}</h4>
                          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{t('library.featured.desc')}</p>
                        </div>
                      </Card>
                    </section>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </>
        ) : (
          <div className="mt-4">
            <MCPServerManager token={token} hideHeader />
          </div>
        )}
      </div>
    </div>
  );
}
