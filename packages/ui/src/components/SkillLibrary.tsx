import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, Loader2, Search, Server, LayoutGrid,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/utils';
import { api } from '../lib/api-client';
import { MCPServerManager } from './MCPServerManager';
import { useInstalledSkills } from '../lib/useInstalledSkills';
import { Card } from './ui/card';
import { Input } from './ui/input';
import { Skeleton } from './ui/skeleton';
import { SegmentedControl } from './ui/segmented-control';
import { EmptyState } from './ui/empty-state';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
  DialogFooter,
} from './ui/dialog';

type ExtensionState =
  | 'authorized' | 'unlockable' | 'pending_authorization' | 'needs_attention';
type FormFilter = 'all' | 'instruction' | 'protocol' | 'interface'
  | 'connection' | 'distribution';
type StateFilter = 'all' | ExtensionState;
type View = 'catalog' | 'custom';

interface Localized { 'zh-CN': string; en: string }

interface ExtensionItem {
  entity: {
    key: string;
    name: Localized;
    summary: Localized;
    publisher: string;
    verified: boolean;
    version: string;
    category?: string;
    keywords: string[];
    purpose: Localized;
    limitations?: Localized;
    permissions: {
      dataScopes: string[]; read: string[]; write: string[];
      actions: string[]; networkDomains: string[];
    };
    forms: Record<string, any>;
  };
  forms: string[];
  state: ExtensionState;
  stateReason?: string;
  sourceId?: string;
  grant?: {
    accountLabel?: string; accessTier: string; status: string;
    authMethod: string; tokenHint?: string; expiresAt?: string;
  };
  install?: { enabled: boolean; health: string; syncState: string };
}

const STATE_STYLE: Record<ExtensionState, string> = {
  authorized: 'text-status-success',
  unlockable: 'text-muted-foreground',
  pending_authorization: 'text-muted-foreground',
  needs_attention: 'text-status-warning',
};

