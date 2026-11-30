import React, { useState, useMemo, useEffect } from 'react';
import {
  CheckCircle2, Rocket, GitPullRequest, MessageSquare,
  Star, Box, Mail, Loader2, Sparkles, LayoutGrid, Server, Search, AppWindow
} from 'lucide-react';
import { cn } from '../lib/utils';
import { motion, AnimatePresence } from 'framer-motion';

import * as Tabs from '@radix-ui/react-tabs';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { MCPServerManager } from './MCPServerManager';
import { useInstalledSkills } from '../lib/useInstalledSkills';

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

const ICON_MAP: Record<string, React.ReactNode> = {
  CheckCircle2: <CheckCircle2 className="w-6 h-6" />,
  Rocket: <Rocket className="w-6 h-6" />,
  GitPullRequest: <GitPullRequest className="w-6 h-6" />,
  MessageSquare: <MessageSquare className="w-6 h-6" />,
  Box: <Box className="w-6 h-6" />,
  Mail: <Mail className="w-6 h-6" />,
};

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
    { id: 'all', label: t('library.filters.all') },
    { id: 'pm', label: t('library.filters.pm') },
    { id: 'cicd', label: t('library.filters.cicd') },
    { id: 'vc', label: t('library.filters.vc') },
    { id: 'communication', label: t('library.filters.communication') },
    { id: 'data_science', label: t('library.filters.data_science') },
  ];

  const subTabs = [
    { id: 'apps', label: 'Apps', icon: AppWindow },
    { id: 'marketplace', label: t('library.common.skillset'), icon: LayoutGrid },
    { id: 'mcp', label: 'MCP Servers', icon: Server },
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
        
        {/* Hero Section */}
        <section className="mb-12 flex flex-col md:flex-row md:items-start justify-between gap-6">
          <div>
            <div className="flex items-center gap-4 mb-3">
              <h2 className="font-display text-4xl font-extrabold tracking-tight text-foreground">
                {activeSubTab === 'marketplace' ? '技能集' : activeSubTab === 'mcp' ? 'MCP Servers' : 'Apps'}
              </h2>
            </div>
            <p className="text-muted-foreground max-w-xl text-[17px] leading-relaxed">
              {activeSubTab === 'marketplace' 
                ? '通过专为您的企业生态系统定制的代理技能，扩展 Ocean 的智能工作流。' 
                : activeSubTab === 'mcp'
                ? '配置并管理模型上下文协议 (MCP) 连接器，无缝接入外部工具与数据源。'
                : '整合 Skills、MCP 和 Plugins，构建解决特定业务场景的智能应用。'}
            </p>
          </div>

          <div className="flex flex-col items-end gap-6">
            {/* Tab Switcher at top right (Segmented Control via Radix Tabs) */}
            <Tabs.Root 
              value={activeSubTab} 
              onValueChange={(val) => setActiveSubTab(val as SubTab)}
            >
              <Tabs.List className="flex bg-[#f5f5f5] dark:bg-neutral-800/50 p-1 rounded-xl gap-1">
                {subTabs.map((tab) => {
                  const isActive = activeSubTab === tab.id;
                  return (
                    <Tabs.Trigger
                      key={tab.id}
                      value={tab.id}
                      className={cn(
                        "relative flex items-center gap-2 px-4 py-1.5 rounded-lg text-[15px] font-medium transition-colors duration-200 z-10",
                        isActive ? "text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5"
                      )}
                    >
                      {isActive && (
                        <motion.div
                          layoutId="segmented-control-indicator"
                          className="absolute inset-0 bg-white dark:bg-background shadow-sm ring-1 ring-black/5 dark:ring-white/10 rounded-lg -z-10"
                          transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                        />
                      )}
                      <tab.icon className="w-[18px] h-[18px]" />
                      {tab.label}
                    </Tabs.Trigger>
                  );
                })}
              </Tabs.List>
            </Tabs.Root>

            {/* Search and Stats at bottom right */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="relative w-full sm:w-56 shrink-0">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <Search className="h-4 w-4 text-muted-foreground/80" />
                </div>
                <input
                  type="text"
                  placeholder={
                    activeSubTab === 'marketplace' 
                      ? '搜索技能...' 
                      : activeSubTab === 'mcp' 
                      ? '搜索 MCP 连接器...' 
                      : '搜索智能应用...'
                  }
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-4 py-1.5 bg-card border border-border rounded-full text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary/30 transition-all text-foreground"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="bg-primary/10 text-primary px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap">
                  {activeSubTab === 'marketplace' 
                    ? t('library.stats.total_skills', { count: stats.total, defaultValue: `共 ${stats.total} 个技能` })
                    : activeSubTab === 'mcp'
                    ? `共 0 个连接器`
                    : `共 0 个应用`}
                </span>
                <span className="bg-muted text-muted-foreground px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap">
                  {activeSubTab === 'marketplace' 
                    ? t('library.stats.new_this_week', { count: stats.newThisWeek, defaultValue: `本周新增 ${stats.newThisWeek} 个` })
                    : `本周新增 0 个`}
                </span>
              </div>
            </div>
          </div>
        </section>

        {activeSubTab === 'marketplace' ? (
          <>
            {/* Filters Bar */}
            <div className="flex flex-wrap items-center gap-3 mb-10 overflow-x-auto pb-2">
              {filters.map((filter) => (
                <button
                  key={filter.id}
                  onClick={() => setActiveFilter(filter.id)}
                  className={cn(
                    "px-5 py-2 rounded-full text-sm font-bold transition-all duration-200",
                    activeFilter === filter.id 
                      ? "bg-primary text-white shadow-md transform scale-105" 
                      : "bg-muted hover:bg-muted-foreground/10 text-muted-foreground"
                  )}
                >
                  {filter.label}
                </button>
              ))}
            </div>

            {/* Bento Grid Marketplace */}
            <AnimatePresence mode="wait">
              {loading ? (
                <motion.div
                  key="skeletons"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.15 }}
                  className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6"
                >
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="p-6 rounded-2xl bg-muted">
                      <div className="w-12 h-12 rounded-xl bg-border mb-6 animate-pulse" />
                      <div className="h-4 bg-border rounded w-3/4 mb-2 animate-pulse" />
                      <div className="h-3 bg-border rounded w-full mb-6 animate-pulse" />
                      <div className="flex justify-between mt-4">
                        <div className="h-3 bg-border rounded w-20 animate-pulse" />
                        <div className="h-6 bg-border rounded w-16 animate-pulse" />
                      </div>
                    </div>
                  ))}
                </motion.div>
              ) : (
                <div key="cards" className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6">
                  <AnimatePresence mode="popLayout">
                    {filteredSkills.map((card) => {
                      const iconEl = (card.icon && ICON_MAP[card.icon]) ? ICON_MAP[card.icon] : <Star className="w-6 h-6" />;
                      const iconStyle = (card.icon && ICON_STYLE_MAP[card.icon]) ? ICON_STYLE_MAP[card.icon] : { bg: 'bg-gray-50', color: 'text-gray-500' };
                      return (
                        <motion.div
                          layout
                          initial={{ opacity: 0, scale: 0.9 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.9 }}
                          transition={{ duration: 0.2 }}
                          key={card.id}
                          onClick={() => {
                            localStorage.setItem('ocean_active_skill_name', card.name);
                            onMainTabChange?.('skill_studio');
                          }}
                          className="group card-floating p-6 flex flex-col hover:shadow-2xl hover:shadow-[#EC5B14]/5 transition-all cursor-pointer"
                        >
                          {(() => {
                            const lowerName = card.name.toLowerCase();
                            const brands = ['gitlab', 'jenkins', 'github', 'slack', 'jira', 'confluence', 'notion', 'figma', 'linear', 'trello'];
                            const matchedBrand = brands.find(b => lowerName.includes(b));
                            
                            if (matchedBrand) {
                              return (
                                <div className="w-12 h-12 rounded-xl flex items-center justify-center mb-6 bg-white dark:bg-[#2A2A2A] border border-black/5 dark:border-white/5">
                                  <img src={`https://cdn.simpleicons.org/${matchedBrand}`} alt={matchedBrand} className="w-6 h-6 opacity-90" />
                                </div>
                              );
                            }
                            return (
                              <div className={cn("w-12 h-12 rounded-xl flex items-center justify-center mb-6 text-xl font-display font-bold uppercase", iconStyle.bg, iconStyle.color)}>
                                {card.name.charAt(0)}
                              </div>
                            );
                          })()}
                          <div className="flex-grow pt-2">
                            <h3 className="font-display font-bold text-lg mb-2 group-hover:text-primary transition-colors">{card.name}</h3>
                            <p className="text-[13px] text-muted-foreground leading-relaxed mb-6 font-medium line-clamp-3">
                              {card.description}
                            </p>
                          </div>
                          <div className="flex items-center justify-between mt-4">
                            <span className="text-[10px] font-bold uppercase tracking-widest text-[#a8a19c]">
                              {t(SOURCE_LABEL_KEYS[card.source] || card.source)}
                            </span>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                const isInstalled = installedIds.has(card.id) || card.source === 'local' || card.source === 'internal';
                                isInstalled ? handleUninstall(card.id) : handleInstall(card.id);
                              }}
                              disabled={installingId === card.id || card.source === 'local' || card.source === 'internal'}
                              className={cn(
                                "flex items-center justify-center gap-1.5 px-4 py-1.5 rounded-lg transition-all text-xs font-bold",
                                "w-28",
                                (installedIds.has(card.id) || card.source === 'local' || card.source === 'internal')
                                  ? "text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-not-allowed opacity-60"
                                  : "bg-primary/10 text-primary hover:bg-primary/20 dark:bg-primary/20 dark:hover:bg-primary/30 disabled:opacity-60 disabled:cursor-not-allowed"
                              )}
                            >
                              {installingId === card.id ? (
                                <>
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  <span>Loading</span>
                                </>
                              ) : (installedIds.has(card.id) || card.source === 'local' || card.source === 'internal') ? (
                                <>
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>{t('library.actions.installed')}</span>
                                </>
                              ) : (
                                <span>{t('library.common.install')}</span>
                              )}
                            </button>
                          </div>
                        </motion.div>
                      );
                    })}

                    {/* Featured Slot */}
                    {activeFilter === 'all' && !searchQuery.trim() && (
                      <motion.div
                        key="featured-slot"
                        layout
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="md:col-span-2 bg-[#2E2825] p-8 rounded-[24px] flex flex-col md:flex-row gap-8 items-center overflow-hidden relative shadow-2xl"
                      >
                        <div className="absolute -right-20 -bottom-20 w-80 h-80 bg-primary opacity-[0.15] blur-[80px] rounded-full pointer-events-none"></div>
                        <div className="relative z-10 flex-1">
                          <div className="inline-flex items-center gap-1.5 bg-primary/20 text-[#ffb599] px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest mb-5">
                            <Star className="w-3.5 h-3.5 fill-current" />
                            {t('library.featured.badge')}
                          </div>
                          <h3 className="font-display font-bold text-2xl text-white mb-3">{t('library.featured.title')}</h3>
                          <p className="text-[#D3CDC9] text-[14px] leading-relaxed mb-8">
                            {t('library.featured.desc')}
                          </p>
                          <button className="btn-kinetic px-6 py-2.5 rounded-xl text-sm font-bold hover:brightness-110 focus:outline-none">
                            {t('library.featured.button')}
                          </button>
                        </div>
                        <div className="w-full md:w-56 h-56 rounded-2xl overflow-hidden shadow-2xl relative z-10 shrink-0 bg-gradient-to-br from-[#403733] to-[#1C1B1B] border border-white/5 flex items-center justify-center">
                           <motion.div 
                             animate={{ rotate: 360 }}
                             transition={{ duration: 60, repeat: Infinity, ease: "linear" }}
                             className="absolute inset-0 opacity-30"
                             style={{ background: 'conic-gradient(from 0deg, transparent 0 340deg, #EC5B14 360deg)' }}
                           />
                           <div className="absolute inset-1 rounded-[14px] bg-[#2E2825] flex items-center justify-center p-4">
                              <div className="relative w-full h-full">
                                 <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-primary blur-sm opacity-50"></div>
                                 <Star className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 text-[#ffb599] z-10" />
                                 <div className="absolute top-4 left-4 w-3 h-3 rounded-full bg-blue-400"></div>
                                 <div className="absolute bottom-4 right-4 w-4 h-4 rounded-full bg-purple-400"></div>
                                 <div className="absolute top-6 right-8 w-2 h-2 rounded-full bg-green-400"></div>
                                 <svg className="absolute inset-0 w-full h-full opacity-20" viewBox="0 0 100 100">
                                    <line x1="20" y1="20" x2="50" y2="50" stroke="white" strokeWidth="1" />
                                    <line x1="80" y1="80" x2="50" y2="50" stroke="white" strokeWidth="1" />
                                    <line x1="70" y1="20" x2="50" y2="50" stroke="white" strokeWidth="1" />
                                 </svg>
                              </div>
                           </div>
                        </div>
                      </motion.div>
                    )}
                    {/* Empty State */}
                    {!loading && filteredSkills.length === 0 && (
                      <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        className="col-span-full flex flex-col items-center justify-center py-20 text-muted-foreground/80"
                      >
                        <Search className="w-12 h-12 mb-4 opacity-20" />
                        <p className="text-lg font-medium">{t('library.common.no_results') || 'No extensions found'}</p>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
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
