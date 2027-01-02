"use client";

import { TooltipProvider, cn } from "@ocean/ui";
import { syncAppearancePreferences } from '@ocean/ui/lib/appearance-preferences';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspaceNavigation } from './features/workspace/useWorkspaceNavigation';
import { workspaceTabPath, workspaceProjectPath } from './features/workspace/routes';
import dynamic from 'next/dynamic';
import { useWorkspaceModels } from './features/workspace/useWorkspaceModels';
import {
  Menu,
} from 'lucide-react'
import { ChatSession, useIdentityChatHost, selectIdentityBootstrap, redirectUnauthorized } from '@ocean/ui/chat';
import { useTranslation } from 'react-i18next';
import { Sidebar } from '@ocean/ui/components/Sidebar';
import { ErrorBoundary } from '@ocean/ui/components/ErrorBoundary';
import { ReliabilityHost } from '@ocean/ui/components/ReliabilityHost';
import { Toaster } from '@ocean/ui/components/GlobalToast';
import { WorkspaceShellSkeleton } from '@ocean/ui/components/WorkspaceShellSkeleton';
import { useConversations } from '@ocean/ui/lib/useConversations';
import { logout } from './app/actions/auth';
import { createSession, deleteSession, renameSession } from './app/actions/sessions';
import { createProject, deleteProject } from './app/actions/projects';
import { installSkill, uninstallSkill } from './app/actions/skills';

import { WorkspaceProvider, useWorkspace } from '@ocean/ui/contexts/WorkspaceContext';
import { WorkProjection } from '@ocean/ui/components/WorkProjection';
import { ApprovalPanel } from './components/ApprovalPanel';


const WEB_SESSION_ACTIONS = { create: createSession, rename: renameSession, delete: deleteSession };
const WEB_PROJECT_ACTIONS = { create: createProject, delete: deleteProject };
const WEB_SKILL_ACTIONS = { install: installSkill, uninstall: uninstallSkill };