export function ExploreExtensions({
  resourceClient = api,
  token,
  onMainTabChange,
  localSkills,
  skillActions,
}: {
  resourceClient?: typeof api;
  token?: string | null;
  onMainTabChange?: (tab: string) => void;
  initialSkills?: unknown;
  initialStats?: unknown;
  localSkills?: Array<{ name: string; description: string; source?: string }>;
  skillActions?: {
    install: (id: string) => Promise<any>;
    uninstall: (id: string) => Promise<any>;
  };
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language?.startsWith('zh') ? 'zh-CN' : 'en';
  const [view, setView] = useState<View>('catalog');
  const [items, setItems] = useState<ExtensionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [formFilter, setFormFilter] = useState<FormFilter>('all');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tokenValue, setTokenValue] = useState('');
  const [accessTier, setAccessTier] = useState<'read' | 'write' | 'action'>('read');
  const { fetchInstalledSkills } = useInstalledSkills(resourceClient);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const data = await resourceClient.get<any>('/api/extensions');
      setItems(data.data ?? []);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [resourceClient]);

  useEffect(() => { void reload(); }, [reload, token]);
  useEffect(() => {
    const onFocus = () => { void reload(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  const selected = items.find((item) => item.entity.key === selectedKey);

  const filtered = useMemo(() => items.filter((item) => {
    if (formFilter !== 'all' && !item.forms.includes(formFilter)) return false;
    if (stateFilter !== 'all' && item.state !== stateFilter) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return [
      item.entity.key, item.entity.name['zh-CN'], item.entity.name.en,
      item.entity.summary['zh-CN'], item.entity.summary.en,
      ...item.entity.keywords,
    ].join(' ').toLowerCase().includes(q);
  }), [items, formFilter, stateFilter, searchQuery]);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busyKey) return;
    setBusyKey(key);
    setActionError(null);
    try {
      await action();
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const connectOAuth = (item: ExtensionItem) => run(item.entity.key, async () => {
    const popup = window.open('about:blank', '_blank');
    try {
      const data = await resourceClient.post<any>(
        `/api/extensions/${encodeURIComponent(item.entity.key)}/connect/oauth`,
        { accessTier },
      );
      const url = data.data?.authorizationUrl;
      if (!url) throw new Error(t('explore.connect_failed', 'Connection failed'));
      if (popup) popup.location.href = url;
      else window.location.href = url;
    } catch (err) {
      popup?.close();
      throw err;
    }
  });

  const connectToken = (item: ExtensionItem) => run(item.entity.key, async () => {
    await resourceClient.post<any>(
      `/api/extensions/${encodeURIComponent(item.entity.key)}/connect/token`,
      { token: tokenValue, accessTier },
    );
    setTokenValue('');
  });

  const revoke = (item: ExtensionItem) => run(item.entity.key, async () => {
    await resourceClient.delete<any>(
      `/api/extensions/${encodeURIComponent(item.entity.key)}/grant`,
    );
  });

  const toggleInstall = (item: ExtensionItem) => run(item.entity.key, async () => {
    const enabled = !(item.install?.enabled ?? true);
    await resourceClient.put<any>(
      `/api/extensions/${encodeURIComponent(item.entity.key)}/install`,
      { enabled },
    );
  });

  const toggleSkill = (item: ExtensionItem) => run(item.entity.key, async () => {
    if (!item.sourceId) return;
    if (item.state === 'authorized') {
      if (skillActions) await skillActions.uninstall(item.sourceId);
      else await resourceClient.delete<any>(`/api/skills/${item.sourceId}/install`);
    } else if (skillActions) {
      await skillActions.install(item.sourceId);
    } else {
      await resourceClient.post<any>(`/api/skills/${item.sourceId}/install`);
    }
    fetchInstalledSkills();
  });

  const formFilters: Array<{ id: FormFilter; label: string }> = [
    { id: 'all', label: t('explore.filters.all', 'All') },
    { id: 'instruction', label: t('explore.forms.instruction', 'Skills') },
    { id: 'connection', label: t('explore.forms.connection', 'Connectors') },
    { id: 'protocol', label: t('explore.forms.protocol', 'Protocol') },
    { id: 'distribution', label: t('explore.forms.distribution', 'Packages') },
  ];
  const stateFilters: Array<{ id: StateFilter; label: string }> = [
    { id: 'all', label: t('explore.filters.all_states', 'All states') },
    { id: 'authorized', label: t('explore.states.authorized', 'Authorized') },
    { id: 'unlockable', label: t('explore.states.unlockable', 'Available') },
    { id: 'pending_authorization', label: t('explore.states.pending_authorization', 'Needs authorization') },
    { id: 'needs_attention', label: t('explore.states.needs_attention', 'Needs attention') },
  ];

  const primaryAction = (item: ExtensionItem) => {
    const busy = busyKey === item.entity.key;
    if (busy) return <Loader2 className="size-4 animate-spin" />;
    if (item.forms.includes('instruction') && item.sourceId) {
      return item.state === 'authorized'
        ? t('library.actions.installed', 'Installed')
        : t('library.common.install', 'Install');
    }
    if (item.state === 'authorized') {
      return (
        <span className="inline-flex items-center gap-1">
          <CheckCircle2 className="size-4" />
          {t('explore.states.authorized', 'Authorized')}
        </span>
      );
    }
    if (item.state === 'needs_attention') {
      return (
        <span className="inline-flex items-center gap-1">
          <AlertTriangle className="size-4" />
          {t('explore.states.needs_attention', 'Needs attention')}
        </span>
      );
    }
    return t('explore.connect', 'Connect');
  };

  return (
    <div className="flex-1 overflow-y-auto bg-background p-6 font-sans text-foreground sm:p-10">
      <div className="mx-auto w-full max-w-[1400px]">
        <section className="mb-6">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <h2 className="text-2xl font-medium tracking-tight">
              {t('explore.title', 'Explore')}
            </h2>
            <SegmentedControl<View>
              variant="content"
              aria-label={t('explore.navigation', 'Explore navigation')}
              value={view}
              options={[
                {
                  value: 'catalog',
                  label: <><LayoutGrid className="size-4 shrink-0" />{t('explore.catalog', 'Catalog')}</>,
                },
                {
                  value: 'custom',
                  label: <><Server className="size-4 shrink-0" />{t('explore.custom_servers', 'Custom servers')}</>,
                },
              ]}
              onValueChange={setView}
            />
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {t('explore.description', 'Discover, connect and manage extensions in one place.')}
          </p>
        </section>

        {view === 'custom' ? (
          <MCPServerManager token={token} hideHeader />
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <div className="relative min-w-0 flex-1 sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="text"
                  aria-label={t('explore.search', 'Search extensions')}
                  placeholder={t('explore.search', 'Search extensions')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-9 rounded-xl pl-9 pr-4"
                />
              </div>
              <span className="text-xs text-muted-foreground">
                {t('explore.count', '{{count}} extensions', { count: filtered.length })}
              </span>
            </div>
            <div className="mb-2 flex flex-wrap gap-2">
              {formFilters.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  aria-pressed={formFilter === filter.id}
                  onClick={() => setFormFilter(filter.id)}
                  className={cn(
                    'inline-flex h-8 items-center rounded-lg px-3 text-sm focus-visible:outline-2 focus-visible:outline-primary',
                    formFilter === filter.id
                      ? 'bg-muted font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  {filter.label}
                </button>
              ))}
            </div>
            <div className="mb-5 flex flex-wrap gap-2">
              {stateFilters.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  aria-pressed={stateFilter === filter.id}
                  onClick={() => setStateFilter(filter.id)}
                  className={cn(
                    'inline-flex h-8 items-center rounded-lg px-3 text-sm focus-visible:outline-2 focus-visible:outline-primary',
                    stateFilter === filter.id
                      ? 'bg-muted font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  {filter.label}
                </button>
              ))}
            </div>

            {loadError && !loading && (
              <div role="alert" className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                <span>{t('explore.load_failed', 'Failed to load extensions')}: {loadError}</span>
                <button type="button" className="shrink-0 underline" onClick={() => void reload()}>
                  {t('app_status.retry', 'Retry')}
                </button>
              </div>
            )}
            {actionError && (
              <div role="alert" className="mb-5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {actionError}
              </div>
            )}

            {(localSkills?.length ?? 0) > 0 && (
              <section className="mb-5">
                <h3 className="mb-3 text-sm font-medium text-muted-foreground">
                  {t('explore.local_skills', 'Local skills')}
                </h3>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4">
                  {localSkills!.map((skill) => (
                    <Card key={skill.name} className="p-4">
                      <h4 className="truncate text-base font-medium">{skill.name}</h4>
                      <p className="mt-2 line-clamp-2 text-[13px] leading-5 text-muted-foreground">
                        {skill.description}
                      </p>
                      <span className="mt-3 inline-block text-xs text-muted-foreground">
                        {t('library.source_labels.local', 'Local')}
                        {skill.source ? ` · ${skill.source}` : ''}
                      </span>
                    </Card>
                  ))}
                </div>
              </section>
            )}

            {loading ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Card key={i} className="p-4">
                    <Skeleton className="h-4 w-1/2 rounded" />
                    <Skeleton className="mt-3 h-3 w-full rounded" />
                    <Skeleton className="mt-2 h-3 w-3/4 rounded" />
                  </Card>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4">
                {filtered.map((item) => (
                  <Card
                    key={item.entity.key}
                    className="flex h-full cursor-pointer flex-col p-4 transition-colors hover:border-muted-foreground/40"
                    onClick={() => { setSelectedKey(item.entity.key); setActionError(null); setTokenValue(''); setAccessTier('read'); }}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-base font-medium uppercase text-muted-foreground">
                        {item.entity.name[lang].charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <h3 className="truncate text-base font-medium">
                          {item.entity.name[lang]}
                        </h3>
                        <p className="truncate text-xs text-muted-foreground">
                          {item.entity.publisher}
                          {item.entity.verified ? ` · ${t('explore.verified', 'Verified')}` : ''}
                          {` · v${item.entity.version}`}
                        </p>
                      </div>
                    </div>
                    <p className="mt-3 line-clamp-2 min-h-[2.5rem] flex-1 text-[13px] leading-5 text-muted-foreground">
                      {item.entity.summary[lang]}
                    </p>
                    {item.state === 'needs_attention' && item.stateReason && (
                      <p className="mt-2 text-xs text-status-warning">
                        {t(`explore.reasons.${item.stateReason}`, item.stateReason)}
                      </p>
                    )}
                    <div className="mt-4 flex items-center justify-between gap-2">
                      <span className={cn('text-xs', STATE_STYLE[item.state])}>
                        {t(`explore.states.${item.state}`, item.state)}
                      </span>
                      <button
                        type="button"
                        disabled={busyKey === item.entity.key}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (item.forms.includes('instruction') && item.sourceId) {
                            void toggleSkill(item);
                          } else {
                            setSelectedKey(item.entity.key);
                          }
                        }}
                        className="inline-flex min-h-7 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-muted px-2 text-xs font-medium text-foreground enabled:hover:bg-muted-foreground/15 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        {primaryAction(item)}
                      </button>
                    </div>
                  </Card>
                ))}
                {filtered.length === 0 && !loadError && (
                  <EmptyState
                    className="col-span-full"
                    icon={<Search />}
                    title={searchQuery
                      ? t('explore.no_results', 'No matching extensions')
                      : t('explore.empty', 'No extensions yet')}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>

      <Dialog
        open={selected !== undefined}
        onOpenChange={(open) => { if (!open) setSelectedKey(null); }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle>{selected.entity.name[lang]}</DialogTitle>
                <DialogDescription>
                  {selected.entity.summary[lang]}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <p className="text-muted-foreground">
                  {selected.entity.purpose[lang]}
                </p>
                {selected.entity.limitations && (
                  <p className="text-muted-foreground">
                    {selected.entity.limitations[lang]}
                  </p>
                )}
                <dl className="space-y-2">
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{t('explore.detail.publisher', 'Publisher')}</dt>
                    <dd>{selected.entity.publisher}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{t('explore.detail.version', 'Version')}</dt>
                    <dd>{selected.entity.version}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{t('explore.detail.state', 'State')}</dt>
                    <dd className={STATE_STYLE[selected.state]}>
                      {t(`explore.states.${selected.state}`, selected.state)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{t('explore.detail.forms', 'Forms')}</dt>
                    <dd>{selected.forms.map((form) => t(`explore.forms.${form}`, form)).join(' · ')}</dd>
                  </div>
                  {selected.grant?.accountLabel && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">{t('explore.detail.account', 'Account')}</dt>
                      <dd>{selected.grant.accountLabel}</dd>
                    </div>
                  )}
                  {selected.grant?.tokenHint && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">{t('explore.detail.token', 'Token')}</dt>
                      <dd>····{selected.grant.tokenHint}</dd>
                    </div>
                  )}
                </dl>
                {(selected.entity.permissions.read.length > 0
                  || selected.entity.permissions.write.length > 0) && (
                  <div>
                    <h4 className="mb-1 font-medium">
                      {t('explore.detail.permissions', 'Permissions')}
                    </h4>
                    {selected.entity.permissions.read.length > 0 && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.read', 'Reads')}: {selected.entity.permissions.read.join(', ')}
                      </p>
                    )}
                    {selected.entity.permissions.write.length > 0 && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.write', 'Writes')}: {selected.entity.permissions.write.join(', ')}
                      </p>
                    )}
                    {selected.entity.permissions.networkDomains.length > 0 && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.domains', 'Network domains')}: {selected.entity.permissions.networkDomains.join(', ')}
                      </p>
                    )}
                    {(selected.entity.forms.protocol?.endpoints?.length ?? 0) > 0 && (
                      <p className="text-muted-foreground">
                        {selected.entity.forms.protocol.endpoints
                          .map((e: any) => e.label[lang]).join(' · ')}
                      </p>
                    )}
                    {selected.grant && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.access_tier', 'Access level')}: {t(`explore.tiers.${selected.grant.accessTier}`, selected.grant.accessTier)}
                      </p>
                    )}
                  </div>
                )}
                {selected.stateReason && (
                  <p role="alert" className="text-status-warning">
                    {t(`explore.reasons.${selected.stateReason}`, selected.stateReason)}
                  </p>
                )}
                {actionError && (
                  <p role="alert" className="text-destructive">{actionError}</p>
                )}
                {selected.forms.includes('connection')
                  && selected.state !== 'authorized' && (
                  <div className="space-y-3">
                    <label className="block">
                      <span className="mb-1 block text-muted-foreground">
                        {t('explore.detail.access_tier', 'Access level')}
                      </span>
                      <select
                        value={accessTier}
                        onChange={(e) => setAccessTier(e.target.value as typeof accessTier)}
                        className="h-9 w-full rounded-lg border border-border bg-background px-2"
                      >
                        <option value="read">{t('explore.tiers.read', 'Read only')}</option>
                        <option value="write">{t('explore.tiers.write', 'Read and write')}</option>
                        <option value="action">{t('explore.tiers.action', 'Read, write and actions')}</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-muted-foreground">
                        {t('explore.detail.token_optional', 'Or paste a token')}
                      </span>
                      <Input
                        type="password"
                        value={tokenValue}
                        onChange={(e) => setTokenValue(e.target.value)}
                        autoComplete="off"
                      />
                    </label>
                  </div>
                )}
              </div>
              <DialogFooter className="flex-wrap gap-2">
                {selected.forms.includes('instruction') && selected.sourceId && (
                  <>
                    <button
                      type="button"
                      className="rounded-lg bg-muted px-3 py-2 text-sm font-medium"
                      onClick={() => {
                        localStorage.setItem(
                          'ocean_active_skill_name', selected.entity.name[lang],
                        );
                        onMainTabChange?.('skill_studio');
                      }}
                    >
                      {t('explore.detail.open_editor', 'Open editor')}
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === selected.entity.key}
                      className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                      onClick={() => void toggleSkill(selected)}
                    >
                      {selected.state === 'authorized'
                        ? t('explore.uninstall', 'Uninstall')
                        : t('library.common.install', 'Install')}
                    </button>
                  </>
                )}
                {selected.forms.includes('connection')
                  && selected.state !== 'authorized' && (
                  <>
                    {selected.entity.forms.connection.authMethods?.includes('token') && (
                    <button
                      type="button"
                      disabled={busyKey === selected.entity.key || !tokenValue}
                      className="rounded-lg bg-muted px-3 py-2 text-sm font-medium disabled:opacity-60"
                      onClick={() => void connectToken(selected)}
                    >
                      {t('explore.connect_token', 'Connect with token')}
                    </button>
                    )}
                    <button
                      type="button"
                      disabled={busyKey === selected.entity.key}
                      className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                      onClick={() => void connectOAuth(selected)}
                    >
                      {t('explore.connect', 'Connect')}
                    </button>
                  </>
                )}
                {selected.state === 'authorized'
                  && selected.forms.includes('connection') && (
                  <button
                    type="button"
                    disabled={busyKey === selected.entity.key}
                    className="rounded-lg bg-muted px-3 py-2 text-sm font-medium text-destructive disabled:opacity-60"
                    onClick={() => void revoke(selected)}
                  >
                    {t('explore.revoke', 'Revoke authorization')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyKey === selected.entity.key}
                  className="rounded-lg bg-muted px-3 py-2 text-sm font-medium disabled:opacity-60"
                  onClick={() => void toggleInstall(selected)}
                >
                  {(selected.install?.enabled ?? true)
                    ? t('explore.disable', 'Disable')
                    : t('explore.enable', 'Enable')}
                </button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
