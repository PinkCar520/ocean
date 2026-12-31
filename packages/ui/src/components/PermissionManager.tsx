import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import {
  Shield, Plus, Trash2, Save, RotateCcw, Check,
  CheckCircle2, XCircle, AlertCircle, Unlock,
  Settings2, Info, Ban, HelpCircle
} from 'lucide-react';
import { cn } from '../lib/utils';
import { api } from '../lib/api-client';
import { Input } from './ui/input';
import { BypassPermissionDialog } from './BypassPermissionDialog';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from './ui/select';
import { Skeleton } from './ui/skeleton';

// ──────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────

type PermissionAction = 'allow' | 'deny' | 'ask';
type PermissionMode = 'manual' | 'auto' | 'bypass';

interface PermissionRule {
  action: PermissionAction;
  pattern: string;
  comment?: string;
}

interface ClassifierSettings {
  enabled: boolean;
  shadow: boolean;
  model: string;
  timeoutMs: string;
  hardDeny: string;
  softDeny: string;
  allow: string;
}

interface PermissionSettings {
  mode: PermissionMode;
  maxMcpOutputTokens: number;
  rules: PermissionRule[];
  allow: string[];
  deny: string[];
  ask: string[];
  classifier: ClassifierSettings;
}

interface EffectiveRule extends PermissionRule {
  skill?: string;
  source: 'user' | 'managed';
}

interface EffectiveSettings {
  mode: PermissionMode;
  allowManagedPermissionRulesOnly: boolean;
  classifierManaged: boolean;
  rules: EffectiveRule[];
}

const DEFAULT_SETTINGS: PermissionSettings = {
  mode: 'auto',
  maxMcpOutputTokens: 25000,
  rules: [],
  allow: [],
  deny: [],
  ask: [],
  classifier: { enabled: true, shadow: false, model: '', timeoutMs: '', hardDeny: '', softDeny: '', allow: '' },
};

const ACTION_COLORS: Record<PermissionAction, { bg: string; text: string; icon: React.ReactNode }> = {
  allow: {
    bg: 'bg-status-success-tint/10',
    text: 'text-status-success',
    icon: <CheckCircle2 className="size-4" />,
  },
  deny: {
    bg: 'bg-destructive/10',
    text: 'text-destructive',
    icon: <Ban className="size-4" />,
  },
  ask: {
    bg: 'bg-status-warning-tint/10',
    text: 'text-status-warning',
    icon: <AlertCircle className="size-4" />,
  },
};

// ──────────────────────────────────────────────
// Main Component
// ──────────────────────────────────────────────

