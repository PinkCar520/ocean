import React, { useState } from 'react';
import { Blocks, Plus, Rocket, TerminalSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSettings } from '../SettingsContext';
import { AddIntegrationDialog } from '../dialogs/AddIntegrationDialog';
import { cn } from '../../../lib/utils';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';

export function IntegrationsTab() {
  const { t } = useTranslation();
  const { userProfile } = useSettings();
  const [showAddCredential, setShowAddCredential] = useState(false);

  return (
    <section className="space-y-8 max-w-3xl">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="bg-primary/10 p-2 rounded-lg text-primary">
            <Blocks className="w-5 h-5" />
          </div>
          <h3 className="text-xl font-medium text-foreground tracking-tight">{t('user_center.integrations.title')}</h3>
        </div>
        <Button type="button" onClick={() => setShowAddCredential(true)} className="shadow-none"
        >
          <Plus className="w-4 h-4" /> {t('user_center.integrations.add')}
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {userProfile?.credentials?.map((cred: any) => (
          <Card key={cred.id} className="p-4">
            <div className="flex justify-between items-start mb-4">
              <div className="flex items-center gap-3">
                <div className={cn(
                  "size-9 shrink-0 rounded-lg flex items-center justify-center",
                  cred.systemType === 'zentao' ? "bg-[#00ACEE]/10 text-[#00ACEE]" : "bg-[#FC6D26]/10 text-[#FC6D26]"
                )}>
                  {cred.systemType === 'zentao' ? <Rocket className="size-5" /> : <TerminalSquare className="size-5" />}
                </div>
                <div>
                  <p className="text-sm font-medium text-foreground">{cred.systemType}</p>
                  <p className="text-xs text-muted-foreground">{t('user_center.common.user_label')}{cred.username}</p>
                </div>
              </div>
              <span className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-xs font-medium px-2 py-0.5 rounded-md">{t('user_center.integrations.active')}</span>
            </div>
            <div className="pt-4 border-t border-border/50 flex items-center justify-between">
              <code className="text-xs font-mono text-muted-foreground">••••••••••••{(cred.token || cred.id).slice(-4)}</code>
              <button className="text-xs font-medium text-muted-foreground hover:text-foreground">{t('user_center.integrations.settings')}</button>
            </div>
          </Card>
        ))}
        {(!userProfile?.credentials || userProfile.credentials.length === 0) && (
          <div className="md:col-span-2 py-12 border border-dashed border-border rounded-2xl flex flex-col items-center justify-center">
             <Rocket className="size-8 text-muted-foreground mb-3" />
             <p className="text-sm font-medium text-muted-foreground">{t('user_center.integrations.empty')}</p>
             <p className="text-xs text-muted-foreground mt-1">{t('user_center.integrations.empty_desc')}</p>
          </div>
        )}
      </div>
      
      <AddIntegrationDialog isOpen={showAddCredential} onClose={() => setShowAddCredential(false)} />
    </section>
  );
}
