import { NavLink, Route, Routes, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { Tenant } from '../lib/types';
import { Badge, Spinner, cx } from '../components/ui';
import TenantOverview from './tenant/Overview';
import TenantDevices from './tenant/Devices';
import TenantProfiles from './tenant/Profiles';
import TenantAccounts from './tenant/Accounts';
import TenantSettings from './tenant/Settings';

export function useTenant(id: string) {
  return useQuery({ queryKey: ['tenant', id], queryFn: () => api.get<Tenant>(`/api/tenants/${id}`), refetchInterval: 10000 });
}

export default function TenantPage() {
  const { tenantId = '' } = useParams();
  const { data: t, isLoading } = useTenant(tenantId);
  if (isLoading || !t) return <Spinner />;

  const tab = ({ isActive }: { isActive: boolean }) =>
    cx('-mb-px border-b-2 px-3 py-2.5 text-sm font-medium', isActive ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-800');

  return (
    <>
      <div className="mb-5 flex items-center gap-3">
        {t.brandingLogo
          ? <img src={t.brandingLogo} className="h-11 w-11 rounded-lg border border-slate-200 bg-white object-contain p-1" />
          : <div className="flex h-11 w-11 items-center justify-center rounded-lg text-sm font-semibold text-white" style={{ background: t.brandingColor }}>{t.name.slice(0, 2).toUpperCase()}</div>}
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900">{t.name} {t.archived && <Badge>Archived</Badge>}</h1>
          <p className="text-sm text-slate-500">{t.stats.total} devices · {t.stats.online} online · your access: {t.role}</p>
        </div>
      </div>
      <div className="mb-6 flex gap-1 border-b border-slate-200">
        <NavLink end to={`/tenants/${t.id}`} className={tab}>Overview</NavLink>
        <NavLink to={`/tenants/${t.id}/devices`} className={tab}>Devices</NavLink>
        <NavLink to={`/tenants/${t.id}/profiles`} className={tab}>Migration profiles</NavLink>
        <NavLink to={`/tenants/${t.id}/accounts`} className={tab}>User mapping</NavLink>
        <NavLink to={`/tenants/${t.id}/settings`} className={tab}>Settings</NavLink>
      </div>
      <Routes>
        <Route index element={<TenantOverview tenant={t} />} />
        <Route path="devices" element={<TenantDevices tenant={t} />} />
        <Route path="profiles" element={<TenantProfiles tenant={t} />} />
        <Route path="accounts" element={<TenantAccounts tenant={t} />} />
        <Route path="settings" element={<TenantSettings tenant={t} />} />
      </Routes>
    </>
  );
}
