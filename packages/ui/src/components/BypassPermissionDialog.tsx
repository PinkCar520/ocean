'use client';

import React, { useState } from 'react';
import { AlertTriangle, Folder, Globe, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from './ui/dialog';

export function BypassPermissionDialog({ open, onOpenChange, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [acknowledged, setAcknowledged] = useState(false);
  const changeOpen = (next: boolean) => {
    if (!next) setAcknowledged(false);
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="max-w-md gap-4 p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-7">
            <AlertTriangle className="size-5 shrink-0 text-status-warning" />
            {t('approval_center.bypass_dialog_title')}
          </DialogTitle>
          <DialogDescription className="leading-relaxed">
            {t('approval_center.bypass_dialog_description')}
          </DialogDescription>
        </DialogHeader>
        <div className="divide-y divide-border rounded-xl bg-muted px-3">
          {([
            [Folder, 'files'],
            [Terminal, 'commands'],
            [Globe, 'network'],
          ] as const).map(([Icon, key]) => (
            <div key={key} className="flex items-start gap-3 py-2.5">
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div>
                <p className="text-sm text-foreground">{t(`approval_center.bypass_dialog_${key}`)}</p>
                <p className="text-xs text-muted-foreground">{t(`approval_center.bypass_dialog_${key}_desc`)}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">{t('approval_center.bypass_dialog_risk')}</p>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
          <input type="checkbox" checked={acknowledged}
            onChange={event => setAcknowledged(event.target.checked)}
            className="size-4 accent-primary" />
          {t('approval_center.bypass_dialog_acknowledge')}
        </label>
        <DialogFooter className="flex-row justify-end gap-2">
          <button type="button" onClick={() => changeOpen(false)}
            className="rounded-full border border-border px-4 py-2 text-sm hover:bg-muted">
            {t('approval_center.bypass_dialog_cancel')}
          </button>
          <button type="button" disabled={!acknowledged}
            onClick={() => {
              if (!acknowledged) return;
              changeOpen(false);
              onConfirm();
            }}
            className="rounded-full bg-destructive px-4 py-2 text-sm text-destructive-foreground hover:bg-destructive/90 disabled:cursor-not-allowed disabled:opacity-50">
            {t('approval_center.bypass_dialog_confirm')}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