export function PermissionManager({ token, onModeSaved }: {
  token?: string | null;
  /** Settings mode is the new-session default (#2); hosts update state. */
  onModeSaved?: (mode: PermissionMode) => void;
}) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<PermissionSettings>(DEFAULT_SETTINGS);
  const [bypassConfirmationOpen, setBypassConfirmationOpen] = useState(false);
  // Raw user layer as stored (unknown fields preserved on save), the
  // optimistic-concurrency version, and the read-only effective view
  // (user layer under administrator managed settings).
  const [rawUser, setRawUser] = useState<Record<string, unknown>>({});
  const [version, setVersion] = useState(0);
  const [effective, setEffective] = useState<EffectiveSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingRule, setEditingRule] = useState<number | null>(null);
  const [newRule, setNewRule] = useState<PermissionRule>({ action: 'ask', pattern: '', comment: '' });
  const [showNewRuleForm, setShowNewRuleForm] = useState(false);
  const [testTool, setTestTool] = useState('');
  const [testResult, setTestResult] = useState<PermissionAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchSettings();
  }, [token]);

  const fetchSettings = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.get<any>('/api/permissions/settings');
      const user = (data.user ?? {}) as Record<string, any>;
      setRawUser(user);
      setVersion(typeof data.version === 'number' ? data.version : 0);
      setEffective(data.effective ? {
        mode: data.effective.mode,
        allowManagedPermissionRulesOnly: data.effective.allowManagedPermissionRulesOnly === true,
        classifierManaged: data.effective.classifierManaged === true,
        rules: data.effective.rules || [],
      } : null);
      // Edit only the caller's own user layer; managed rules stay read-only
      // in the effective view and are never written back (no flattening).
      setSettings({
        mode: user.mode === 'auto' || user.mode === 'bypass' || user.mode === 'manual'
          ? user.mode
          : (data.effective?.mode ?? 'auto'),
        maxMcpOutputTokens: user.maxMcpOutputTokens || data.effective?.maxMcpOutputTokens || 25000,
        rules: user.rules || [],
        allow: user.allow || [],
        deny: user.deny || [],
        ask: user.ask || [],
        classifier: {
          enabled: user.classifier?.enabled !== false,
          shadow: user.classifier?.shadow === true,
          model: typeof user.classifier?.model === 'string' ? user.classifier.model : '',
          timeoutMs: typeof user.classifier?.timeoutMs === 'number' ? String(user.classifier.timeoutMs) : '',
          hardDeny: Array.isArray(user.classifier?.hardDeny) ? user.classifier.hardDeny.join('\n') : '',
          softDeny: Array.isArray(user.classifier?.softDeny) ? user.classifier.softDeny.join('\n') : '',
          allow: Array.isArray(user.classifier?.allow) ? user.classifier.allow.join('\n') : '',
        },
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  };

  const saveSettings = async () => {
    setSaving(true);
    setError(null);
    try {
      const lines = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean);
      const timeoutMs = settings.classifier.timeoutMs.trim()
        ? Number(settings.classifier.timeoutMs) : undefined;
      if (timeoutMs !== undefined
          && (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000)) {
        setError(t('permissions.classifier.timeout_invalid'));
        setSaving(false);
        return;
      }
      const { classifier, ...restSettings } = settings;
      // Managed classifier wins server-side; don't write an ineffective
      // user-layer copy while the fieldset is disabled.
      const patch = { ...rawUser, ...restSettings,
        ...(effective?.classifierManaged ? {} : { classifier: {
          enabled: classifier.enabled,
          shadow: classifier.shadow,
          ...(classifier.model.trim() ? { model: classifier.model.trim().slice(0, 200) } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          hardDeny: lines(classifier.hardDeny),
          softDeny: lines(classifier.softDeny),
          allow: lines(classifier.allow),
        } }) };
      const saved = await api.post<any>('/api/permissions/settings', {
        patch, expectedVersion: version,
      });
      if (typeof saved?.version === 'number') setVersion(saved.version);
      onModeSaved?.(settings.mode);
      await fetchSettings();
    } catch (err: any) {
      setError(err.status === 409
        ? t('permissions.conflict', 'Settings changed elsewhere. Refresh to load the latest version before saving.')
        : err.message);
    } finally {
      setSaving(false);
    }
  };

  const testEvaluate = async () => {
    if (!testTool.trim()) return;
    try {
      const data = await api.get<any>(`/api/permissions/evaluate?toolName=${encodeURIComponent(testTool)}`);
      setTestResult(data.action);
    } catch {
      setTestResult(null);
    }
  };

  const addRule = () => {
    if (!newRule.pattern.trim()) return;
    setSettings({ ...settings, rules: [...settings.rules, { ...newRule }] });
    setNewRule({ action: 'ask', pattern: '', comment: '' });
    setShowNewRuleForm(false);
  };

  const removeRule = (index: number) => {
    setSettings({ ...settings, rules: settings.rules.filter((_, i) => i !== index) });
  };

  const updateRule = (index: number, updates: Partial<PermissionRule>) => {
    setSettings({
      ...settings,
      rules: settings.rules.map((r, i) => (i === index ? { ...r, ...updates } : r)),
    });
  };

  const addPatternToCategory = (category: 'allow' | 'deny' | 'ask', pattern: string) => {
    if (!pattern.trim()) return;
    setSettings({ ...settings, [category]: [...(settings[category] as string[]), pattern] });
  };

  const removePatternFromCategory = (category: 'allow' | 'deny' | 'ask', index: number) => {
    setSettings({
      ...settings,
      [category]: (settings[category] as string[]).filter((_, i) => i !== index),
    });
  };

  // Mode config (localized)
  const MODE_CONFIG: Record<PermissionMode, { label: string; icon: React.ReactNode; color: string; description: string }> = {
    manual: {
      label: t('approval_center.mode_ask_title'),
      icon: <HelpCircle className="w-4 h-4" />,
      color: 'text-status-info',
      description: t('approval_center.mode_ask_desc'),
    },
    auto: {
      label: t('approval_center.mode_ondemand_title'),
      icon: <Unlock className="w-4 h-4" />,
      color: 'text-status-success',
      description: t('approval_center.mode_ondemand_desc'),
    },
    bypass: {
      label: t('approval_center.mode_bypass_title'),
      icon: <AlertCircle className="w-4 h-4" />,
      color: 'text-destructive',
      description: t('approval_center.mode_bypass_desc'),
    },
  };

  // ──────────────────────────────────────────────
  // Render
  // ──────────────────────────────────────────────

  if (loading && !hasLoaded) {
    return (
      <div aria-busy="true" className="space-y-8 py-4">
        <p className="sr-only" role="status">{t('permissions.loading')}</p>
        <div className="flex items-center justify-between gap-4">
          <div className="grid gap-2">
            <Skeleton className="h-6 w-44" />
            <Skeleton className="h-4 w-64 max-w-full" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="size-9 rounded-xl" />
            <Skeleton className="h-9 w-24 rounded-xl" />
          </div>
        </div>
        <section className="space-y-4 rounded-2xl border border-border bg-card p-4">
          <Skeleton className="h-5 w-36" />
          <div className="grid gap-3 sm:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="grid gap-2 rounded-xl border border-border/50 p-3">
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-4/5" />
              </div>
            ))}
          </div>
        </section>
        {Array.from({ length: 3 }, (_, index) => (
          <section key={index} className="space-y-4 rounded-2xl border border-border bg-card p-4">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-full max-w-2xl" />
            <div className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-10 w-full rounded-lg" />
              <Skeleton className="h-10 w-full rounded-lg" />
            </div>
          </section>
        ))}
      </div>
    );
  }

  return (
    <div aria-busy={loading} className="space-y-8">
      {loading && <p className="sr-only" role="status">{t('permissions.loading')}</p>}
      <BypassPermissionDialog open={bypassConfirmationOpen}
        onOpenChange={setBypassConfirmationOpen}
        onConfirm={() => setSettings(current => ({ ...current, mode: 'bypass' }))} />
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xl font-medium tracking-tight text-foreground flex items-center gap-2">
            <Shield className="w-5 h-5 text-primary" />
            {t('permissions.title')}
          </h3>
          <p className="text-muted-foreground text-sm mt-1">
            {t('permissions.subtitle')}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={fetchSettings}
            className="px-3 py-2 text-sm font-medium text-muted-foreground bg-card border border-border/50 rounded-xl hover:bg-muted transition-all"
            title={t('permissions.refresh')}
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            onClick={saveSettings}
            disabled={saving}
            className="px-4 py-2 text-sm font-medium text-primary-foreground bg-primary rounded-xl hover:bg-primary/90 transition-all disabled:opacity-50 flex items-center gap-2"
          >
            <Save className="w-4 h-4" />
            {saving ? t('permissions.saving') : t('permissions.save')}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-destructive/10 border border-destructive/20 rounded-xl text-destructive text-sm flex items-center gap-2">
          <XCircle className="w-4 h-4" />
          {error}
        </div>
      )}

      {/* Mode Selection */}
      <section className="bg-card border border-border rounded-2xl p-4 space-y-4">
        <div className="flex items-center gap-2 mb-4">
          <Settings2 className="w-4 h-4 text-primary" />
          <h4 className="font-medium text-foreground">{t('permissions.mode.title')}</h4>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(['manual', 'auto', 'bypass'] as const).map((mode) => {
            const config = MODE_CONFIG[mode];
            const isActive = settings.mode === mode;
            return (
              <button
                key={mode}
                aria-pressed={isActive}
                onClick={() => {
                  if (mode === 'bypass' && !isActive) {
                    setBypassConfirmationOpen(true);
                  } else {
                    setSettings({ ...settings, mode });
                  }
                }}
                className={cn(
                  'p-3 rounded-xl border text-left transition-colors',
                  isActive
                    ? 'border-primary bg-primary/10'
                    : 'border-border/50 bg-card hover:border-primary/30'
                )}
              >
                <div className={cn('flex items-center gap-2 mb-1', config.color)}>
                  {config.icon}
                  <span className="font-medium text-sm">{config.label}</span>
                </div>
                <p className="text-xs text-muted-foreground">{config.description}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Auto classifier config (A10) */}
      <section className="bg-card border border-border rounded-2xl p-4 space-y-4">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-primary" />
          <h4 className="font-medium text-foreground">{t('permissions.classifier.title')}</h4>
        </div>
        <p className="text-xs text-muted-foreground">{t('permissions.classifier.hint')}</p>
        {effective?.classifierManaged && (
          <p className="text-xs text-muted-foreground">{t('permissions.classifier.managed')}</p>
        )}
        <fieldset disabled={effective?.classifierManaged === true} className="space-y-4">
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={settings.classifier.enabled}
                onChange={(e) => setSettings({ ...settings, classifier: { ...settings.classifier, enabled: e.target.checked } })} />
              {t('permissions.classifier.enabled')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={settings.classifier.shadow}
                onChange={(e) => setSettings({ ...settings, classifier: { ...settings.classifier, shadow: e.target.checked } })} />
              {t('permissions.classifier.shadow')}
            </label>
          </div>
          <div className="flex flex-wrap gap-4">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t('permissions.classifier.model')}</label>
              <Input value={settings.classifier.model} maxLength={200}
                placeholder={t('permissions.classifier.model_placeholder')}
                onChange={(e) => setSettings({ ...settings, classifier: { ...settings.classifier, model: e.target.value } })}
                className="w-56 h-9 text-sm font-mono" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t('permissions.classifier.timeout')}</label>
              <Input type="number" min={100} max={60000} value={settings.classifier.timeoutMs}
                placeholder="5000"
                onChange={(e) => setSettings({ ...settings, classifier: { ...settings.classifier, timeoutMs: e.target.value } })}
                className="w-32 h-9 text-sm" />
            </div>
          </div>
          {(['hardDeny', 'softDeny', 'allow'] as const).map((key) => (
            <div key={key} className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                {t(`permissions.classifier.${key}`)}
              </label>
              <textarea rows={2} value={settings.classifier[key]}
                placeholder={t('permissions.classifier.list_placeholder')}
                onChange={(e) => setSettings({ ...settings, classifier: { ...settings.classifier, [key]: e.target.value } })}
                className="w-full rounded-md border border-border bg-transparent p-2 text-xs font-mono" />
            </div>
          ))}
        </fieldset>
      </section>

      {/* Max MCP Output Tokens */}
      <section className="bg-card border border-border rounded-2xl p-4 space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Info className="w-4 h-4 text-primary" />
          <h4 className="font-medium text-foreground">{t('permissions.token_limit.title')}</h4>
        </div>
        <div className="flex items-center gap-4">
          <Input
            type="number"
            value={settings.maxMcpOutputTokens}
            onChange={(e) => setSettings({ ...settings, maxMcpOutputTokens: Number(e.target.value) })}
            className="w-32 h-9 shrink-0 text-sm"
          />
          <span className="text-xs text-muted-foreground">
            {t('permissions.token_limit.hint')}
          </span>
        </div>
      </section>

      {/* Category Patterns (allow/deny/ask shorthand) */}
      <section className="bg-card border border-border rounded-2xl p-4 space-y-4">
        <h4 className="font-medium text-foreground">{t('permissions.patterns.title')}</h4>
        <p className="text-xs text-muted-foreground">{t('permissions.patterns.hint')}</p>

        {(['allow', 'deny', 'ask'] as const).map((category) => (
          <CategoryPatternList
            key={category}
            category={category}
            patterns={settings[category] as string[]}
            onAdd={(p) => addPatternToCategory(category, p)}
            onRemove={(i) => removePatternFromCategory(category, i)}
          />
        ))}
      </section>

      {/* Detailed Rules */}
      <section className="bg-card border border-border rounded-2xl p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="font-medium text-foreground">{t('permissions.rules.title')}</h4>
            <p className="text-xs text-muted-foreground">{t('permissions.rules.hint')}</p>
          </div>
          <button
            onClick={() => setShowNewRuleForm(true)}
            className="px-3 py-1.5 text-sm font-medium text-primary border border-primary/30 rounded-lg hover:bg-primary/10 transition-all flex items-center gap-1.5"
          >
            <Plus className="size-4" />
            {t('permissions.rules.add')}
          </button>
        </div>

        {showNewRuleForm && (
          <div className="flex flex-wrap gap-2 items-end p-3 bg-muted rounded-xl">
            <div className="flex-1 space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t('permissions.rules.action')}</label>
              <Select value={newRule.action} onValueChange={value => setNewRule({ ...newRule, action: value as PermissionAction })}>
                <SelectTrigger aria-label={t('permissions.rules.action')} className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent align="start">
                <SelectItem value="allow">{t('permissions.actions.allow')}</SelectItem>
                <SelectItem value="deny">{t('permissions.actions.deny')}</SelectItem>
                <SelectItem value="ask">{t('permissions.actions.ask')}</SelectItem>
              </SelectContent>
              </Select>
            </div>
            <div className="flex-[2] space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t('permissions.rules.pattern')}</label>
              <Input
                value={newRule.pattern}
                onChange={(e) => setNewRule({ ...newRule, pattern: e.target.value })}
                placeholder={t('permissions.rules.pattern_placeholder')}
                className="w-full h-9 rounded-lg text-sm font-mono"
              />
            </div>
            <div className="flex-[2] space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t('permissions.rules.comment')}</label>
              <Input
                value={newRule.comment || ''}
                onChange={(e) => setNewRule({ ...newRule, comment: e.target.value })}
                placeholder={t('permissions.rules.comment_placeholder')}
                className="w-full h-9 rounded-lg text-sm"
              />
            </div>
            <button onClick={addRule} className="px-3 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium">
              {t('permissions.actions.allow')}
            </button>
            <button onClick={() => setShowNewRuleForm(false)} className="px-3 py-2 text-muted-foreground text-sm">
              {t('permissions.rules.cancel')}
            </button>
          </div>
        )}

        {settings.rules.length === 0 && !showNewRuleForm && (
          <div className="text-center py-8 text-muted-foreground text-sm">{t('permissions.rules.empty')}</div>
        )}

        <div className="space-y-2">
          {settings.rules.map((rule, index) => (
            <div key={index} className="flex items-center gap-3 p-3 bg-muted rounded-xl">
              {editingRule === index ? (
                <>
                  <Select value={rule.action} onValueChange={value => updateRule(index, { action: value as PermissionAction })}>
                <SelectTrigger aria-label={t('permissions.rules.action')} className="w-28 h-9"><SelectValue /></SelectTrigger>
                <SelectContent align="start">
                    <SelectItem value="allow">{t('permissions.actions.allow')}</SelectItem>
                    <SelectItem value="deny">{t('permissions.actions.deny')}</SelectItem>
                    <SelectItem value="ask">{t('permissions.actions.ask')}</SelectItem>
                  </SelectContent>
              </Select>
                  <Input
                    value={rule.pattern}
                    onChange={(e) => updateRule(index, { pattern: e.target.value })}
                    className="flex-1 min-w-0 h-9 text-sm font-mono"
                  />
                  <button
                    onClick={() => setEditingRule(null)}
                    className="px-2 py-1 bg-status-success-action text-white rounded text-xs font-medium flex items-center justify-center"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                </>
              ) : (
                <>
                  <span className={cn('px-2 py-1 rounded text-xs font-medium flex items-center gap-1', ACTION_COLORS[rule.action].bg, ACTION_COLORS[rule.action].text)}>
                    {ACTION_COLORS[rule.action].icon}
                    {t(`permissions.actions.${rule.action}`).toUpperCase()}
                  </span>
                  <code className="flex-1 text-sm font-mono text-foreground">{rule.pattern}</code>
                  {rule.comment && <span className="text-xs text-muted-foreground max-w-[200px] truncate">{rule.comment}</span>}
                  <button onClick={() => setEditingRule(index)} className="text-muted-foreground hover:text-primary">
                    <Settings2 className="size-4" />
                  </button>
                  <button onClick={() => removeRule(index)} className="text-status-danger hover:text-status-danger/80">
                    <Trash2 className="size-4" />
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Effective policy (read-only): user layer under managed settings */}
      {effective && (
        <section className="bg-card border border-border rounded-2xl p-4 space-y-3">
          <h4 className="font-medium text-foreground">
            {t('permissions.effective.title', 'Effective policy')}
          </h4>
          <p className="text-xs text-muted-foreground">
            {t('permissions.effective.mode', 'Effective mode')}: {effective.mode}
            {effective.allowManagedPermissionRulesOnly
              ? ` · ${t('permissions.effective.managed_only', 'Only administrator (managed) rules apply')}`
              : ''}
          </p>
          <div className="space-y-2">
            {effective.rules.filter(rule => rule.source === 'managed').map((rule, index) => (
              <div key={index} className="flex items-center gap-3 p-3 bg-muted rounded-xl opacity-80">
                <span className={cn('px-2 py-1 rounded text-xs font-medium flex items-center gap-1', ACTION_COLORS[rule.action].bg, ACTION_COLORS[rule.action].text)}>
                  {ACTION_COLORS[rule.action].icon}
                  {t(`permissions.actions.${rule.action}`).toUpperCase()}
                </span>
                <code className="flex-1 text-sm font-mono text-foreground">{rule.pattern}</code>
                <span className="text-xs text-muted-foreground">
                  {t('permissions.effective.managed_source', 'managed (read-only)')}
                </span>
              </div>
            ))}
            {effective.rules.every(rule => rule.source !== 'managed') && (
              <p className="text-xs text-muted-foreground">
                {t('permissions.effective.no_managed', 'No administrator (managed) rules.')}
              </p>
            )}
          </div>
        </section>
      )}

      {/* Test Tool Evaluation */}
      <section className="bg-card border border-border rounded-2xl p-4 space-y-4">
        <h4 className="font-medium text-foreground flex items-center gap-2">
          <Shield className="w-4 h-4 text-primary" />
          {t('permissions.test.title')}
        </h4>
        <div className="flex gap-2 items-end">
          <div className="flex-1 space-y-1">
            <label className="text-xs font-medium text-muted-foreground">{t('permissions.test.label')}</label>
            <Input
              value={testTool}
              onChange={(e) => { setTestTool(e.target.value); setTestResult(null); }}
              onKeyDown={(e) => e.key === 'Enter' && testEvaluate()}
              placeholder={t('permissions.test.placeholder')}
              className="w-full h-9 rounded-lg text-sm font-mono"
            />
          </div>
          <button
            onClick={testEvaluate}
            className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 transition-all"
          >
            {t('permissions.test.evaluate')}
          </button>
        </div>

        {testResult && (
          <div className={cn(
            'p-4 rounded-xl flex items-center gap-3',
            testResult === 'allow' && 'bg-status-success-tint/10 text-status-success',
            testResult === 'deny' && 'bg-status-danger-tint/10 text-status-danger',
            testResult === 'ask' && 'bg-status-warning-tint/10 text-status-warning',
          )}>
            {testResult === 'allow' && <CheckCircle2 className="w-5 h-5" />}
            {testResult === 'deny' && <XCircle className="w-5 h-5" />}
            {testResult === 'ask' && <AlertCircle className="w-5 h-5" />}
            <span className="font-medium">
              {t('permissions.test.result', { tool: testTool, action: t(`permissions.actions.${testResult}`).toUpperCase() })}
            </span>
          </div>
        )}
      </section>
    </div>
  );
}

// ──────────────────────────────────────────────
// Sub-Component: Category Pattern List
// ──────────────────────────────────────────────

function CategoryPatternList({
  category,
  patterns,
  onAdd,
  onRemove,
}: {
  category: 'allow' | 'deny' | 'ask';
  patterns: string[];
  onAdd: (pattern: string) => void;
  onRemove: (index: number) => void;
}) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const config = ACTION_COLORS[category];

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className={cn('px-2 py-0.5 rounded text-xs font-medium flex items-center gap-1', config.bg, config.text)}>
          {config.icon}
          {t(`permissions.actions.${category}`).toUpperCase()}
        </span>
      </div>
      <div className="flex gap-2">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && input.trim()) {
              onAdd(input.trim());
              setInput('');
            }
          }}
          placeholder={t('permissions.patterns.placeholder')}
          className="flex-1 min-w-0 h-9 text-sm font-mono"
        />
        <button
          onClick={() => { if (input.trim()) { onAdd(input.trim()); setInput(''); } }}
          className="px-3 py-2 text-sm font-medium text-primary border border-primary/30 rounded-lg hover:bg-primary/10"
        >
          {t('permissions.patterns.add')}
        </button>
      </div>
      {patterns.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-2">
          {patterns.map((p, i) => (
            <span
              key={i}
              className={cn(
                'px-2.5 py-1 rounded-lg text-xs font-mono flex items-center gap-1.5',
                config.bg, config.text
              )}
            >
              {p}
              <button onClick={() => onRemove(i)} className="hover:opacity-70">
                <XCircle className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
