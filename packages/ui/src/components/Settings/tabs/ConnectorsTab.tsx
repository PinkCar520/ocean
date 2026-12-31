import React from 'react';
import { PlugZap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MCPServerManager } from '../../MCPServerManager';
import { useSettings } from '../SettingsContext';

/**
 * Connectors settings page (docs/specs/settings-configuration.md §2):
 * the same manager component as the skill library, so remote
 * (sse/http) and local (stdio) connectors behave identically
 * wherever they are managed.
 */
export function ConnectorsTab() {
  const { t } = useTranslation();
  const { token } = useSettings();
  return (
    <section className="max-w-3xl space-y-6">
      <div className="flex items-center gap-3">
        <div className="rounded-lg bg-primary/10 p-2 text-primary">
          <PlugZap className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-xl font-medium tracking-tight text-foreground">
            {t('user_center.connectors.title')}
          </h3>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {t('user_center.connectors.desc')}
          </p>
        </div>
      </div>
      <MCPServerManager token={token} hideHeader />
    </section>
  );
}
