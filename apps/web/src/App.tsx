"use client";

import { TooltipProvider } from "@ocean/ui/components/ui/tooltip";
import { resolvePreferredLanguage } from '@ocean/ui/lib/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import {
  Sparkles,
  Cloud,
  Cpu,
  Menu,
} from 'lucide-react'
import { ChatSession, useIdentityChatHost, selectIdentityBootstrap, redirectUnauthorized } from '@ocean/ui/chat';
import { useTranslation } from 'react-i18next';
import { Sidebar } from '@ocean/ui/components/Sidebar';
import { Toaster } from '@ocean/ui/components/GlobalToast';
import { useConversations } from '@ocean/ui/lib/useConversations';
import { cn } from '@ocean/ui/lib/utils';
import { api } from '@ocean/ui/lib/api-client';
import { logout } from './app/actions/auth';
import { createSession, deleteSession, renameSession } from './app/actions/sessions';
import { createProject, deleteProject } from './app/actions/projects';
import { installSkill, uninstallSkill } from './app/actions/skills';

import { WorkspaceProvider, useWorkspace } from '@ocean/ui/contexts/WorkspaceContext';
import type { SpaceOption } from './components/SpaceSwitcher';
import { WorkProjection } from './components/WorkProjection';
import { ApprovalPanel } from './components/ApprovalPanel';


const MODEL_ICONS: Record<string, any> = { Sparkles, Cloud, Cpu, Zap: Sparkles };
const WEB_SESSION_ACTIONS = { create: createSession, rename: renameSession, delete: deleteSession };
const WEB_PROJECT_ACTIONS = { create: createProject, delete: deleteProject };
const WEB_SKILL_ACTIONS = { install: installSkill, uninstall: uninstallSkill };

const AllChatsManager = dynamic(() => import('@ocean/ui/components/AllChatsManager').then(module => module.AllChatsManager));
const KnowledgeBase = dynamic(() => import('@ocean/ui/components/KnowledgeBase').then(module => module.KnowledgeBase));
const Projects = dynamic(() => import('@ocean/ui/components/Projects').then(module => module.Projects));
const SkillLibrary = dynamic(() => import('@ocean/ui/components/SkillLibrary').then(module => module.SkillLibrary));
const SkillManager = dynamic(() => import('@ocean/ui/components/SkillManager').then(module => module.SkillManager));
const UIGallery = dynamic(() => import('@ocean/ui/components/UIGallery').then(module => module.UIGallery));
const SettingsDialog = dynamic(() => import('@ocean/ui/components/Settings/SettingsDialog').then(module => module.SettingsDialog));
const SettingsModal = dynamic(() => import('@ocean/ui/components/SettingsModal').then(module => module.SettingsModal));
const UpgradeModal = dynamic(() => import('@ocean/ui/components/UpgradeModal').then(module => module.UpgradeModal));

function formatModels(models: any[]) {
  return models.map((model: any) => ({
    ...model,
    icon: MODEL_ICONS[model.icon] || Sparkles,
  }));
}

interface AppProps {
  sessionId?: string;
  initialAuthenticated?: boolean;
  initialUser?: Record<string, unknown> | null;
  initialConversations?: any[];
  initialMessages?: any[];
  initialModels?: any[];
  initialProjects?: any[];
  initialSkills?: any[];
  initialSkillStats?: any;
  initialTab?: string;
  initialActiveProject?: any;
  initialKnowledgeDocuments?: any[];
  initialKnowledgeStats?: any;
  initialPermissionMode?: string;
  readOnlyConversation?: React.ReactNode;
}

const resolveWebApiInput = (input: RequestInfo | URL) => input;

