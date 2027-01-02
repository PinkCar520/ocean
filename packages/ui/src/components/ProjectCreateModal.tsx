import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api-client';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  CONFIRM_DIALOG_CONTENT, CONFIRM_DIALOG_FOOTER, CONFIRM_CANCEL,
} from './ui/overlay-styles';
import { cn } from '../lib/utils';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from './ui/dialog';

interface ProjectCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: (project: { id: string; name: string }) => void;
  client?: typeof api;
}

/** The one project creation entry: name, goal, optional folder.
 *  No cloud/local split anywhere. */
export function ProjectCreateModal({
  isOpen, onClose, onCreated, client = api,
}: ProjectCreateModalProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  const close = () => { if (!pending.current) { setError(''); onClose(); } };

  const pickFolder = async () => {
    const bridge = (window as any).api?.openFolderPicker;
    if (!bridge) {
      setError(t('projects.create_modal.folder_unavailable'));
      return;
    }
    const res = await bridge();
    if (res?.success && res.path) setFolderPath(res.path);
  };

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const res = await client.post<any>('/api/knowledge-projects', {
        name: trimmed,
        category: 'general',
        description: goal.trim(),
        folderPath,
      });
      if (!res.success || typeof res.data?.id !== 'string' || !res.data.id) {
        throw new Error('create failed');
      }
      onCreated?.({ id: res.data.id, name: res.data.name || trimmed });
      setName(''); setGoal(''); setFolderPath(null);
      onClose();
    } catch {
      setError(t('projects.create_modal.create_failed'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className={cn(CONFIRM_DIALOG_CONTENT, 'sm:max-w-[420px]')}
        showCloseButton={!busy} aria-describedby={undefined}
        onEscapeKeyDown={(e) => { if (busy) e.preventDefault(); }}
        onPointerDownOutside={(e) => { if (busy) e.preventDefault(); }}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>{t('projects.create_modal.title')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <label htmlFor="quick-project-name" className="text-sm font-medium">
              {t('projects.create_modal.name_label')}
            </label>
            <Input id="quick-project-name" autoFocus disabled={busy}
              value={name} onChange={(e) => setName(e.target.value)}
              placeholder={t('projects.create_modal.name_placeholder')}
              className="text-sm" />
          </div>
          <div className="space-y-1">
            <label htmlFor="quick-project-goal" className="text-sm font-medium">
              {t('projects.create_modal.goal_label')}
            </label>
            <textarea id="quick-project-goal" disabled={busy} rows={3}
              value={goal} onChange={(e) => setGoal(e.target.value)}
              placeholder={t('projects.create_modal.goal_placeholder')}
              className="w-full rounded-xl border border-border bg-transparent px-3 py-2 text-sm outline-none" />
          </div>
          <div className="space-y-1">
            <span className="text-sm font-medium">
              {t('projects.create_modal.folder_label')}
            </span>
            <div className="flex gap-2">
              <div className="flex min-w-0 flex-1 items-center truncate rounded-lg border border-border px-3 text-xs text-muted-foreground">
                {folderPath ?? t('projects.create_modal.folder_placeholder')}
              </div>
              <Button type="button" variant="outline" disabled={busy}
                onClick={() => void pickFolder()}>
                {t('projects.create_modal.folder_browse')}
              </Button>
            </div>
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className={CONFIRM_DIALOG_FOOTER}>
          <Button type="button" variant="outline" disabled={busy}
            onClick={close} className={CONFIRM_CANCEL}>
            {t('projects.page.cancel')}
          </Button>
          <Button type="button" onClick={() => void create()}
            disabled={busy || !name.trim()}
            className="bg-foreground text-background hover:bg-foreground/90">
            {t('projects.create_modal.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
