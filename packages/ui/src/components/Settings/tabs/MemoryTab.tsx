import React, { useCallback, useEffect, useState } from 'react';
import { Brain, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../../lib/api-client';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';

interface LifeMemory {
  id: string;
  content: string;
  type: string;
  tags: string[];
  updatedAt: string;
}

/**
 * Memory management (A5): global switch (pause = neither read nor
 * write, stored memories kept), list / add / edit / delete, and reset
 * (delete all). Same store the model writes via the memory tool.
 */
export function MemoryTab() {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [memories, setMemories] = useState<LifeMemory[]>([]);
  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [settings, list] = await Promise.all([
        api.get<any>('/api/life/memory-settings'),
        api.get<any>('/api/life/memories'),
      ]);
      setEnabled(settings?.data?.memoryEnabled !== false);
      setMemories(Array.isArray(list?.data) ? list.data : []);
      setError(null);
    } catch {
      setError(t('user_center.memory.load_failed'));
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      await load();
    } catch (err: any) {
      setError(err?.message || t('user_center.memory.save_failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-8 max-w-3xl">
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

      {error && (
        <p role="alert" className="text-sm text-destructive">{error}</p>
      )}

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const content = draft.trim();
          if (!content) return;
          setDraft('');
          void run(() => api.post('/api/life/memories', { content }));
        }}
      >
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t('user_center.memory.add_placeholder')}
          aria-label={t('user_center.memory.add_placeholder')}
          maxLength={2000}
        />
        <Button type="submit" disabled={busy || !draft.trim()}>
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
          <div key={memory.id} className="flex items-start gap-3 py-4">
            <div className="min-w-0 flex-1">
              {editingId === memory.id ? (
                <form
                  className="flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const content = editingText.trim();
                    if (!content) return;
                    setEditingId(null);
                    void run(() => api.patch(`/api/life/memories/${encodeURIComponent(memory.id)}`, { content }));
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
                    {memory.tags?.length ? ` · ${memory.tags.join(', ')}` : ''}
                  </p>
                </>
              )}
            </div>
            {editingId !== memory.id && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('user_center.memory.edit')}
                  onClick={() => { setEditingId(memory.id); setEditingText(memory.content); }}
                >
                  <Pencil className="w-4 h-4" />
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
        <div className="flex items-center justify-between gap-6">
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
