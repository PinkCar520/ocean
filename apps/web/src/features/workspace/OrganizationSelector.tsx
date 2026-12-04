'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { loadOrganizations, switchOrganization } from '../../app/actions/auth';

export function OrganizationSelector() {
  const { t } = useTranslation();
  const [data, setData] = useState<Awaited<ReturnType<typeof loadOrganizations>>>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    loadOrganizations().then(result => {
      if (active) setData(result);
    }).catch(() => { if (active) setError(t('organization.load_error', '无法加载组织')); });
    return () => { active = false; };
  }, [t]);

  async function select(id: string) {
    setBusy(true);
    setError('');
    try {
      if (!await switchOrganization(id)) throw new Error();
      try {
        for (const key of Object.keys(sessionStorage)) {
          if (key.startsWith('ocean_navigation_state:') || key === 'ocean_draft_input') sessionStorage.removeItem(key);
        }
        localStorage.removeItem('ocean_try_skill_name');
        localStorage.removeItem('ocean_active_space');
      } finally {
        window.location.replace('/app');
      }
    } catch {
      setBusy(false);
      setError(t('organization.switch_error', '无法切换组织'));
    }
  }

  return <>
    {data && <label className="flex items-center justify-between gap-2 px-2 py-3 text-sm">
      {t('organization.label', '组织')}
      <select disabled={busy} value={data.organizationId ?? ''} onChange={event => void select(event.target.value)}>
        <option value="" disabled>{t('organization.select', '选择组织')}</option>
        {data.memberships.map(({ organization }) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
      </select>
    </label>}
    {error && <p role="alert">{error}</p>}
  </>;
}
