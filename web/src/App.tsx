import { Navigate, Route, Routes } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './lib/api';
import type { Me } from './lib/types';
import { Spinner } from './components/ui';
import Layout from './components/Layout';
import LoginPage from './pages/Login';
import SetupPage from './pages/Setup';
import DashboardPage from './pages/Dashboard';
import TenantsPage from './pages/Tenants';
import TenantPage from './pages/Tenant';
import DevicePage from './pages/Device';
import ProfileEditorPage from './pages/ProfileEditor';
import UsersPage from './pages/Users';
import ReleasesPage from './pages/Releases';
import AuditPage from './pages/Audit';
import AccountPage from './pages/Account';

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/api/auth/me'), retry: false });
}

export default function App() {
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => api.get<{ needsSetup: boolean }>('/api/setup/status') });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/api/auth/me'), retry: false, enabled: setup.data?.needsSetup === false });

  if (setup.isLoading) return <Spinner />;
  if (setup.data?.needsSetup) {
    return (
      <Routes>
        <Route path="*" element={<SetupPage />} />
      </Routes>
    );
  }
  if (me.isLoading) return <Spinner />;
  if (!me.data) {
    return (
      <Routes>
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  if (me.data.mustChangePassword) return <AccountPage forced />;

  return (
    <Routes>
      <Route element={<Layout me={me.data} />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/tenants" element={<TenantsPage />} />
        <Route path="/tenants/:tenantId/*" element={<TenantPage />} />
        <Route path="/tenants/:tenantId/devices/:deviceId" element={<DevicePage />} />
        <Route path="/tenants/:tenantId/profiles/:profileId/edit" element={<ProfileEditorPage />} />
        <Route path="/tenants/:tenantId/profiles/new" element={<ProfileEditorPage />} />
        <Route path="/users" element={<UsersPage />} />
        <Route path="/agent-releases" element={<ReleasesPage />} />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/login" element={<Navigate to="/" />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Route>
    </Routes>
  );
}