function AppContent({
  sessionId: sessionIdFromUrl,
  initialAuthenticated = false,
  initialUser = null,
  initialConversations = [],
  initialMessages = [],
  initialModels = [],
  initialProjects = [],
  initialSkills = [],
  initialSkillStats = {},
  initialTab,
  initialActiveProject = null,
  initialKnowledgeDocuments,
  initialKnowledgeStats,
  initialPermissionMode = 'acceptEdits',
  readOnlyConversation,
}: AppProps) {

  // ── Global Authentication & Identity State ──
  const token = initialAuthenticated ? 'cookie' : null;
  const [user, setUser] = useState<any>(initialUser);
  const identity = user?.id ?? user?.workId ?? null;
  const bootstrapIdentity = initialUser?.id ?? initialUser?.workId ?? null;
  const webChatHost = useIdentityChatHost(token ? identity : null, null, resolveWebApiInput, redirectUnauthorized);

  return (
    <TooltipProvider delayDuration={0}>
      <WorkspaceProvider key={String(identity)} token={token} initialActiveProject={selectIdentityBootstrap(identity, bootstrapIdentity, initialActiveProject) ?? null} client={webChatHost.transport.api}>
        <AppInternal
          webChatHost={webChatHost}
          token={token}
          user={user}
          setUser={setUser}
          sessionIdFromUrl={sessionIdFromUrl}
          initialConversations={selectIdentityBootstrap(identity, bootstrapIdentity, initialConversations) ?? []}
          initialMessages={selectIdentityBootstrap(identity, bootstrapIdentity, initialMessages) ?? []}
          isServerBootstrapped={initialAuthenticated && identity === bootstrapIdentity}
          initialModels={initialModels}
          initialProjects={selectIdentityBootstrap(identity, bootstrapIdentity, initialProjects)}
          initialSkills={selectIdentityBootstrap(identity, bootstrapIdentity, initialSkills) ?? []}
          initialSkillStats={selectIdentityBootstrap(identity, bootstrapIdentity, initialSkillStats) ?? {}}
          initialTab={initialTab}
          initialActiveProject={selectIdentityBootstrap(identity, bootstrapIdentity, initialActiveProject)}
          initialKnowledgeDocuments={selectIdentityBootstrap(identity, bootstrapIdentity, initialKnowledgeDocuments)}
          initialKnowledgeStats={selectIdentityBootstrap(identity, bootstrapIdentity, initialKnowledgeStats)}
          initialPermissionMode={initialPermissionMode}
          readOnlyConversation={selectIdentityBootstrap(identity, bootstrapIdentity, readOnlyConversation)}
        />
      </WorkspaceProvider>
    </TooltipProvider>
  );
}

