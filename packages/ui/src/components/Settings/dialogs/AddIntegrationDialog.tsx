import React, { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../../ui/dialog';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { CONFIRM_DIALOG_CONTENT, CONFIRM_CANCEL } from '../../ui/overlay-styles';
import { cn } from '../../../lib/utils';
import { useTranslation } from 'react-i18next';
import { api } from '../../../lib/api-client';
import { useSettings } from '../SettingsContext';

interface AddIntegrationDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function AddIntegrationDialog({ isOpen, onClose }: AddIntegrationDialogProps) {
  const { t } = useTranslation();
  const { fetchProfile } = useSettings();
  const [credentialInput, setCredentialInput] = useState('');
  const [isTesting, setIsTesting] = useState(false);
  const [isTestSuccess, setIsTestSuccess] = useState(false);
  const [testError, setTestError] = useState('');

  const closeDialog = () => {
    setCredentialInput('');
    setIsTestSuccess(false);
    setTestError('');
    onClose();
  };

  const executeTestConnection = async () => {
    if (!credentialInput) return;
    setIsTesting(true);
    setTestError('');
    setIsTestSuccess(false);
    try {
      // Mock API call to test connection
      await api.post('/api/user/credentials/test', { token: credentialInput });
      setIsTestSuccess(true);
    } catch (err: any) {
      setTestError(err.message || 'Connection failed');
    } finally {
      setIsTesting(false);
    }
  };

  const executeAddCredential = async () => {
    if (!credentialInput || !isTestSuccess) return;
    try {
      await api.post('/api/user/credentials', { systemType: 'zentao', token: credentialInput, username: 'admin' });
      fetchProfile();
      setCredentialInput('');
      setIsTestSuccess(false);
      onClose();
    } catch (err: any) {
      console.error('Failed to add credential:', err.message);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open) closeDialog(); }}>
      <DialogContent className={cn(CONFIRM_DIALOG_CONTENT, "sm:max-w-[440px]")}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>{t('user_center.integrations.add', 'Add Integration')}</DialogTitle>
          <DialogDescription>{t('user_center.common.prompt_zentao', 'Please enter your token')}</DialogDescription>
        </DialogHeader>
        <a href="https://www.zentao.net/book/zentaopmshelp/356.html" target="_blank" rel="noreferrer" className="text-[10px] text-primary hover:underline mb-4 block">
          How to get my ZenTao Token?
        </a>
        <Input 
          type="text" 
          value={credentialInput}
          onChange={(e) => {
            setCredentialInput(e.target.value);
            setIsTestSuccess(false);
            setTestError('');
          }}
          className="text-sm"
          placeholder="Token..."
          autoFocus
        />
        {testError && <p role="alert" className="text-xs text-destructive">{testError}</p>}
        {isTestSuccess && <p role="status" className="text-xs text-emerald-600 dark:text-emerald-400">Connection Successful!</p>}
        <DialogFooter className="flex-row flex-wrap items-center justify-between gap-2 sm:space-x-0">
          <Button type="button" variant="outline" onClick={executeTestConnection} disabled={!credentialInput || isTesting}>
            {isTesting ? 'Testing...' : 'Test Connection'}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" className={CONFIRM_CANCEL} onClick={closeDialog}>{t('common.cancel', 'Cancel')}</Button>
            <Button type="button" onClick={executeAddCredential} disabled={!isTestSuccess}>{t('common.save', 'Save')}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
