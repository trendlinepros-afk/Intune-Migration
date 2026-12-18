import { NavLink, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { Tenant } from '../lib/types';
import { Badge, Spinner, cx, useActiveTabInView } from '../components/ui';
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
  const loc = useLocation();
  const tabsRef = useActiveTabInView(loc.pathname + String(!!t));
  if (isLoading || !t) return <Spinner />;

  const tab = ({ isActive }: { isActive: boolean }) =>
    cx('-mb-px shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2.5 text-sm font-medium sm:px-3', isActive ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-800');

  return (
    <>
      <div className="mb-4 flex items-center gap-3 sm:mb-5">
        {t.brandingLogo
          ? <img src={t.brandingLogo} alt="" className="h-11 w-11 shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1" />
          : <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-sm font-semibold text-white" style={{ background: t.brandingColor }}>{t.name.slice(0, 2).toUpperCase()}</div>}
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-x-2 break-words text-lg font-semibold leading-tight text-slate-900 sm:text-xl">{t.name} {t.archived && <Badge>Archived</Badge>}</h1>
          <p className="text-sm text-slate-500">{t.stats.total} devices · {t.stats.online} online<span className="hidden sm:inline"> · your access: {t.role}</span></p>
        </div>
      </div>
      <div ref={tabsRef} className="no-scrollbar -mx-4 mb-5 flex gap-1 overflow-x-auto border-b border-slate-200 px-4 sm:mx-0 sm:mb-6 sm:px-0">
        <NavLink end to={`/tenants/${t.id}`} className={tab}>Overview</NavLink>
        <NavLink to={`/tenants/${t.id}/devices`} className={tab}>Devices</NavLink>
        <NavLink to={`/tenants/${t.id}/profiles`} className={tab}>Profiles</NavLink>
        <NavLink to={`/tenants/${t.id}/accounts`} className={tab}><span className="sm:hidden">Accounts</span><span className="hidden sm:inline">User mapping</span></NavLink>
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
