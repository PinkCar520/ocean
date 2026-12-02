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
  status: string;
  lastCheck: string | null;
  enabled: boolean;
}

interface MCPServerFormData {
  name: string;
  description: string;
  category: string;
  transport: string;
  command: string;
  args: string;
  env: string;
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
  enabled: true,
};

const STATUS_CONFIG: Record<string, { icon: React.ReactNode; label: string; color: string; bg: string }> = {
  online: {
    icon: <CheckCircle2 className="w-4 h-4" />,
    label: 'Online',
    color: 'text-emerald-700 dark:text-emerald-400',
    bg: 'bg-emerald-500/10',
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
    color: 'text-amber-700 dark:text-amber-400',
    bg: 'bg-amber-500/10',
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
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formData, setFormData] = useState<MCPServerFormData>(emptyForm);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [spinKey, setSpinKey] = useState(0);
  const [syncSpinKey, setSyncSpinKey] = useState(0);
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
      setServers(data.data || []);
    } catch (err: any) {
      console.error('Failed to fetch MCP servers:', err.message);
    } finally {
      setLoading(false);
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

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this MCP server?')) return;
    try {
      await api.delete(`/api/mcp-servers/${id}`);
      setServers((prev) => prev.filter((s) => s.id !== id));
    } catch (err: any) {
      console.error('Delete failed:', err.message);
    }
  };

  const handleToggleEnabled = async (id: string, enabled: boolean) => {
    try {
      await api.put(`/api/mcp-servers/${id}`, { enabled });
      setServers((prev) => prev.map((s) => (s.id === id ? { ...s, enabled } : s)));
    } catch (err: any) {
      console.error('Toggle failed:', err.message);
    }
  };

  const handleEdit = (server: MCPServer) => {
    setEditingId(server.id);
    setFormData({
      name: server.name,
      description: server.description || '',
      category: server.category || 'pm',
      transport: server.transport,
      command: server.command || '',
      args: JSON.stringify(server.args || [], null, 2),
      env: JSON.stringify(server.env || {}, null, 2),
      enabled: server.enabled,
    });
    setShowForm(true);
  };

  const handleNew = () => {
    setEditingId(null);
    setFormData(emptyForm);
    setShowForm(true);
  };

  const handleSave = async () => {
    const payload = {
      ...formData,
      args: (() => { try { return JSON.parse(formData.args); } catch { return []; } })(),
      env: (() => { try { return JSON.parse(formData.env); } catch { return {}; } })(),
    };

    try {
      if (editingId) {
        const data = await api.put<any>(`/api/mcp-servers/${editingId}`, payload);
        setServers((prev) => prev.map((s) => (s.id === editingId ? data.data : s)));
      } else {
        const data = await api.post<any>('/api/mcp-servers', payload);
        setServers((prev) => [...prev, data.data]);
      }
      setShowForm(false);
    } catch (err: any) {
      console.error('Save failed:', err.message);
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
            <div key={i} className="p-6 rounded-2xl bg-muted animate-pulse h-24" />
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
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {/* Status badge */}
                      <span className={cn("inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium", statusCfg.bg, statusCfg.color)}>
                        {statusCfg.label}
                      </span>

                      {/* Enabled toggle */}
                      <button
                        type="button"
                        role="switch"
                        aria-label={`${server.name}: Enabled`}
                        aria-checked={server.enabled}
                        onClick={() => handleToggleEnabled(server.id, !server.enabled)}
                        className={cn(
                          "relative w-10 h-5 rounded-full transition-colors",
                          server.enabled ? "bg-primary" : "bg-border"
                        )}
                      >
                        <div className={cn(
                          "absolute top-0.5 w-4 h-4 rounded-full bg-card shadow-sm transition-transform",
                          server.enabled ? "left-[22px]" : "left-0.5"
                        )} />
                      </button>

                      {/* Actions */}
                      <button
                        aria-label={`Edit ${server.name}`}
                        onClick={() => handleEdit(server)}
                        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button
                        aria-label={`Delete ${server.name}`}
                        onClick={() => handleDelete(server.id)}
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
            <div className="text-center py-16 text-muted-foreground">
              <Server className="w-12 h-12 mx-auto mb-4 opacity-30" />
              <p className="text-lg font-medium">No MCP servers configured</p>
              <p className="text-sm mt-1">Click "Add Server" or "Sync from Config" to get started</p>
            </div>
          )}
        </div>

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
                        placeholder="e.g., ZenTao Bug Management"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">Description</label>
                      <textarea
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
                      <textarea
                        value={formData.args}
                        onChange={(e) => setFormData({ ...formData, args: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm font-mono focus-visible:ring-1 focus-visible:ring-ring outline-none resize-y"
                        rows={2}
                        placeholder='["../../../agents/mcp/mcp-zentao/dist/server.js"]'
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-foreground mb-1">Env (JSON)</label>
                      <textarea
                        value={formData.env}
                        onChange={(e) => setFormData({ ...formData, env: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm font-mono focus-visible:ring-1 focus-visible:ring-ring outline-none resize-y"
                        rows={3}
                        placeholder='{"ZENTAO_BASE_URL": "${ZENTAO_BASE_URL}"}'
                      />
                    </div>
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
                        <textarea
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
                          placeholder={importSource === 'openclaw-hub' ? 'e.g., fix-bug' : importSource === 'git' ? 'https://github.com/user/skill-repo' : '/path/to/skill'}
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
              className={cn(
                UI_LAYER.toast,
                "fixed top-6 right-6 px-3 py-2 rounded-xl bg-card border border-border shadow-[0_4px_24px_rgba(0,0,0,0.06)] flex items-center gap-2 text-[13px] font-medium",
                toast.type === 'success'
                  ? "text-foreground"
                  : "text-destructive"
              )}
            >
              {toast.type === 'success' ? (
                <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <XCircle className="size-4 text-destructive shrink-0" />
              )}
              {toast.message}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
