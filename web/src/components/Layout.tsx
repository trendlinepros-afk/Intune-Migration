import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutDashboard, Building2, Users, PackageCheck, ScrollText, LogOut, ArrowRightLeft, UserCircle, Menu, X } from 'lucide-react';
import { api } from '../lib/api';
import type { Me, Tenant } from '../lib/types';
import { cx } from './ui';

const roleLabel: Record<string, string> = {
  global_admin: 'Global admin', global_tech: 'Global technician', global_readonly: 'Global read-only', none: 'Tenant user',
};

export async function signOut(qc: ReturnType<typeof useQueryClient>) {
  try { await api.post('/api/auth/logout'); } catch { /* signing out anyway */ }
  qc.clear();
  location.replace('/');
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <div className="rounded-lg bg-blue-600 p-1.5"><ArrowRightLeft className="h-4 w-4 text-white" /></div>
      <div>
        <div className="text-sm font-semibold text-white">Intune Migration</div>
        <div className="text-[11px] text-slate-400">MSP Portal</div>
      </div>
    </div>
  );
}

export default function Layout({ me }: { me: Me }) {
  const qc = useQueryClient();
  const loc = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const tenants = useQuery({ queryKey: ['tenants'], queryFn: () => api.get<Tenant[]>('/api/tenants'), refetchInterval: 15000 });

  // Close the phone menu whenever the page changes, and scroll the new page to the top.
  useEffect(() => { setMenuOpen(false); window.scrollTo(0, 0); mainRef.current?.scrollTo(0, 0); }, [loc.pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const h = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    window.addEventListener('keydown', h);
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', h); };
  }, [menuOpen]);

  const link = ({ isActive }: { isActive: boolean }) =>
    cx('flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors lg:py-2',
      isActive ? 'bg-white/10 text-white' : 'text-slate-400 hover:bg-white/5 hover:text-white');

  const isAdmin = me.globalRole === 'global_admin';
  const sidebar = (
    <>
      <nav className="flex-1 space-y-1 overflow-y-auto overscroll-contain px-3">
        <NavLink to="/" end className={link}><LayoutDashboard className="h-4 w-4" /> Dashboard</NavLink>
        <NavLink to="/tenants" end className={link}><Building2 className="h-4 w-4" /> Tenants</NavLink>
        <div className="ml-4 space-y-0.5 border-l border-slate-700 pl-3">
          {(tenants.data ?? []).filter((t) => !t.archived).map((t) => (
            <NavLink key={t.id} to={`/tenants/${t.id}`} className={({ isActive }) =>
              cx('flex items-center justify-between gap-2 rounded-md px-2 py-2 text-[13px] lg:py-1.5 lg:text-xs', isActive ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-white')}>
              <span className="truncate">{t.name}</span>
              {t.stats.byState.migrating ? <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-blue-400" title="Migrations running" /> : null}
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
      <div className="border-t border-slate-800 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <NavLink to="/account" className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-white/5">
          <UserCircle className="h-8 w-8 shrink-0 text-slate-500" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-white">{me.displayName || me.username}</div>
            <div className="truncate text-xs text-slate-400">{roleLabel[me.globalRole]}</div>
          </div>
        </NavLink>
        <button onClick={() => signOut(qc)} className="mt-1 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-400 hover:bg-white/5 hover:text-white lg:py-2">
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-full lg:flex lg:h-full">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col bg-slate-900 lg:flex">
        <div className="px-5 py-5"><Brand /></div>
        {sidebar}
      </aside>

      {/* Phone / tablet top bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between bg-slate-900 px-3 pb-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] lg:hidden">
        <NavLink to="/" className="pl-1"><Brand /></NavLink>
        <button onClick={() => setMenuOpen(true)} aria-label="Open menu" className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white">
          <Menu className="h-6 w-6" />
        </button>
      </header>

      {/* Phone / tablet slide-in menu */}
      <div className={cx('fixed inset-0 z-40 lg:hidden', menuOpen ? '' : 'pointer-events-none')} aria-hidden={!menuOpen}>
        <div className={cx('absolute inset-0 bg-slate-900/50 transition-opacity', menuOpen ? 'opacity-100' : 'opacity-0')} onClick={() => setMenuOpen(false)} />
        <aside className={cx('absolute inset-y-0 left-0 flex w-[82%] max-w-xs flex-col bg-slate-900 shadow-2xl transition-transform duration-200',
          menuOpen ? 'translate-x-0' : '-translate-x-full')}>
          <div className="flex items-center justify-between px-4 pb-4 pt-[max(1rem,env(safe-area-inset-top))]">
            <Brand />
            <button onClick={() => setMenuOpen(false)} aria-label="Close menu" className="rounded-lg p-2 text-slate-400 hover:bg-white/10 hover:text-white"><X className="h-5 w-5" /></button>
          </div>
          {sidebar}
        </aside>
      </div>

      <main ref={mainRef} className="min-w-0 flex-1 lg:overflow-y-auto">
        <div className="mx-auto max-w-7xl px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 lg:px-8 lg:py-7">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