const AllChatsManager = dynamic(() => import('@ocean/ui/components/AllChatsManager').then(module => module.AllChatsManager));
const KnowledgeBase = dynamic(() => import('@ocean/ui/components/KnowledgeBase').then(module => module.KnowledgeBase));
const Projects = dynamic(() => import('@ocean/ui/components/Projects').then(module => module.Projects));
const ExploreExtensions = dynamic(() => import('@ocean/ui/components/SkillLibrary').then(module => module.ExploreExtensions));
const ResourceLibrary = dynamic(() => import('@ocean/ui/components/ResourceLibrary').then(module => module.ResourceLibrary));
const SkillManager = dynamic(() => import('@ocean/ui/components/SkillManager').then(module => module.SkillManager));
const SettingsDialog = dynamic(() => import('@ocean/ui/components/Settings/SettingsDialog').then(module => module.SettingsDialog));
const SettingsModal = dynamic(() => import('@ocean/ui/components/SettingsModal').then(module => module.SettingsModal));
const UpgradeModal = dynamic(() => import('@ocean/ui/components/UpgradeModal').then(module => module.UpgradeModal));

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
  initialPermissionMode = 'auto',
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
  const { activeSessionId, routeProjectId, activeTab, navigate, navigation } = useWorkspaceNavigation(sessionIdFromUrl, initialTab);
  const { activeProject, setActiveProjectId } = useWorkspace();

  useEffect(() => {
    if (routeProjectId) setActiveProjectId(routeProjectId);
  }, [routeProjectId, setActiveProjectId]);

  const handleMainTabChange = useCallback((tab: string) => {
    if (tab === 'projects') setActiveProjectId(null);
    navigate(workspaceTabPath(tab));
  }, [navigate, setActiveProjectId]);

  const openProject = useCallback((id: string) => {
    setActiveProjectId(id);
    navigate(workspaceProjectPath(id));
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
  const [isMainSettingsOpen, setIsMainSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<string | undefined>(undefined); // Used for Settings Dialog Modal
  // Settings-page mode = new-session default (#2); saving in settings
  // updates it here so the next draft stamps the new value.
  const [defaultPermissionMode, setDefaultPermissionMode] = useState<string>(
    initialPermissionMode === 'manual' || initialPermissionMode === 'bypass'
      ? initialPermissionMode : 'auto',
  );
  const [isUpgradeModalOpen, setIsUpgradeModalOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem('ocean_sidebar_collapsed');
    if (saved === 'true') setIsSidebarCollapsed(true);
  }, []);
  const { models, selectedModelId, setSelectedModelId } = useWorkspaceModels({ initialModels, preferredModelId: user?.preferences?.defaultModel, token, isServerBootstrapped, client: webChatHost.transport.api });

  const toggleSidebar = () => {
    const newState = !isSidebarCollapsed;
    setIsSidebarCollapsed(newState);
    localStorage.setItem('ocean_sidebar_collapsed', String(newState));
  };

  const handleLogout = async () => {
    await logout();
  };

  // ── Server-First 会话管理 ──
  const {
    isInitialized,
    conversations,
    archivedConversations,
    listError,
    actionError,
    retryAction,
    currentMessages,
    isLoadingMessages,
    messagesError,
    retryMessages,
    createSession,
    handleNewChat,
    loadConversation,
    handleRenameChat,
    updateConversationMetadata,
    archiveConversation,
    restoreConversation,
    exportConversation,
    searchConversations,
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
  });

  // Unified entry: one conversation list across spaces; the sidebar
  // filter narrows it. Existing sessions keep their spaceId server-side.
  const currentSpaceId = conversations.find((c: any) => c.id === activeSessionId)?.spaceId ?? 'work';

  // Apply the same appearance preferences in both hosts after hydration.
  useEffect(() => {
    return syncAppearancePreferences(user?.preferences, i18n);
  }, [user?.preferences?.theme, user?.preferences?.language, i18n]);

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

  if (!token) {
    return null;
  }

  // The first paint is covered by the layout Suspense fallback, which streams
  // before the bootstrap resolves. This branch only covers the identity-switch
  // window (a different account than the server bootstrap), where the client
  // must reload before the shell can render.
  if (!isInitialized && !isServerBootstrapped) {
    return (
      <WorkspaceShellSkeleton
        page={activeProject?.id || routeProjectId ? 'project_detail' : activeTab}
        label={t('app_status.loading')}
        sidebarCollapsed={isSidebarCollapsed}
      />
    );
  }

  return (
    <div className="flex h-screen w-full bg-muted font-sans selection:bg-primary/10 selection:text-primary">
      <Toaster />
      <ReliabilityHost
        surface="web"
        client={webChatHost.transport.api}
        onOpenSession={loadConversationAndActivate}
      />
      {/* 1. 侧边栏 (Fixed App Shell) */}
      <ErrorBoundary compact>
      <Sidebar
        resourceClient={webChatHost.transport.api}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        isCollapsed={isSidebarCollapsed}
        onToggle={toggleSidebar}
        activeMainTab={activeTab}
        onMainTabChange={handleMainTabChange}
        onOpenProject={openProject}
        onOpenSettings={openAccountMenu}
        onAccountMenuEnter={openAccountMenu}
        onAccountMenuLeave={scheduleAccountMenuClose}
        onNewChat={handleNewChatAndActivate}
        conversations={conversations}
        currentChatId={activeSessionId ?? null}
        onLoadConversation={loadConversationAndActivate}
        onRenameConversation={handleRenameChat}
        onDeleteConversation={handleDeleteChat}
        onPinConversation={(id: string, pinned: boolean) => { void updateConversationMetadata(id, { pinned }).catch(console.error); }}
        archivedConversations={archivedConversations}
        listError={listError}
        actionError={actionError}
        onRetryList={() => { void refreshConversations(); }}
        onRetryAction={() => { void retryAction(); }}
        onArchiveConversation={(id: string) => { void archiveConversation(id); }}
        onRestoreConversation={(id: string) => { void restoreConversation(id); }}
        onExportConversation={(id: string) => { void exportConversation(id); }}
        onSearchConversations={searchConversations}
        initialProjects={initialProjects}
        user={user}
        onLogout={handleLogout}
        token={token}
      />
      </ErrorBoundary>
      {/* 2. 主区域 (Fluid Workspace) */}
      <main className={cn(
        // No width transition: the margin below carries the sidebar's space, so
        // animating it re-wraps the conversation text on every frame. The
        // sidebar itself snaps too, keeping the whole switch instantaneous.
        "flex-1 flex flex-col relative h-screen max-w-full overflow-hidden",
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
        <ErrorBoundary resetKeys={[activeTab, activeSessionId]}>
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
                spaceId={currentSpaceId}
                createSession={createSession}
                onStreamFinished={onStreamFinished}
                onRenameConversation={(id, title) => handleRenameChat(id, title, true)}
                conversation={[...conversations, ...archivedConversations].find(chat => chat.id === activeSessionId)}
                onUpdateConversation={updateConversationMetadata}
                onDeleteConversation={deleteConversation}
                getConversationLink={(id) => new URL(`/app/chat/${encodeURIComponent(id)}`, window.location.origin).href}
                isLoadingHistory={isLoadingMessages}
                historyError={messagesError}
                onRetryHistory={retryMessages}
                onMainTabChange={handleMainTabChange}
                onOpenProject={openProject}
                t={t}
                initialPermissionMode={defaultPermissionMode}
              />}
            </div>
          ) : activeTab === 'all_chats' ? (
            <AllChatsManager
              conversations={[...conversations, ...archivedConversations]}
              onLoadConversation={loadConversationAndActivate}
              onDeleteConversations={handleDeleteConversations}
              onSearchConversations={searchConversations}
              actionError={actionError}
              onRetryAction={() => { void retryAction(); }}
            />
          ) : activeTab === 'library' ? (
            <ResourceLibrary resourceClient={webChatHost.transport.api} onMainTabChange={handleMainTabChange} />
          ) : activeTab === 'explore' ? (
            <ExploreExtensions
              resourceClient={webChatHost.transport.api}
              token={token}
              onMainTabChange={handleMainTabChange}
              onNewChat={handleNewChatAndActivate}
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
                  handleMainTabChange('projects');
                }}
                onOpenSession={(id) => {
                  handleMainTabChange('chat');
                  loadConversationAndActivate(id);
                }}
                onOpenMemory={() => { setSettingsInitialTab('memory'); setIsMainSettingsOpen(true); }}
                initialProject={initialActiveProject?.id === activeProject.id ? initialActiveProject : undefined}
                initialDocuments={initialActiveProject?.id === activeProject.id ? initialKnowledgeDocuments : undefined}
                initialStats={initialActiveProject?.id === activeProject.id ? initialKnowledgeStats : undefined}
              />
            ) : (
              <Projects
                initialProjects={initialProjects}
                onOpenProject={(project) => openProject(project.id)}
                projectActions={WEB_PROJECT_ACTIONS}
              />
            )
          ) : activeTab === 'workflows' ? (
            <WorkProjection token={token} />
          ) : null}
        </div>
        </ErrorBoundary>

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
        initialTab={settingsInitialTab}
        onClose={() => { setIsMainSettingsOpen(false); setSettingsInitialTab(undefined); }}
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
        onPermissionModeSaved={setDefaultPermissionMode}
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
