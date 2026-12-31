import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Brain, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../../lib/api-client';
import {
  LocalMemorySyncError,
  saveMemorySensitiveTopics,
  syncLocalMemorySensitiveTopics,
  type LocalMemorySensitiveTopicsBridge,
} from '../../../lib/local-session';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';

interface LifeMemory {
  id: string;
  content: string;
  type: string;
  tags: string[];
  source?: string;
  visibility?: string;
  status?: string;
  updatedAt: string;
}

/**
 * Memory management (A5): global switch (pause = neither read nor
 * write, stored memories kept), sensitive-topic switch (default off;
 * model-marked sensitive saves store only when on, with a visible
 * notice — same form locally and in the cloud, never a composer
 * control), list / add / edit / delete, and reset (delete all).
 * Same store the model writes via the memory tool.
 *
 * The sensitive-topic switch displays the cloud preference, the one
 * fact source. On Desktop (localMemorySettings present) the local
 * user settings layer local turns read is mirrored to that value on
 * load and on every flip, so the same switch governs both sides;
 * on Web it writes the cloud preference only. A mirror that cannot
 * take effect (host down, managed override) is shown as an error,
 * never a silent divergence.
 */
export function MemoryTab({
  localMemorySettings,
}: {
  localMemorySettings?: LocalMemorySensitiveTopicsBridge;
}) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [sensitiveTopics, setSensitiveTopics] = useState<boolean | null>(null);
  const [memories, setMemories] = useState<LifeMemory[]>([]);
  const [draft, setDraft] = useState('');
  const [draftVisibility, setDraftVisibility] = useState<'life' | 'work'>('life');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Callers rebuild the bridge object per render; keep load stable so
  // the tab does not refetch/reconcile on every parent render.
  const localMemorySettingsRef = useRef(localMemorySettings);
  localMemorySettingsRef.current = localMemorySettings;

  const load = useCallback(async () => {
    let cloudSensitiveTopics: boolean;
    try {
      const [settings, list] = await Promise.all([
        api.get<any>('/api/life/memory-settings'),
        api.get<any>('/api/life/memories'),
      ]);
      cloudSensitiveTopics =
        settings?.data?.memorySensitiveTopicsEnabled === true;
      setEnabled(settings?.data?.memoryEnabled !== false);
      setSensitiveTopics(cloudSensitiveTopics);
      setMemories(Array.isArray(list?.data) ? list.data : []);
      setError(null);
    } catch {
      setError(t('user_center.memory.load_failed'));
      return;
    }
    // Desktop: reconcile the local mirror to the displayed value
    // (changed on Web or hand-edited in settings.json) instead of
    // leaving local turns on a different rule than the switch shows.
    const bridge = localMemorySettingsRef.current;
    if (bridge) {
      try {
        await syncLocalMemorySensitiveTopics(bridge, cloudSensitiveTopics);
      } catch {
        setError(t('user_center.memory.local_sync_failed'));
      }
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  // Returns success so callers keep the user's draft/edit text on
  // failure instead of clearing it before the write lands.
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await action();
      await load();
      return true;
    } catch (err: any) {
      setError(err?.message || t('user_center.memory.save_failed'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const toggleSensitiveTopics = async (next: boolean) => {
    const previous = sensitiveTopics === true;
    setSensitiveTopics(next);
    setBusy(true);
    let failure: unknown;
    try {
      await saveMemorySensitiveTopics({
        bridge: localMemorySettingsRef.current,
        next,
        previous,
        saveCloud: (value) => api.put('/api/life/memory-settings', {
          memorySensitiveTopicsEnabled: value,
        }),
      });
    } catch (err) {
      failure = err;
    }
    // Reload restores the displayed value from the cloud fact source
    // (and re-reconciles the local mirror) after either outcome.
    await load();
    if (failure) {
      setError(failure instanceof LocalMemorySyncError
        ? t('user_center.memory.local_sync_failed')
        : t('user_center.memory.save_failed'));
    }
    setBusy(false);
  };

  return (
    <section className="space-y-8 max-w-3xl pb-2">
      <div className="flex items-center gap-3">
        <div className="bg-primary/10 p-2 rounded-lg text-primary">
          <Brain className="w-5 h-5" />
        </div>
        <h3 className="text-xl font-medium tracking-tight text-foreground">
          {t('user_center.memory.title')}
        </h3>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-[180px] flex-1 space-y-1">
          <span className="block text-sm font-medium text-foreground">
            {t('user_center.memory.enabled')}
          </span>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('user_center.memory.enabled_desc')}
          </p>
        </div>
        <label className="ml-auto flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={enabled === true}
            disabled={enabled === null || busy}
            onChange={(event) => {
              const next = event.target.checked;
              setEnabled(next);
              void run(() => api.put('/api/life/memory-settings', { memoryEnabled: next }));
            }}
          />
          {enabled ? t('user_center.memory.on') : t('user_center.memory.off')}
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-[180px] flex-1 space-y-1">
          <span className="block text-sm font-medium text-foreground">
            {t('user_center.memory.sensitive_topics')}
          </span>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('user_center.memory.sensitive_topics_desc')}
          </p>
        </div>
        <label className="ml-auto flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            data-memory-sensitive-topics
            checked={sensitiveTopics === true}
            disabled={sensitiveTopics === null || busy}
            onChange={(event) => {
              void toggleSensitiveTopics(event.target.checked);
            }}
          />
          {sensitiveTopics ? t('user_center.memory.on') : t('user_center.memory.off')}
        </label>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">{error}</p>
      )}

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const content = draft.trim();
          if (!content) return;
          void run(() => api.post('/api/life/memories', { content, visibility: draftVisibility }))
            .then((ok) => { if (ok) setDraft(''); });
        }}
      >
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t('user_center.memory.add_placeholder')}
          aria-label={t('user_center.memory.add_placeholder')}
          maxLength={2000}
        />
        <select
          aria-label={t('user_center.memory.visibility_label')}
          value={draftVisibility}
          disabled={busy}
          onChange={(event) => setDraftVisibility(event.target.value as 'life' | 'work')}
          className="rounded-md border border-border bg-background px-2 text-sm text-foreground"
        >
          <option value="life">{t('user_center.memory.visibility_life')}</option>
          <option value="work">{t('user_center.memory.visibility_work')}</option>
        </select>
        <Button type="submit" disabled={busy || enabled !== true || !draft.trim()}>
          <Plus className="w-4 h-4" /> {t('user_center.memory.add')}
        </Button>
      </form>

      <div className="divide-y divide-border/50">
        {memories.length === 0 && (
          <p className="py-6 text-sm text-muted-foreground">
            {t('user_center.memory.empty')}
          </p>
        )}
        {memories.map((memory) => (
          <div key={memory.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 py-4">
            <div className="min-w-0 flex-1">
              {editingId === memory.id ? (
                <form
                  className="flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const content = editingText.trim();
                    if (!content) return;
                    void run(() => api.patch(`/api/life/memories/${encodeURIComponent(memory.id)}`, { content }))
                      .then((ok) => { if (ok) setEditingId(null); });
                  }}
                >
                  <Input
                    value={editingText}
                    onChange={(event) => setEditingText(event.target.value)}
                    aria-label={t('user_center.memory.edit')}
                    maxLength={2000}
                    autoFocus
                  />
                  <Button type="submit" disabled={busy || !editingText.trim()}>
                    {t('common.save', 'Save')}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setEditingId(null)}>
                    {t('common.cancel', 'Cancel')}
                  </Button>
                </form>
              ) : (
                <>
                  <p className="text-sm text-foreground whitespace-pre-wrap break-words">
                    {memory.content}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {memory.type}
                    {' · '}
                    {t(`user_center.memory.source_${memory.source ?? 'chat'}`, memory.source ?? 'chat')}
                    {' · '}
                    {t(`user_center.memory.visibility_${memory.visibility ?? 'life'}`, memory.visibility ?? 'life')}
                    {memory.tags?.length ? ` · ${memory.tags.join(', ')}` : ''}
                  </p>
                  {memory.status === 'pending' && (
                    <p className="mt-1 text-xs text-status-warning">
                      {t('user_center.memory.pending')} — {t('user_center.memory.pending_desc')}
                    </p>
                  )}
                </>
              )}
            </div>
            {editingId !== memory.id && (
              <>
                {memory.status === 'pending' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || enabled !== true}
                    onClick={() => void run(() => api.post(`/api/life/memories/${encodeURIComponent(memory.id)}/approve`, {}))}
                  >
                    {t('user_center.memory.approve')}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy || enabled !== true}
                  onClick={() => void run(() => api.patch(`/api/life/memories/${encodeURIComponent(memory.id)}`, {
                    visibility: memory.visibility === 'work' ? 'life' : 'work',
                  }))}
                >
                  {memory.visibility === 'work'
                    ? t('user_center.memory.move_to_life')
                    : t('user_center.memory.move_to_work')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  aria-label={t('user_center.memory.edit')}
                  title={enabled !== true
                    ? t('user_center.memory.edit_paused_hint')
                    : t('user_center.memory.edit')}
                  disabled={busy || enabled !== true}
                  onClick={() => { setEditingId(memory.id); setEditingText(memory.content); }}
                >
                  <Pencil className="w-4 h-4" /> {t('user_center.memory.edit')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('user_center.memory.delete')}
                  disabled={busy}
                  onClick={() => void run(() => api.delete(`/api/life/memories/${encodeURIComponent(memory.id)}`))}
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </>
            )}
          </div>
        ))}
      </div>

      {memories.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('user_center.memory.reset_desc')}
          </p>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => {
              if (window.confirm(t('user_center.memory.reset_confirm'))) {
                void run(() => api.delete('/api/life/memories'));
              }
            }}
          >
            {t('user_center.memory.reset')}
          </Button>
        </div>
      )}
    </section>
  );
}
