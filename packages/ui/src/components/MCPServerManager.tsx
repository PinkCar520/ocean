import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Server, Plus, Edit2, Trash2, CheckCircle2, XCircle, AlertCircle,
  Activity, RefreshCw, Globe, Terminal, Save, X, ChevronDown
} from 'lucide-react';
import { cn } from '../lib/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Switch } from './ui/switch';
import { Toast } from './ui/toast';
import { Status } from './ui/status';
import { Skeleton } from './ui/skeleton';
import { EmptyState } from './ui/empty-state';
import { AsyncConfirmDialog } from './ui/async-confirm-dialog';
import { CARD_SURFACE } from './ui/overlay-styles';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from './ui/select';
import { CONFIRM_DIALOG_FOOTER, CONFIRM_CANCEL } from './ui/overlay-styles';
import { UI_LAYER } from './ui/layers';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';

interface MCPServer {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  transport: string;
  command: string | null;
  args: any;
  env: any;
  url: string | null;
  headers: any;
  status: string;
  lastCheck: string | null;
  enabled: boolean;
}

interface OAuthStatus {
  registered: boolean;
  connected: boolean;
  expired: boolean;
  error?: string | null;
}

interface MCPServerFormData {
  name: string;
  description: string;
  category: string;
  transport: string;
  command: string;
  args: string;
  env: string;
  url: string;
  headers: string;
  enabled: boolean;
}

const emptyForm: MCPServerFormData = {
  name: '',
  description: '',
  category: 'pm',
  transport: 'stdio',
  command: '',
  args: '[]',
  env: '{}',
  url: '',
  headers: '{}',
  enabled: true,
};

const STATUS_CONFIG: Record<string, { icon: React.ReactNode; label: string; color: string; bg: string }> = {
  online: {
    icon: <CheckCircle2 className="w-4 h-4" />,
    label: 'Online',
    color: 'text-status-success',
    bg: 'bg-status-success-tint/10',
  },
  offline: {
    icon: <XCircle className="w-4 h-4" />,
    label: 'Offline',
    color: 'text-destructive',
    bg: 'bg-destructive/10',
  },
  degraded: {
    icon: <AlertCircle className="w-4 h-4" />,
    label: 'Degraded',
    color: 'text-status-warning',
    bg: 'bg-status-warning-tint/10',
  },
  unknown: {
    icon: <Activity className="w-4 h-4" />,
    label: 'Unknown',
    color: 'text-muted-foreground',
    bg: 'bg-muted',
  },
};

const CATEGORY_LABELS: Record<string, string> = {
  pm: 'Project Management',
  cicd: 'CI/CD',
  vc: 'Version Control',
  communication: 'Communication',
  data_science: 'Data Science',
};

