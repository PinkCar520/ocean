import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api } from '../lib/api-client';

export type ProjectCategory = 'Engineering' | 'Finance' | 'Legal' | 'HR' | 'Operations' | 'Default';

interface ProjectInfo {
  id: string;
  name: string;
  category: ProjectCategory;
  description?: string;
  path?: string;
  branch?: string;
  isClean?: boolean;
}

interface NodeTelemetry {
  isOnline: boolean;
  currentPath: string;
  currentBranch: string;
  isClean: boolean;
  cpuUsage: number;
  ramUsage: number;
  lastAction?: string;
}

interface WorkspaceState {
  activeProject: ProjectInfo | null;
  node: NodeTelemetry;
  isLoading: boolean;
  refresh: () => Promise<void>;
  setActiveProjectId: (id: string | null) => void;
}

const WorkspaceContext = createContext<WorkspaceState | undefined>(undefined);

export function WorkspaceProvider({
  children,
  token,
  initialActiveProject = null,
  client = api,
}: {
  children: React.ReactNode;
  token: string | null;
  initialActiveProject?: ProjectInfo | null;
  client?: typeof api;
}) {
  // 首屏必须与 SSR 一致；localStorage 偏好在 hydration 后恢复。
  const [activeProjectId, updateActiveProjectId] = useState<string | null>(
    initialActiveProject?.id ?? null,
  );
  const [projectDetails, setProjectDetails] = useState<ProjectInfo | null>(initialActiveProject);
  const selectedId = React.useRef(activeProjectId);
  const requestVersion = React.useRef(0);
  const activeProject = projectDetails?.id === activeProjectId ? projectDetails : null;
  const setActiveProjectId = useCallback((id: string | null) => {
    if (selectedId.current === id) return;
    selectedId.current = id;
    requestVersion.current++;
    updateActiveProjectId(id);
    setProjectDetails(previous => previous?.id === id ? previous : null);
  }, []);
  const hasInitialProjectRef = React.useRef(Boolean(initialActiveProject));
  const [projectPreferenceHydrated, setProjectPreferenceHydrated] = useState(
    Boolean(initialActiveProject),
  );

  useEffect(() => {
    if (!initialActiveProject?.id) {
      setActiveProjectId(localStorage.getItem('ocean_active_project') || null);
    }
    setProjectPreferenceHydrated(true);
  }, [initialActiveProject?.id, setActiveProjectId]);

  // 当前工作区/项目选择持久化（刷新不丢失）
  useEffect(() => {
    if (!projectPreferenceHydrated) return;
    try {
      if (activeProjectId) localStorage.setItem('ocean_active_project', activeProjectId);
      else localStorage.removeItem('ocean_active_project');
    } catch {
      /* localStorage 不可用时静默 */
    }
  }, [activeProjectId, projectPreferenceHydrated]);
  const [isLoading, setIsLoading] = useState(false);
  const [node, setNode] = useState<NodeTelemetry>({
    isOnline: false,
    currentPath: '等待节点连接...',
    currentBranch: '—',
    isClean: true,
    cpuUsage: 0,
    ramUsage: 0,
  });

  // 1. 获取项目详情
  const fetchProjectDetails = useCallback(async (id: string) => {
    if (selectedId.current !== id) return;
    const version = ++requestVersion.current;
    const isCurrent = () => selectedId.current === id && requestVersion.current === version;
    try {
      const res = await client.get<{ success: boolean; data?: ProjectInfo }>(`/api/knowledge-projects/${encodeURIComponent(id)}`);
      if (!isCurrent()) return;
      setProjectDetails(res.success && res.data?.id === id ? res.data : null);
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Failed to fetch project details:', err);
      setProjectDetails(null);
    }
  }, [client]);

  // 2. 获取节点遥测数据
  const fetchNodeStatus = useCallback(async () => {
    if (!token) return;
    try {
      const data = await client.get<any>('/api/user/node-status');
      setNode({
        isOnline: data.isOnline,
        currentPath: data.info?.cwd || '—',
        currentBranch: data.info?.branch || '—',
        isClean: data.info?.isClean ?? true,
        cpuUsage: data.info?.cpu || 12,
        ramUsage: data.info?.ram || 1.2,
      });
    } catch (err) {
      console.error('Failed to fetch node status:', err);
    }
  }, [token, client]);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    const tasks = [fetchNodeStatus()];
    if (activeProjectId) {
      tasks.push(fetchProjectDetails(activeProjectId));
    }
    await Promise.all(tasks);
    setIsLoading(false);
  }, [activeProjectId, fetchProjectDetails, fetchNodeStatus]);

  // 监听项目 ID 变化并立即刷新
  useEffect(() => {
    if (hasInitialProjectRef.current) {
      hasInitialProjectRef.current = false;
      if (initialActiveProject?.id === activeProjectId) return;
    }
    if (activeProjectId) {
      fetchProjectDetails(activeProjectId);
    } else {
      setProjectDetails(null);
    }
    return () => { requestVersion.current++; };
  }, [activeProjectId, fetchProjectDetails, initialActiveProject?.id]);

  // 定期刷新节点状态
  useEffect(() => {
    fetchNodeStatus();
    const interval = setInterval(() => {
      fetchNodeStatus();
    }, 15000);
    return () => clearInterval(interval);
  }, [fetchNodeStatus]);

  return (
    <WorkspaceContext.Provider value={{ 
      activeProject, 
      node, 
      isLoading, 
      refresh,
      setActiveProjectId 
    }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (context === undefined) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider');
  }
  return context;
}