function AppInternal({
  webChatHost,
  token,
  user,
  setUser,
  sessionIdFromUrl,
  initialConversations,
  initialMessages,
  isServerBootstrapped,
  initialModels,
  initialProjects,
  initialSkills,
  initialSkillStats,
  initialTab,
  initialActiveProject,
  initialKnowledgeDocuments,
  initialKnowledgeStats,
  initialPermissionMode,
  readOnlyConversation,
}: any) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const routeSessionId = pathname.match(/^\/app\/chat\/([^/]+)$/)?.[1];
  const routeProjectId = pathname.match(/^\/app\/projects\/([^/]+)$/)?.[1];
  const activeSessionId = sessionIdFromUrl ?? routeSessionId;
  const activeTab = initialTab ?? (
    pathname.startsWith('/app/chats') ? 'all_chats'
      : pathname.startsWith('/app/skills/studio') ? 'skill_studio'
        : pathname.startsWith('/app/skills') ? 'library'
          : pathname.startsWith('/app/projects') ? 'projects'
            : pathname.startsWith('/app/workflows') ? 'workflows'
              : 'chat'
  );
  const navigationStateKey = `ocean_navigation_state:${pathname}`;
  const [navigationState, setNavigationState] = useState<unknown>(undefined);
  useEffect(() => {
    const value = sessionStorage.getItem(navigationStateKey);
    if (!value) return;
    try { setNavigationState(JSON.parse(value)); } catch { setNavigationState(undefined); }
  }, [navigationStateKey]);
  const navigate = useCallback((path: string, options?: { replace?: boolean; state?: unknown }) => {
    const nextPath = path === '/chat' || path.startsWith('/chat/')
      ? `/app${path}`
      : path;
    if (options?.state !== undefined) {
      sessionStorage.setItem(`ocean_navigation_state:${nextPath}`, JSON.stringify(options.state));
    }
    setNavigationState(options?.state);
    if (options?.replace) router.replace(nextPath);
    else router.push(nextPath);
  }, [router]);
  const navigation = useMemo(() => ({
    navigate,
    pathname,
    state: navigationState,
    key: `${pathname}:${activeSessionId ?? 'new'}`,
    clearState: () => {
      sessionStorage.removeItem(navigationStateKey);
      setNavigationState(undefined);
    },
  }), [navigate, navigationState, navigationStateKey, pathname, activeSessionId]);
  const { activeProject, setActiveProjectId } = useWorkspace();

  useEffect(() => {
    if (routeProjectId) setActiveProjectId(routeProjectId);
  }, [routeProjectId, setActiveProjectId]);

  const handleMainTabChange = useCallback((tab: string) => {
    const routes: Record<string, string> = {
      chat: '/app',
      all_chats: '/app/chats',
      library: '/app/skills',
      skill_studio: '/app/skills/studio',
      projects: '/app/projects',
      workflows: '/app/workflows',
    };
    if (tab === 'projects') setActiveProjectId(null);
    navigate(routes[tab] ?? '/app');
  }, [navigate, setActiveProjectId]);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false); // Used for UserMenu Popover
  const accountMenuCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelAccountMenuClose = useCallback(() => {
    if (accountMenuCloseTimer.current !== null) {
      clearTimeout(accountMenuCloseTimer.current);
      accountMenuCloseTimer.current = null;
    }
  }, []);
  const openAccountMenu = useCallback(() => {
    cancelAccountMenuClose();
    setIsSettingsOpen(true);
  }, [cancelAccountMenuClose]);
  const scheduleAccountMenuClose = useCallback(() => {
    cancelAccountMenuClose();
    accountMenuCloseTimer.current = setTimeout(() => {
      accountMenuCloseTimer.current = null;
      setIsSettingsOpen(false);
    }, 250);
  }, [cancelAccountMenuClose]);
  useEffect(() => cancelAccountMenuClose, [cancelAccountMenuClose]);
  const [isMainSettingsOpen, setIsMainSettingsOpen] = useState(false); // Used for Settings Dialog Modal
  const [isUpgradeModalOpen, setIsUpgradeModalOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem('ocean_sidebar_collapsed');
    if (saved === 'true') setIsSidebarCollapsed(true);
  }, []);
  const [models, setModels] = useState<any[]>(() => formatModels(initialModels));
  const initialModelId = (() => {
    const preferredModelId = user?.preferences?.defaultModel;
    return initialModels.some((model: any) => model.id === preferredModelId)
      ? preferredModelId
      : initialModels[0]?.id || '';
  })();
  const [selectedModelId, setSelectedModelId] = useState(initialModelId);
  useEffect(() => {
    const savedModelId = localStorage.getItem('ocean_selected_model') || '';
    if (initialModels.some((model: any) => model.id === savedModelId)) {
      setSelectedModelId(savedModelId);
    }
  }, [initialModels]);

  const toggleSidebar = () => {
    const newState = !isSidebarCollapsed;
    setIsSidebarCollapsed(newState);
    localStorage.setItem('ocean_sidebar_collapsed', String(newState));
  };

  const handleLogout = async () => {
    await logout();
  };

  // ── Phase 6：Space 切换与当前身份（顶部居中「工作 | 生活」Tab，主区保持原空间投影逻辑） ──
  type SpaceView = 'work' | 'life';
  const [spaceView, setSpaceView] = useState<SpaceView>('work');
  const [activeSpaceId, setActiveSpaceId] = useState<string>('work');
  const [spacePreferenceHydrated, setSpacePreferenceHydrated] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem('ocean_active_space') ?? 'work';
    setActiveSpaceId(saved === 'code' ? 'work' : saved);
    setSpaceView(saved.startsWith('life-') ? 'life' : 'work');
    setSpacePreferenceHydrated(true);
  }, []);
  const SPACE_TABS: Array<{ id: SpaceView; label: string }> = [
    { id: 'work', label: t('space.tabs.work', '工作') },
    { id: 'life', label: t('space.tabs.life', '生活') },
  ];
  const [spaces, setSpaces] = useState<SpaceOption[]>([]);

  useEffect(() => {
    if (!spacePreferenceHydrated) return;
    localStorage.setItem('ocean_active_space', activeSpaceId);
  }, [activeSpaceId, spacePreferenceHydrated]);

  // 首次切换到生活时创建 Life Space
  const handleCreateLifeSpace = useCallback(async () => {
    try {
      const life = await api.post<any>('/api/spaces/life', {});
      if (life?.data?.id) {
        setSpaces((prev) =>
          prev.some((sp) => sp.id === life.data.id)
            ? prev
            : [...prev, { id: life.data.id, name: '生活空间', type: 'life', role: 'owner' }],
        );
        setActiveSpaceId(life.data.id);
        setSpaceView('life');
      }
    } catch (err) {
      console.error('[Space] failed to create life space:', err);
    }
  }, []);

  // 加载可用 Space 列表；缺省 Work 兜底；当前 Space 不存在时创建 Life
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const json = await api.get<any>('/api/spaces');
        const list: SpaceOption[] = Array.isArray(json?.data)
          ? json.data.filter((space: SpaceOption) => space.type !== 'code')
          : [];
        if (!cancelled) setSpaces(list);
        const hasActive = list.some((sp) => sp.id === activeSpaceId);
        if (!hasActive && activeSpaceId !== 'work') {
          const life = await api.post<any>('/api/spaces/life', {});
          if (!cancelled && life?.data?.id) {
            setSpaces((prev) =>
              prev.some((sp) => sp.id === life.data.id)
                ? prev
                : [...prev, { id: life.data.id, name: '生活空间', type: 'life', role: 'owner' }],
            );
          }
        }
      } catch (err) {
        console.error('[Space] failed to load spaces:', err);
      }
    })();
    return () => { cancelled = true; };
  }, [activeSpaceId]);

  // 顶部标签切换（工作 | 生活）
  const handleSpaceViewChange = useCallback((view: SpaceView) => {
    if (view === 'work') {
      setActiveSpaceId('work');
    } else {
      // life：有 Life Space 直接切，否则创建
      const life = spaces.find((sp) => sp.id.startsWith('life-'));
      if (life) {
        setActiveSpaceId(life.id);
      } else {
        void handleCreateLifeSpace();
      }
    }
    setSpaceView(view);
    navigate('/app');
  }, [spaces, handleCreateLifeSpace, navigate]);

  // ── Server-First 会话管理 ──
  const {
    isInitialized,
    conversations,
    currentMessages,
    isLoadingMessages,
    createSession,
    handleNewChat,
    loadConversation,
    handleRenameChat,
    updateConversationMetadata,
    deleteConversation,
    handleDeleteConversations,
    onStreamFinished,
    refreshConversations,
  } = useConversations({
    client: webChatHost.transport.api,
    token,
    sessionId: activeSessionId ?? null,
    navigate,
    onAuthExpired: handleLogout,
    onUserProfile: setUser,
    t,
    initialConversations,
    initialMessages,
    isServerBootstrapped,
    sessionActions: WEB_SESSION_ACTIONS,
    spaceId: activeSpaceId,
  });

  // 当前 Space 的会话（Work 无 spaceId 的历史会话视作 Work）
  const spaceConversations = useMemo(
    () => conversations.filter((c: any) => (c.spaceId === 'code' ? 'work' : c.spaceId ?? 'work') === activeSpaceId),
    [conversations, activeSpaceId],
  );

  // Sync Global Settings from User Profile
  useEffect(() => {
    if (user?.preferences) {
      // Sync Theme
      if (user.preferences.theme) {
        const applyTheme = (theme: string) => {
          document.documentElement.classList.remove('light', 'dark');
          if (theme === 'system') {
            const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            document.documentElement.classList.add(isDark ? 'dark' : 'light');
            document.documentElement.setAttribute('data-color-mode', isDark ? 'dark' : 'light');
          } else {
            document.documentElement.classList.add(theme);
            document.documentElement.setAttribute('data-color-mode', theme);
          }
        };

        applyTheme(user.preferences.theme);

        if (user.preferences.theme === 'system') {
          const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
          const handler = () => applyTheme('system');
          mediaQuery.addEventListener('change', handler);
          return () => mediaQuery.removeEventListener('change', handler);
        }
      }
      
      // Sync Language
      if (user.preferences.language) {
        const language = resolvePreferredLanguage(user.preferences.language);
        if (i18n.language !== language) void i18n.changeLanguage(language);
      }
      
    }
  }, [user, i18n]);

  useEffect(() => {
    if (activeTab === 'chat') return;
    const tabNames: Record<string, string> = {
      library: t('sidebar.library'),
      workflows: t('sidebar.workflows'),
      projects: t('sidebar.projects') || 'Projects',
      settings: t('settings.title'),
      all_chats: t('sidebar.all_chats'),
    };
    const name = tabNames[activeTab] || activeTab.charAt(0).toUpperCase() + activeTab.slice(1);
    document.title = `Ocean - ${name}`;
  }, [activeTab, t]);

  const handleDeleteChat = (id: string) => {
    handleDeleteConversations([id]);
  };

  const loadConversationAndActivate = (id: string) => {
    loadConversation(id);
  };

  const handleNewChatAndActivate = () => {
    handleNewChat();
  };

  useEffect(() => {
    if (selectedModelId) {
      localStorage.setItem('ocean_selected_model', selectedModelId);
    }
  }, [selectedModelId]);

  // 动态获取可用模型
  useEffect(() => {
    const fetchModels = async () => {
      try {
        const json = await api.get<any>('/api/chat/models');
        const data = Array.isArray(json) ? json : (json.models || []);

        const formattedModels = formatModels(data);

        setModels(formattedModels);
        if (formattedModels.length > 0) {
          setSelectedModelId((currentModelId: string) => {
            if (formattedModels.some((model: any) => model.id === currentModelId)) return currentModelId;
            const preferredModelId = user?.preferences?.defaultModel;
            return formattedModels.some((model: any) => model.id === preferredModelId)
              ? preferredModelId
              : formattedModels[0].id;
          });
        }
      } catch (err) {
        console.error('Failed to fetch models:', err);
      }
    };
    if (token && !isServerBootstrapped) fetchModels();
  }, [token, isServerBootstrapped, user?.preferences?.defaultModel]);

  if (!token) {
    return null;
  }

  if (!isInitialized) {
    return <div className="h-screen w-full flex items-center justify-center bg-muted"><div className="animate-pulse font-bold text-muted-foreground">Loading...</div></div>;
  }

  return (
    <div className="flex h-screen w-full bg-muted font-sans selection:bg-primary/10 selection:text-primary">
      <Toaster />
      {/* 1. 侧边栏 (Fixed App Shell) */}
      <Sidebar
        resourceClient={webChatHost.transport.api}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        isCollapsed={isSidebarCollapsed}
        onToggle={toggleSidebar}
        activeMainTab={activeTab}
        onMainTabChange={handleMainTabChange}
        onOpenProject={(id: string) => navigate(`/app/projects/${id}`)}
        onOpenSettings={openAccountMenu}
        onAccountMenuEnter={openAccountMenu}
        onAccountMenuLeave={scheduleAccountMenuClose}
        onNewChat={handleNewChatAndActivate}
        conversations={spaceConversations}
        currentChatId={activeSessionId ?? null}
        onLoadConversation={loadConversationAndActivate}
        onRenameConversation={handleRenameChat}
        onDeleteConversation={handleDeleteChat}
        onPinConversation={(id: string, pinned: boolean) => { void updateConversationMetadata(id, { pinned }).catch(console.error); }}
        initialProjects={initialProjects}
        user={user}
        onLogout={handleLogout}
        token={token}
      />
      {/* 2. 主区域 (Fluid Workspace) */}
      <main className={cn(
        "flex-1 flex flex-col relative h-screen max-w-full overflow-hidden transition-all duration-300",
        isSidebarCollapsed ? "md:ml-0" : "md:ml-64"
      )}>
        {/* Mobile Header */}
        <div className="md:hidden grid grid-cols-[1fr_auto_1fr] items-center p-3 border-b border-border bg-card shrink-0 z-30">
          <button
            onClick={() => setIsSidebarOpen(true)}
            className="justify-self-start p-2 -ml-2 text-muted-foreground hover:bg-muted rounded-lg transition-colors"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-display font-bold text-foreground text-lg">Ocean</span>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 flex overflow-hidden">
          {activeTab === 'chat' || !activeTab ? (
            <div className="flex-1 flex flex-col relative overflow-hidden">
              {readOnlyConversation ?? <ChatSession
                host={webChatHost}
                navigation={navigation}
                reserveLeftSidebarToggle={isSidebarCollapsed}
                sessionId={activeSessionId ?? null}
                initialMessages={currentMessages}
                models={models}
                selectedModelId={selectedModelId}
                setSelectedModelId={setSelectedModelId}
                token={token}
                user={user}
                spaceId={activeSpaceId}
                spaceTabs={SPACE_TABS}
                onSpaceTabChange={(id) => handleSpaceViewChange(id as SpaceView)}
                createSession={createSession}
                onStreamFinished={onStreamFinished}
                onRenameConversation={(id, title) => handleRenameChat(id, title, true)}
                conversation={conversations.find(chat => chat.id === activeSessionId)}
                onUpdateConversation={updateConversationMetadata}
                onDeleteConversation={deleteConversation}
                getConversationLink={(id) => new URL(`/app/chat/${encodeURIComponent(id)}`, window.location.origin).href}
                isLoadingHistory={isLoadingMessages}
                onMainTabChange={handleMainTabChange}
                onOpenProject={(id) => navigate(`/app/projects/${encodeURIComponent(id)}`)}
                t={t}
                initialPermissionMode={initialPermissionMode}
              />}
            </div>
          ) : activeTab === 'all_chats' ? (
            <AllChatsManager
              conversations={spaceConversations}
              onLoadConversation={loadConversationAndActivate}
              onDeleteConversations={handleDeleteConversations}
            />
          ) : activeTab === 'library' ? (
            <SkillLibrary
              resourceClient={webChatHost.transport.api}
              token={token}
              onMainTabChange={handleMainTabChange}
              initialSkills={initialSkills}
              initialStats={initialSkillStats}
              skillActions={WEB_SKILL_ACTIONS}
            />
          ) : activeTab === 'skill_studio' ? (
            <SkillManager token={token} onMainTabChange={handleMainTabChange} user={user} />
          ) : activeTab === 'projects' ? (
            activeProject?.id ? (
              <KnowledgeBase
                projectId={activeProject.id}
                onBack={() => {
                  setActiveProjectId(null);
                  navigate('/app');
                }}
                initialProject={initialActiveProject ?? activeProject}
                initialDocuments={initialKnowledgeDocuments}
                initialStats={initialKnowledgeStats}
              />
            ) : (
              <Projects
                initialProjects={initialProjects}
                onOpenProject={(project) => navigate(`/app/projects/${project.id}`)}
                projectActions={WEB_PROJECT_ACTIONS}
              />
            )
          ) : activeTab === 'workflows' ? (
            <WorkProjection token={token} />
          ) : (
            <UIGallery />
          )}
        </div>

      </main>
      {token && <ApprovalPanel />}
      {isSettingsOpen && <SettingsModal
        isOpen={isSettingsOpen}
        onMenuEnter={cancelAccountMenuClose}
        onMenuLeave={scheduleAccountMenuClose}
        onClose={() => { cancelAccountMenuClose(); setIsSettingsOpen(false); }}
        onNavigateSettings={() => {
          setIsMainSettingsOpen(true);
          setIsSettingsOpen(false);
        }}
        onUpgradeClick={() => {
          setIsUpgradeModalOpen(true);
          setIsSettingsOpen(false);
        }}
        onLogout={handleLogout}
        onPreferencesUpdate={(preferences) => {
          setUser((currentUser: any) => currentUser && { ...currentUser, preferences });
        }}
        user={user}
      />}
      {isUpgradeModalOpen && <UpgradeModal
        isOpen={isUpgradeModalOpen}
        onClose={() => setIsUpgradeModalOpen(false)}
      />}
      {isMainSettingsOpen && <SettingsDialog
        isOpen={isMainSettingsOpen}
        onClose={() => setIsMainSettingsOpen(false)}
        token={token}
        onProfileUpdate={(updatedUser: any) => setUser(updatedUser)}
        onSignOut={() => {
          setIsMainSettingsOpen(false);
          return handleLogout();
        }}
        onConversationsCleared={async () => {
          await refreshConversations();
          navigate('/app');
        }}
      />}
    </div>
  );
}

function App({
  sessionId,
  initialAuthenticated,
  initialUser,
  initialConversations,
  initialMessages,
  initialModels,
  initialProjects,
  initialSkills,
  initialSkillStats,
  initialTab,
  initialActiveProject,
  initialKnowledgeDocuments,
  initialKnowledgeStats,
  initialPermissionMode,
  readOnlyConversation,
}: AppProps) {
  return (
    <AppContent
      key={JSON.stringify([initialAuthenticated, initialUser?.id ?? initialUser?.workId ?? null])}
      sessionId={sessionId}
      initialAuthenticated={initialAuthenticated}
      initialUser={initialUser}
      initialConversations={initialConversations}
      initialMessages={initialMessages}
      initialModels={initialModels}
      initialProjects={initialProjects}
      initialSkills={initialSkills}
      initialSkillStats={initialSkillStats}
      initialTab={initialTab}
      initialActiveProject={initialActiveProject}
      initialKnowledgeDocuments={initialKnowledgeDocuments}
      initialKnowledgeStats={initialKnowledgeStats}
      initialPermissionMode={initialPermissionMode}
      readOnlyConversation={readOnlyConversation}
    />
  );
}

export default App;
