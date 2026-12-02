import { useState } from 'react';
import { ConfirmDialog } from '../../ui/confirm-dialog';
import { useTranslation } from 'react-i18next';
import { api } from '../../../lib/api-client';
import { useSettings } from '../SettingsContext';

interface ConfirmDeleteDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConversationsCleared?: () => void;
}

export function ConfirmDeleteDialog({ isOpen, onClose, onConversationsCleared }: ConfirmDeleteDialogProps) {
  const { t } = useTranslation();
  const { fetchProfile } = useSettings();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const executeDeleteConversations = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.delete('/api/sessions/all');
      await fetchProfile();
      if (onConversationsCleared) {
        onConversationsCleared();
      }
      onClose();
    } catch (err: any) {
      console.error('Delete failed:', err.message);
      setError(t('common.error', 'Delete failed. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open={isOpen}
      onOpenChange={open => { if (!open && !busy) { setError(''); onClose(); } }}
      title={t('user_center.usage.delete_all_chats', 'Delete All Chats')}
      description={t('user_center.billing.confirm_delete', 'Are you sure you want to delete all conversations? This cannot be undone.')}
      cancelLabel={t('common.cancel', 'Cancel')}
      confirmLabel={t('common.delete', 'Delete')}
      busy={busy}
      error={error}
      onConfirm={() => void executeDeleteConversations()}
    />
  );
}
