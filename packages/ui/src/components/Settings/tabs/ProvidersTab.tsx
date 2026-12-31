import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Pencil, Plus, ServerCog, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../../lib/utils';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Switch } from '../../ui/switch';
import { AsyncConfirmDialog } from '../../ui/async-confirm-dialog';
import { CARD_SURFACE } from '../../ui/overlay-styles';
import {
  PROVIDER_LABELS,
  deleteProviderConfig,
  listProviderConfigs,
  saveProviderConfig,
  setProviderEnabled,
  testProviderConfig,
  type ProviderConfigDraft,
  type ProviderConfigView,
  type ProviderConnectivityResult,
} from '../../../lib/provider-config';

/**
 * Model provider settings (docs/specs/settings-configuration.md §1,
 * DESIGN §4.11): one card per provider, source labelled, API key
 * write-only, connectivity test before and after saving.
 */
export function ProvidersTab() {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<ProviderConfigView[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ProviderConfigDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] =
    useState<ProviderConnectivityResult | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<ProviderConfigView | null>(null);

  const reload = useCallback(async () => {
    try {
      const list = await listProviderConfigs();
      setProviders(list.providers);
      setCanWrite(list.canWrite);
      setRefreshError(list.refreshError);
      setLoadError(null);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : t('user_center.providers.load_failed'),
      );
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const updateDraft = (next: ProviderConfigDraft) => {
    setDraft(next);
    // Any edit invalidates the previous connectivity result.
    setTestResult(null);
  };

  const toggleEnabled = async (
    provider: ProviderConfigView,
    enabled: boolean,
  ) => {
    if (togglingId) return;
    setTogglingId(provider.providerId);
    setActionError(null);
    try {
      const saved = await setProviderEnabled(provider.providerId, enabled);
      setProviders((prev) =>
        prev.map((entry) =>
          entry.providerId === provider.providerId ? saved : entry,
        ),
      );
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : t('user_center.providers.save_failed'),
      );
      await reload();
    } finally {
      setTogglingId(null);
    }
  };

  const startEdit = (provider: ProviderConfigView) => {
    setEditingId(provider.providerId);
    setDraft({
      baseUrl: provider.baseUrl ?? '',
      model: provider.model ?? '',
      apiKey: '',
      clearApiKey: false,
      enabled: provider.enabled,
    });
    setTestResult(null);
    setActionError(null);
    setNotice(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraft(null);
    setTestResult(null);
    setActionError(null);
  };

  const save = async (providerId: string) => {
    if (!draft || saving) return;
    setSaving(true);
    setActionError(null);
    try {
      const saved = await saveProviderConfig(providerId, draft);
      setProviders((prev) =>
        prev.map((entry) => (entry.providerId === providerId ? saved : entry)),
      );
      setNotice(t('user_center.providers.saved'));
      cancelEdit();
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : t('user_center.providers.save_failed'),
      );
    } finally {
      setSaving(false);
    }
  };

  const test = async (providerId: string) => {
    if (!draft || testing) return;
    setTesting(true);
    setTestResult(null);
    setActionError(null);
    try {
      setTestResult(await testProviderConfig(providerId, draft));
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : t('user_center.providers.save_failed'),
      );
    } finally {
      setTesting(false);
    }
  };

  const sourceLabel = (provider: ProviderConfigView) =>
    provider.source === 'settings'
      ? t('user_center.providers.source_settings')
      : provider.source === 'environment'
        ? t('user_center.providers.source_environment')
        : t('user_center.providers.source_unconfigured');

  return (
    <section className="max-w-3xl space-y-6">
      <div className="flex items-center gap-3">
        <div className="rounded-lg bg-primary/10 p-2 text-primary">
          <ServerCog className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-xl font-medium tracking-tight text-foreground">
            {t('user_center.providers.title')}
          </h3>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {t('user_center.providers.desc')}
          </p>
        </div>
      </div>

      {!loading && !canWrite && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('user_center.providers.read_only')}
        </p>
      )}
      {refreshError && (
        <p role="alert" className="text-sm text-destructive">
          {t('user_center.providers.refresh_failed', { error: refreshError })}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-status-success">{notice}</p>
      )}
      {loadError && (
        <p role="alert" className="text-sm text-destructive">{loadError}</p>
      )}

      {actionError && !editingId && (
        <p role="alert" className="text-sm text-destructive">{actionError}</p>
      )}
      <div className="space-y-3">
        {loading && providers.length === 0 && (
          <div className="flex justify-center py-10">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary/30 border-t-primary" />
          </div>
        )}
        {providers.map((provider) => {
          const editing = editingId === provider.providerId && draft;
          const label = PROVIDER_LABELS[provider.providerId] ?? provider.providerId;
          return (
            <div
              key={provider.providerId}
              className={cn(
                CARD_SURFACE,
                'p-4',
                provider.source === 'unconfigured' && !editing && 'opacity-70',
              )}
            >
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-base font-medium text-foreground">{label}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {sourceLabel(provider)}
                    {provider.effectiveModel ? ` · ${provider.effectiveModel}` : ''}
                    {provider.hasApiKey
                      ? ` · API Key ${provider.apiKeyHint ? `••••${provider.apiKeyHint}` : '••••'}`
                      : ''}
                  </p>
                  {provider.apiKeyError && (
                    <p role="alert" className="mt-0.5 text-xs text-destructive">
                      {provider.apiKeyError}
                    </p>
                  )}
                  {provider.configured && !provider.enabled && (
                    <p className="mt-0.5 text-xs text-status-warning">
                      {t('user_center.providers.disabled_note')}
                    </p>
                  )}
                </div>
                {!editing && canWrite && provider.configured && (
                  <Switch
                    aria-label={`${t('user_center.providers.enabled')} ${label}`}
                    checked={provider.enabled}
                    disabled={togglingId === provider.providerId}
                    onCheckedChange={(enabled) =>
                      void toggleEnabled(provider, enabled)
                    }
                  />
                )}
                {!editing && canWrite && (
                  <>
                    {provider.configured ? (
                      <button
                        type="button"
                        aria-label={`${t('user_center.providers.edit')} ${label}`}
                        onClick={() => startEdit(provider)}
                        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="size-4" />
                      </button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => startEdit(provider)}
                      >
                        <Plus className="size-4" />
                        {t('user_center.providers.add')}
                      </Button>
                    )}
                    {provider.configured && (
                      <button
                        type="button"
                        aria-label={`${t('user_center.providers.delete')} ${label}`}
                        onClick={() => setDeleteTarget(provider)}
                        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    )}
                  </>
                )}
              </div>

              {editing && (
                <div className="mt-4 space-y-4 border-t border-border/50 pt-4">
                  <div>
                    <label
                      htmlFor={`provider-key-${provider.providerId}`}
                      className="mb-1 block text-sm font-medium text-foreground"
                    >
                      {t('user_center.providers.api_key')}
                    </label>
                    <Input
                      id={`provider-key-${provider.providerId}`}
                      type="password"
                      autoComplete="off"
                      value={draft.apiKey}
                      disabled={draft.clearApiKey}
                      onChange={(event) =>
                        updateDraft({ ...draft, apiKey: event.target.value })
                      }
                      placeholder={t('user_center.providers.api_key_placeholder')}
                      className="h-10 rounded-xl text-sm"
                    />
                    <p className="mt-1 text-xs text-muted-foreground">
                      {provider.apiKeyHint
                        ? t('user_center.providers.api_key_keep', {
                            hint: provider.apiKeyHint,
                          })
                        : provider.hasApiKey
                          ? t('user_center.providers.api_key_env')
                          : ''}
                    </p>
                    {provider.apiKeyHint && (
                      <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={draft.clearApiKey}
                          onChange={(event) =>
                            updateDraft({
                              ...draft,
                              clearApiKey: event.target.checked,
                              apiKey: event.target.checked ? '' : draft.apiKey,
                            })
                          }
                        />
                        {t('user_center.providers.clear_key')}
                      </label>
                    )}
                  </div>
                  <div>
                    <label
                      htmlFor={`provider-base-${provider.providerId}`}
                      className="mb-1 block text-sm font-medium text-foreground"
                    >
                      {t('user_center.providers.base_url')}
                    </label>
                    <Input
                      id={`provider-base-${provider.providerId}`}
                      value={draft.baseUrl}
                      onChange={(event) =>
                        updateDraft({ ...draft, baseUrl: event.target.value })
                      }
                      placeholder={
                        provider.effectiveBaseUrl ??
                        'https://api.example.com/v1'
                      }
                      className="h-10 rounded-xl font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`provider-model-${provider.providerId}`}
                      className="mb-1 block text-sm font-medium text-foreground"
                    >
                      {t('user_center.providers.model')}
                    </label>
                    <Input
                      id={`provider-model-${provider.providerId}`}
                      value={draft.model}
                      onChange={(event) =>
                        updateDraft({ ...draft, model: event.target.value })
                      }
                      placeholder={provider.effectiveModel ?? ''}
                      className="h-10 rounded-xl font-mono text-sm"
                    />
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t('user_center.providers.model_hint')}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm text-foreground">
                      {t('user_center.providers.enabled')}
                    </span>
                    <Switch
                      aria-label={t('user_center.providers.enabled')}
                      checked={draft.enabled}
                      onCheckedChange={(enabled) =>
                        updateDraft({ ...draft, enabled })
                      }
                    />
                  </div>

                  {testResult && (
                    <p
                      role="status"
                      className={cn(
                        'text-sm',
                        testResult.ok
                          ? 'text-status-success'
                          : 'text-destructive',
                      )}
                    >
                      {testResult.ok
                        ? [
                            t('user_center.providers.test_ok', {
                              latency: testResult.latencyMs,
                            }),
                            testResult.modelCount !== null
                              ? t('user_center.providers.test_models', {
                                  count: testResult.modelCount,
                                })
                              : null,
                            testResult.modelPresent === true
                              ? t('user_center.providers.test_model_present')
                              : testResult.modelPresent === false
                                ? t('user_center.providers.test_model_absent')
                                : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : testResult.error}
                    </p>
                  )}
                  {actionError && (
                    <p role="alert" className="text-sm text-destructive">
                      {actionError}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={testing}
                      onClick={() => void test(provider.providerId)}
                    >
                      <Activity className="size-4" />
                      {testing
                        ? t('user_center.providers.testing')
                        : t('user_center.providers.test')}
                    </Button>
                    <div className="ml-auto flex gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={cancelEdit}
                      >
                        {t('user_center.providers.cancel')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={saving}
                        onClick={() => void save(provider.providerId)}
                      >
                        {t('user_center.providers.save')}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <AsyncConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t('user_center.providers.delete_title')}
        description={t('user_center.providers.delete_desc', {
          name: deleteTarget
            ? (PROVIDER_LABELS[deleteTarget.providerId] ?? deleteTarget.providerId)
            : '',
        })}
        cancelLabel={t('user_center.providers.cancel')}
        confirmLabel={t('user_center.providers.delete')}
        errorMessage={t('user_center.providers.save_failed')}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await deleteProviderConfig(deleteTarget.providerId);
          setNotice(t('user_center.providers.deleted'));
          if (editingId === deleteTarget.providerId) cancelEdit();
          await reload();
        }}
      />
    </section>
  );
}
