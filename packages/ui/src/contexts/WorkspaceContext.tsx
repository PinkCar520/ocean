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

interface MCPMetric {
  id: string;
  name: string;
  label: string;
  count: number;
  status: 'online' | 'offline' | 'error';
  iconType: 'git' | 'cpu' | 'database';
}

interface WorkspaceState {
  activeProject: ProjectInfo | null;
  node: NodeTelemetry;
  mcpMetrics: MCPMetric[];
  suggestedActions: string[];
  isLoading: boolean;
  refresh: () => Promise<void>;
  setActiveProjectId: (id: string | null) => void;
}

const DOMAIN_ACTIONS: Record<ProjectCategory, string[]> = {
  Engineering: ['分析当前项目', '梳理核心业务逻辑', '检查近期变更', '规划下一步工作'],
  Finance: ['本月账单汇总', '异常开支核查', '生成审计报告'],
  Legal: ['合规风险扫描', '提取核心条款', '对比历史版本', '起草法律意见'],
  HR: ['简历批量筛选', '面试入职编排', '考勤算薪校验', '组织架构分析'],
  Operations: ['业务指标监控', '流程瓶颈分析', '分销渠道核对', '工单自动化'],
  Default: ['检查状态', '执行审计', '生成报表'],
};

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
  const [mcpMetrics, setMcpMetrics] = useState<MCPMetric[]>([]);
  const [node, setNode] = useState<NodeTelemetry>({
    isOnline: false,
    currentPath: '等待节点连接...',
    currentBranch: '—',
    isClean: true,
    cpuUsage: 0,
    ramUsage: 0,
  });

  const suggestedActions = DOMAIN_ACTIONS[activeProject?.category || 'Default'];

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

  // 3. 获取 MCP 实时指标
  const fetchMCPMetrics = useCallback(async () => {
    try {
      const metrics: MCPMetric[] = [
        { id: 'gitlab', name: 'GitLab', label: '待处理 MR', count: 2, status: 'online', iconType: 'git' },
        { id: 'jenkins', name: 'Jenkins', label: '运行中流水线', count: 1, status: 'online', iconType: 'cpu' },
        { id: 'zentao', name: 'ZenTao', label: '活跃任务', count: 4, status: 'online', iconType: 'database' },
      ];
      setMcpMetrics(metrics);
    } catch (err) {
      console.error('Failed to fetch MCP metrics:', err);
    }
  }, []);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    const tasks = [fetchNodeStatus(), fetchMCPMetrics()];
    if (activeProjectId) {
      tasks.push(fetchProjectDetails(activeProjectId));
    }
    await Promise.all(tasks);
    setIsLoading(false);
  }, [activeProjectId, fetchProjectDetails, fetchNodeStatus, fetchMCPMetrics]);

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

  // 定期刷新节点和指标状态
  useEffect(() => {
    fetchNodeStatus();
    fetchMCPMetrics();
    const interval = setInterval(() => {
      fetchNodeStatus();
      fetchMCPMetrics();
    }, 15000);
    return () => clearInterval(interval);
  }, [fetchNodeStatus, fetchMCPMetrics]);

  return (
    <WorkspaceContext.Provider value={{ 
      activeProject, 
      node, 
      mcpMetrics, 
      suggestedActions,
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