export function MCPServerManager({ token, hideHeader = false }: { token?: string | null; hideHeader?: boolean }) {
  const { t } = useTranslation();
  const [servers, setServers] = useState<MCPServer[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MCPServer | null>(null);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formData, setFormData] = useState<MCPServerFormData>(emptyForm);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [spinKey, setSpinKey] = useState(0);
  const [syncSpinKey, setSyncSpinKey] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [oauthStatus, setOauthStatus] = useState<Record<string, OAuthStatus>>({});
  const [oauthBusyId, setOauthBusyId] = useState<string | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importSource, setImportSource] = useState('openclaw-hub');
  const [importUrl, setImportUrl] = useState('');

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  useEffect(() => {
    fetchServers();
  }, [token]);

  const fetchServers = async () => {
    try {
      const data = await api.get<any>('/api/mcp-servers');
      setCanWrite(data.canWrite ?? false);
      const list: MCPServer[] = data.data || [];
      setServers(list);
      // OAuth state per remote connector; failures read as unknown,
      // never as connected (settings-configuration spec §2).
      const remote = list.filter(
        (server) => server.transport === 'sse' || server.transport === 'http',
      );
      const entries = await Promise.all(
        remote.map(async (server) => {
          try {
            const status = await api.get<OAuthStatus>(
              `/api/mcp-oauth/${server.id}/status`,
            );
            return [server.id, status] as const;
          } catch {
            return null;
          }
        }),
      );
      setOauthStatus(
        Object.fromEntries(entries.filter((entry) => entry !== null)),
      );
    } catch (err: any) {
      console.error('Failed to fetch MCP servers:', err.message);
      showToast(err.message || 'Failed to load MCP servers', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleOAuthConnect = async (server: MCPServer) => {
    if (oauthBusyId) return;
    setOauthBusyId(server.id);
    try {
      const data = await api.post<any>(`/api/mcp-oauth/${server.id}/authorize`);
      const authorizationUrl = data?.authorizationUrl ?? data?.data?.authorizationUrl;
      if (!authorizationUrl) throw new Error('OAuth authorization URL missing');
      window.open(authorizationUrl, '_blank', 'noopener,noreferrer');
      showToast('OAuth authorization opened; refresh after completing it', 'success');
    } catch (err: any) {
      showToast(
        err.message?.includes('Unknown OAuth server')
          ? 'OAuth client is not registered for this connector in the gateway environment'
          : err.message || 'OAuth connection failed',
        'error',
      );
    } finally {
      setOauthBusyId(null);
    }
  };

  const handleOAuthDisconnect = async (server: MCPServer) => {
    if (oauthBusyId) return;
    setOauthBusyId(server.id);
    try {
      await api.delete(`/api/mcp-oauth/${server.id}`);
      setOauthStatus((prev) => ({
        ...prev,
        [server.id]: {
          registered: prev[server.id]?.registered ?? true,
          connected: false,
          expired: false,
        },
      }));
      showToast('OAuth disconnected', 'success');
    } catch (err: any) {
      showToast(err.message || 'OAuth disconnect failed', 'error');
    } finally {
      setOauthBusyId(null);
    }
  };

  const handleCheckAllHealth = async () => {
    if (checkingHealth) return;
    setCheckingHealth(true);
    setSpinKey((k) => k + 1);
    try {
      const data = await api.post<any>('/api/mcp-servers/health/all');
      if (data.success) {
        await fetchServers();
        showToast('Health check completed', 'success');
      } else {
        showToast('Health check failed', 'error');
      }
    } catch (err: any) {
      console.error('Health check failed:', err.message);
      showToast('Health check failed', 'error');
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleSyncFromConfig = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncSpinKey((k) => k + 1);
    try {
      const data = await api.post<any>('/api/mcp-servers/sync');
      if (data.success) {
        await fetchServers();
        showToast(data.data?.message || 'Sync completed', 'success');
      } else {
        showToast('Sync failed', 'error');
      }
    } catch (err: any) {
      console.error('Sync failed:', err.message);
      showToast('Sync failed', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleImportSkill = async () => {
    try {
      const payload: any = { source: importSource };
      if (importSource === 'openclaw-hub') {
        payload.skillId = importUrl;
      } else if (importSource === 'git') {
        payload.url = importUrl;
      } else if (importSource === 'claude-code') {
        payload.skillPath = importUrl;
      }

      const data = await api.post<any>('/api/skills/import', payload);
      if (data.success) {
        showToast(data.data?.message || 'Import completed successfully', 'success');
        setShowImportModal(false);
        setImportUrl('');
      } else {
        showToast(data.error || 'Import failed', 'error');
      }
    } catch (err: any) {
      console.error('Import failed:', err.message);
      showToast('Import failed', 'error');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    const result = await api.delete<{ success?: boolean }>(`/api/mcp-servers/${id}`);
    if (result?.success === false) throw new Error('MCP server deletion failed');
    setServers(prev => prev.filter(server => server.id !== id));
  };

  const handleToggleEnabled = async (id: string, enabled: boolean) => {
    try {
      const data = await api.put<any>(`/api/mcp-servers/${id}`, { enabled });
      setServers((prev) =>
        prev.map((s) => (s.id === id ? (data.data ?? { ...s, enabled }) : s)),
      );
    } catch (err: any) {
      showToast(err.message || 'Failed to change connector state', 'error');
      await fetchServers();
    }
  };

  const handleEdit = (server: MCPServer) => {
    setEditingId(server.id);
    setFormError(null);
    setFormData({
      name: server.name,
      description: server.description || '',
      category: server.category || 'pm',
      transport: server.transport,
      command: server.command || '',
      args: JSON.stringify(server.args || [], null, 2),
      env: JSON.stringify(server.env || {}, null, 2),
      url: server.url || '',
      headers: JSON.stringify(server.headers || {}, null, 2),
      enabled: server.enabled,
    });
    setShowForm(true);
  };

  const handleNew = () => {
    setEditingId(null);
    setFormError(null);
    setFormData(emptyForm);
    setShowForm(true);
  };

  const handleSave = async () => {
    // Validation is explicit and blocks saving; nothing is silently
    // coerced to an empty value (settings-configuration spec §2).
    const remote = formData.transport === 'sse' || formData.transport === 'http';
    const parseJson = (value: string, field: string) => {
      try {
        return JSON.parse(value || (field === 'Args' ? '[]' : '{}'));
      } catch {
        throw new Error(`${field} is not valid JSON`);
      }
    };
    let payload: Record<string, unknown>;
    try {
      if (!formData.name.trim()) throw new Error('Name is required');
      if (remote) {
        const url = formData.url.trim();
        if (!url) throw new Error(`A ${formData.transport} connector requires a URL`);
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          throw new Error('Connector URL is not a valid URL');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('Connector URL must use http or https');
        }
        if (parsed.username || parsed.password) {
          throw new Error('Connector URL must not embed credentials; use headers instead');
        }
        const headers = parseJson(formData.headers, 'Headers');
        if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
          throw new Error('Headers must be a JSON object');
        }
        payload = {
          name: formData.name.trim(),
          description: formData.description,
          category: formData.category,
          transport: formData.transport,
          url,
          headers,
          enabled: formData.enabled,
        };
      } else {
        if (!formData.command.trim()) {
          throw new Error('A stdio connector requires a command');
        }
        const args = parseJson(formData.args, 'Args');
        if (!Array.isArray(args)) throw new Error('Args must be a JSON array');
        const env = parseJson(formData.env, 'Env');
        if (!env || typeof env !== 'object' || Array.isArray(env)) {
          throw new Error('Env must be a JSON object');
        }
        payload = {
          name: formData.name.trim(),
          description: formData.description,
          category: formData.category,
          transport: formData.transport,
          command: formData.command.trim(),
          args,
          env,
          enabled: formData.enabled,
        };
      }
    } catch (err: any) {
      setFormError(err.message);
      return;
    }

    try {
      if (editingId) {
        const data = await api.put<any>(`/api/mcp-servers/${editingId}`, payload);
        setServers((prev) => prev.map((s) => (s.id === editingId ? data.data : s)));
      } else {
        const data = await api.post<any>('/api/mcp-servers', payload);
        setServers((prev) => [...prev, data.data]);
      }
      setShowForm(false);
      setFormError(null);
      void fetchServers();
    } catch (err: any) {
      setFormError(err.message || 'Save failed');
    }
  };

  const transportIcon = (transport: string) => {
    switch (transport) {
      case 'stdio': return <Terminal className="size-4" />;
      case 'sse': return <Globe className="size-4" />;
      default: return <Server className="size-4" />;
    }
  };

  if (loading) {
    return (
      <div className={cn("flex-1 overflow-y-auto bg-background", !hideHeader && "p-10")}>
        <div className="max-w-[1400px] mx-auto space-y-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="rounded-2xl h-24" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex-1 overflow-y-auto bg-background", !hideHeader && "p-10")}>
      <div className="max-w-[1400px] mx-auto">
        {/* Header */}
        {!hideHeader && (
          <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
            <div>
              <h2 className="text-2xl font-medium tracking-tight text-foreground">
                MCP Server Management
              </h2>
              <p className="text-sm text-muted-foreground mt-1">
                Manage and monitor your MCP server connections
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                disabled={!canWrite}
                title={canWrite ? undefined : 'Only administrators can run health checks'}
                onClick={handleCheckAllHealth}
                className="inline-flex h-9 items-center gap-2 px-3 rounded-lg bg-card border border-border text-sm font-medium text-foreground hover:bg-muted transition-colors"
              >
                <motion.div
                  key={spinKey}
                  initial={{ rotate: 0 }}
                  animate={{ rotate: 360 }}
                  transition={{ duration: 0.6, ease: 'easeInOut' }}
                >
                  <RefreshCw className="w-4 h-4" />
                </motion.div>
                Check All
              </button>
              <button
                disabled={!canWrite}
                title={canWrite ? undefined : 'Only administrators can sync connectors'}
                onClick={handleSyncFromConfig}
                className="inline-flex h-9 items-center gap-2 px-3 rounded-lg bg-card border border-border text-sm font-medium text-foreground hover:bg-muted transition-colors"
              >
                <motion.div
                  key={syncSpinKey}
                  initial={{ rotate: 0 }}
                  animate={{ rotate: 360 }}
                  transition={{ duration: 0.6, ease: 'easeInOut' }}
                >
                  <RefreshCw className="w-4 h-4" />
                </motion.div>
                Sync from Config
              </button>
              <button
                disabled={!canWrite}
                title={canWrite ? undefined : 'Only administrators can add connectors'}
                onClick={handleNew}
                className="inline-flex h-9 items-center gap-2 px-3 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors"
              >
                <Plus className="w-4 h-4" />
                Add Server
              </button>
              <button
                onClick={() => setShowImportModal(true)}
                className="inline-flex h-9 items-center gap-2 px-3 rounded-lg bg-card border border-border text-sm font-medium text-foreground hover:bg-muted transition-colors"
              >
                <Globe className="w-4 h-4" />
                Import Skill
              </button>
            </div>
          </div>
        )}

        {hideHeader && (
          <div className="flex flex-wrap items-center justify-end gap-2 mb-5">
            <button
              onClick={handleCheckAllHealth}
              className="inline-flex h-9 items-center gap-2 px-3 rounded-lg bg-card border border-border text-sm font-medium text-foreground hover:bg-muted transition-colors"
            >
              <RefreshCw className="size-4" />
              Check All
            </button>
            <button
              onClick={handleNew}
              className="inline-flex h-9 items-center gap-2 px-3 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors"
            >
              <Plus className="size-4" />
              Add Server
            </button>
          </div>
        )}

        {!canWrite && (
          <p role="status" className="text-sm text-muted-foreground mb-4">
            Read-only: connectors are global configuration and only
            administrators can change them. Your own OAuth connection
            can still be managed per connector.
          </p>
        )}

        {/* Server List */}
        <div className="space-y-3">
          <AnimatePresence>
            {servers.map((server) => {
              const statusCfg = STATUS_CONFIG[server.status] || STATUS_CONFIG.unknown;
              return (
                <motion.div
                  key={server.id}
                  layout
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className={cn(
                    CARD_SURFACE, "p-4 transition-colors",
                    server.enabled
                      ? "hover:border-muted-foreground/30"
                      : "bg-muted/40"
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", statusCfg.bg, statusCfg.color)}>
                        {statusCfg.icon}
                      </div>
                      <div>
                        <h3 className="text-base font-medium text-foreground">{server.name}</h3>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                          <span className="text-xs text-muted-foreground flex items-center gap-1">
                            {transportIcon(server.transport)}
                            {server.transport}
                          </span>
                          {server.category && (
                            <span className="text-xs text-muted-foreground">
                              {CATEGORY_LABELS[server.category] || server.category}
                            </span>
                          )}
                          {server.command && (
                            <span className="text-xs text-muted-foreground/80 font-mono truncate max-w-[200px]">
                              {server.command}
                            </span>
                          )}
                          {server.url && (
                            <span className="text-xs text-muted-foreground/80 font-mono truncate max-w-[260px]">
                              {server.url}
                            </span>
                          )}
                          <span className="text-[11px] text-muted-foreground/60 font-mono">
                            {server.id}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {/* Status badge */}
                      <Status tone={server.status === "online" ? "success" : server.status === "offline" ? "danger" : server.status === "degraded" ? "warning" : "neutral"}>{statusCfg.label}</Status>

                      {(server.transport === 'sse' || server.transport === 'http') && (
                        oauthStatus[server.id]?.connected ? (
                          <>
                            <span className="text-xs text-status-success">OAuth connected</span>
                            <button
                              type="button"
                              disabled={oauthBusyId === server.id}
                              onClick={() => void handleOAuthDisconnect(server)}
                              className="text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                            >
                              Disconnect OAuth
                            </button>
                          </>
                        ) : (
                          <>
                            {oauthStatus[server.id]?.expired && (
                              <span className="text-xs text-status-warning">OAuth expired</span>
                            )}
                            {oauthStatus[server.id]?.error && (
                              <span role="alert" className="text-xs text-destructive">{oauthStatus[server.id].error}</span>
                            )}
                            {oauthStatus[server.id] && !oauthStatus[server.id].registered && (
                              <span className="text-xs text-muted-foreground">OAuth not registered</span>
                            )}
                            <button
                              type="button"
                              disabled={oauthBusyId === server.id}
                              onClick={() => void handleOAuthConnect(server)}
                              className="text-xs font-medium text-primary hover:underline disabled:opacity-50"
                            >
                              Connect OAuth
                            </button>
                          </>
                        )
                      )}

                      <Switch
                        aria-label={`${server.name}: Enabled`}
                        disabled={!canWrite}
                        checked={server.enabled}
                        onCheckedChange={enabled => void handleToggleEnabled(server.id, enabled)}
                      />

                      {/* Actions */}
                      <button
                        aria-label={`Edit ${server.name}`}
                        disabled={!canWrite}
                        title={canWrite ? undefined : 'Only administrators can edit connectors'}
                        onClick={() => handleEdit(server)}
                        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button
                        aria-label={`Delete ${server.name}`}
                        disabled={!canWrite}
                        title={canWrite ? undefined : 'Only administrators can delete connectors'}
                        onClick={() => setDeleteTarget(server)}
                        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {server.description && (
                    <p className="text-sm text-muted-foreground mt-3 ml-12">{server.description}</p>
                  )}
                  {server.lastCheck && (
                    <p className="text-xs text-muted-foreground/80 mt-1 ml-12">
                      Last checked: {new Date(server.lastCheck).toLocaleString()}
                    </p>
                  )}
                </motion.div>
              );
            })}
          </AnimatePresence>

          {servers.length === 0 && (
            <EmptyState icon={<Server />} title={t("ui_management.mcp_empty", "No MCP servers configured")} description={t("ui_management.mcp_empty_hint", "Add a server to get started.")} />
          )}
        </div>

        <AsyncConfirmDialog open={deleteTarget !== null} onOpenChange={open => { if (!open) setDeleteTarget(null); }}
          title={t('ui_management.delete_mcp', 'Delete MCP server')}
          description={t('ui_management.delete_mcp_desc', { name: deleteTarget?.name ?? '', defaultValue: 'Delete "{{name}}"? This cannot be undone.' })}
          cancelLabel={t('common.cancel', 'Cancel')} confirmLabel={t('common.delete', 'Delete')}
          errorMessage={t('ui_management.delete_failed', 'Deletion failed. Please try again.')}
          onConfirm={handleDelete} />

        {/* Form Modal */}
        <Dialog open={showForm} onOpenChange={setShowForm}>
          <DialogContent className="max-w-lg max-w-[calc(100%_-_2rem)] sm:max-w-lg max-h-[90vh] overflow-y-auto" aria-describedby={undefined}>
                  <DialogHeader className="pr-8 text-left border-b border-border pb-3">
                    <DialogTitle>
                      {editingId ? 'Edit MCP Server' : 'Add MCP Server'}
                    </DialogTitle>
                  </DialogHeader>

                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">Name *</label>
                      <Input
                        value={formData.name}
                        onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                        className="h-10 rounded-xl text-sm"
                        placeholder="e.g., Issue Tracker"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">Description</label>
                      <Textarea
                        value={formData.description}
                        onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm focus-visible:ring-1 focus-visible:ring-ring outline-none resize-y"
                        rows={2}
                        placeholder="Server description..."
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">Category</label>
                        <Select value={formData.category} onValueChange={value => setFormData({ ...formData, category: value })}>
                          <SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger>
                          <SelectContent align="start">
                          {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                            <SelectItem key={key} value={key}>{label}</SelectItem>
                          ))}
                        </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-foreground mb-1">Transport</label>
                        <Select value={formData.transport} onValueChange={value => setFormData({ ...formData, transport: value })}>
                          <SelectTrigger aria-label="Transport"><SelectValue /></SelectTrigger>
                          <SelectContent align="start">
                          <SelectItem value="stdio">stdio</SelectItem>
                          <SelectItem value="sse">sse</SelectItem>
                          <SelectItem value="http">http</SelectItem>
                        </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {(formData.transport === 'sse' || formData.transport === 'http') ? (
                      <>
                        <div>
                          <label className="block text-sm font-medium text-foreground mb-1">URL *</label>
                          <Input
                            value={formData.url}
                            onChange={(e) => setFormData({ ...formData, url: e.target.value })}
                            className="h-10 rounded-xl font-mono text-sm"
                            placeholder={formData.transport === 'sse' ? 'https://mcp.example.com/sse' : 'https://mcp.example.com/mcp'}
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-foreground mb-1">Headers (JSON)</label>
                          <Textarea
                            value={formData.headers}
                            onChange={(e) => setFormData({ ...formData, headers: e.target.value })}
                            className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm font-mono focus-visible:ring-1 focus-visible:ring-ring outline-none resize-y"
                            rows={3}
                            placeholder='{"Authorization": "Bearer ${OCEAN_CONNECTOR_SERVICE_TOKEN}"}'
                          />
                          <p className="mt-1 text-xs text-muted-foreground">
                            Stored values are masked; leave the mask unchanged to keep a value. Placeholders may only reference {'${OCEAN_CONNECTOR_*}'} gateway variables.
                          </p>
                        </div>
                      </>
                    ) : (
                      <>
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">Command</label>
                      <Input
                        value={formData.command}
                        onChange={(e) => setFormData({ ...formData, command: e.target.value })}
                        className="h-10 rounded-xl font-mono text-sm"
                        placeholder="node"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">Args (JSON)</label>
                      <Textarea
                        value={formData.args}
                        onChange={(e) => setFormData({ ...formData, args: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm font-mono focus-visible:ring-1 focus-visible:ring-ring outline-none resize-y"
                        rows={2}
                        placeholder='["/path/to/your-mcp-server.js"]'
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">Env (JSON)</label>
                      <Textarea
                        value={formData.env}
                        onChange={(e) => setFormData({ ...formData, env: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm font-mono focus-visible:ring-1 focus-visible:ring-ring outline-none resize-y"
                        rows={3}
                        placeholder='{"SERVICE_BASE_URL": "${OCEAN_CONNECTOR_SERVICE_BASE_URL}"}'
                      />
                      <p className="mt-1 text-xs text-muted-foreground">
                        Stored values are masked; leave the mask unchanged to keep a value. Placeholders may only reference {'${OCEAN_CONNECTOR_*}'} gateway variables.
                      </p>
                    </div>
                      </>
                    )}
                    {formError && (
                      <p role="alert" className="text-sm text-destructive">{formError}</p>
                    )}
                  </div>

                  <DialogFooter className={cn(CONFIRM_DIALOG_FOOTER, "border-t border-border pt-3")}>
                    <button
                      onClick={() => setShowForm(false)}
                      className={CONFIRM_CANCEL}
                    >
                      Cancel
                    </button>
                    <Button
                      type="button"
                      onClick={handleSave}
                      className="shadow-none"
                    >
                      <Save className="w-4 h-4" />
                      {editingId ? 'Update' : 'Create'}
                    </Button>
                  </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Import Skill Modal */}
        <Dialog open={showImportModal} onOpenChange={setShowImportModal}>
          <DialogContent className="max-w-md max-w-[calc(100%_-_2rem)] sm:max-w-md max-h-[90vh] overflow-y-auto">
                  <DialogHeader className="pr-8 text-left border-b border-border pb-3">
                    <DialogTitle>
                      Import Skill
                    </DialogTitle>
                    <DialogDescription>Import skills from external sources</DialogDescription>
                  </DialogHeader>

                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">Source</label>
                      <Select value={importSource} onValueChange={value => setImportSource(value)}>
                          <SelectTrigger aria-label="Source"><SelectValue /></SelectTrigger>
                          <SelectContent align="start">
                        <SelectItem value="openclaw-hub">OpenClaw Hub</SelectItem>
                        <SelectItem value="claude-code">Claude Code Skill</SelectItem>
                        <SelectItem value="git">Git Repository</SelectItem>
                        <SelectItem value="local">Local File</SelectItem>
                      </SelectContent>
                        </Select>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">
                        {importSource === 'git' ? 'Repository URL' : importSource === 'local' ? 'SKILL.md Content' : importSource === 'openclaw-hub' ? 'Skill ID' : 'Local Path'}
                      </label>
                      {importSource === 'local' ? (
                        <Textarea
                          value={importUrl}
                          onChange={(e) => setImportUrl(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm font-mono focus-visible:ring-1 focus-visible:ring-ring outline-none resize-y"
                          rows={4}
                          placeholder='---&#10;name: my-skill&#10;description: "My custom skill"&#10;---&#10;&#10;# Instructions...'
                        />
                      ) : (
                        <Input
                          value={importUrl}
                          onChange={(e) => setImportUrl(e.target.value)}
                          className="text-sm"
                          placeholder={importSource === 'openclaw-hub' ? 'e.g., summarize-issue' : importSource === 'git' ? 'https://github.com/user/skill-repo' : '/path/to/skill'}
                        />
                      )}
                    </div>
                  </div>

                  <DialogFooter className={cn(CONFIRM_DIALOG_FOOTER, "border-t border-border pt-3")}>
                    <button
                      onClick={() => setShowImportModal(false)}
                      className={CONFIRM_CANCEL}
                    >
                      Cancel
                    </button>
                    <Button
                      type="button"
                      onClick={handleImportSkill}
                      className="shadow-none"
                    >
                      <Globe className="w-4 h-4" />
                      Import
                    </Button>
                  </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Toast Notification */}
        <AnimatePresence>
          {toast && (
            <motion.div
              initial={{ opacity: 0, y: -20, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -20, scale: 0.95 }}
              className={cn(UI_LAYER.toast, "fixed top-6 right-6 max-w-[calc(100vw-3rem)]")}
            >
              <Toast tone={toast.type}>{toast.message}</Toast>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
