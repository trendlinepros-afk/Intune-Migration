import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutDashboard, Building2, Users, PackageCheck, ScrollText, LogOut, ArrowRightLeft, UserCircle } from 'lucide-react';
import { api } from '../lib/api';
import type { Me, Tenant } from '../lib/types';
import { cx } from './ui';

const roleLabel: Record<string, string> = {
  global_admin: 'Global admin', global_tech: 'Global technician', global_readonly: 'Global read-only', none: 'Tenant user',
};

export default function Layout({ me }: { me: Me }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const tenants = useQuery({ queryKey: ['tenants'], queryFn: () => api.get<Tenant[]>('/api/tenants'), refetchInterval: 15000 });

  const link = ({ isActive }: { isActive: boolean }) =>
    cx('flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
      isActive ? 'bg-white/10 text-white' : 'text-slate-400 hover:bg-white/5 hover:text-white');

  async function logout() {
    await api.post('/api/auth/logout');
    qc.clear();
    nav('/');
    location.reload();
  }

  const isAdmin = me.globalRole === 'global_admin';
  return (
    <div className="flex h-full">
      <aside className="flex w-64 shrink-0 flex-col bg-slate-900">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <div className="rounded-lg bg-blue-600 p-1.5"><ArrowRightLeft className="h-4 w-4 text-white" /></div>
          <div>
            <div className="text-sm font-semibold text-white">Intune Migration</div>
            <div className="text-[11px] text-slate-400">MSP Portal</div>
          </div>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3">
          <NavLink to="/" end className={link}><LayoutDashboard className="h-4 w-4" /> Dashboard</NavLink>
          <NavLink to="/tenants" end className={link}><Building2 className="h-4 w-4" /> Tenants</NavLink>
          <div className="ml-4 space-y-0.5 border-l border-slate-700 pl-3">
            {(tenants.data ?? []).filter((t) => !t.archived).map((t) => (
              <NavLink key={t.id} to={`/tenants/${t.id}`} className={({ isActive }) =>
                cx('flex items-center justify-between rounded-md px-2 py-1.5 text-xs', isActive ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-white')}>
                <span className="truncate">{t.name}</span>
                {t.stats.byState.migrating ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-400" /> : null}
              </NavLink>
            ))}
          </div>
          {isAdmin && (
            <>
              <div className="px-3 pb-1 pt-5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Administration</div>
              <NavLink to="/users" className={link}><Users className="h-4 w-4" /> Portal users</NavLink>
              <NavLink to="/agent-releases" className={link}><PackageCheck className="h-4 w-4" /> Agent versions</NavLink>
            </>
          )}
          <NavLink to="/audit" className={link}><ScrollText className="h-4 w-4" /> Audit log</NavLink>
        </nav>
        <div className="border-t border-slate-800 p-3">
          <NavLink to="/account" className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-white/5">
            <UserCircle className="h-8 w-8 text-slate-500" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-white">{me.displayName || me.username}</div>
              <div className="truncate text-xs text-slate-400">{roleLabel[me.globalRole]}</div>
            </div>
          </NavLink>
          <button onClick={logout} className="mt-1 flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-400 hover:bg-white/5 hover:text-white">
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-7xl px-8 py-7">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
