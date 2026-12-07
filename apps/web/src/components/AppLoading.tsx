'use client';

import '@ocean/ui/lib/i18n';
import { AppStatus } from '@ocean/ui/components/ui/app-status';
import { useTranslation } from 'react-i18next';

export function AppLoading() {
  const { t } = useTranslation();
  return <AppStatus kind="loading" title={t('app_status.loading')} />;
}
