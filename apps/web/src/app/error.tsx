'use client';

import '@ocean/ui/lib/i18n';
import { AppStatus } from '@ocean/ui/components/ui/app-status';
import { useTranslation } from 'react-i18next';

export default function AppError({ reset }: { error: Error; reset: () => void }) {
  const { t } = useTranslation();
  return (
    <AppStatus
      kind="error"
      title={t('app_status.unavailable')}
      description={t('app_status.unavailable_description')}
      retryLabel={t('app_status.retry')}
      retry={reset}
    />
  );
}
