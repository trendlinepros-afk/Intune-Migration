import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, CircleDashed, Download, FileCog, KeyRound, Laptop, Play, Users } from 'lucide-react';
import { api, timeAgo } from '../../lib/api';
import type { Profile, Tenant } from '../../lib/types';
import { Card, Stat, cx } from '../../components/ui';
import { StateBar, StateLegend } from '../Dashboard';

export default function TenantOverview({ tenant: t }: { tenant: Tenant }) {
  const profiles = useQuery({ queryKey: ['profiles', t.id], queryFn: () => api.get<Profile[]>(`/api/tenants/${t.id}/profiles`) });
  const activity = useQuery({ queryKey: ['activity', t.id], queryFn: () => api.get<any[]>(`/api/tenants/${t.id}/activity`), refetchInterval: 5000 });
  const s = t.stats.byState;
  const hasPpkg = (profiles.data ?? []).some((p) => p.versions[0]?.ppkg);

  const steps = [
    { done: !!(t.entraTenantId && t.graphSecretSet), icon: KeyRound, title: 'Connect Microsoft Entra ID', text: 'Lets the portal look up the client\'s work accounts.', to: 'settings' },
    { done: (profiles.data ?? []).length > 0 && hasPpkg, icon: FileCog, title: 'Build a migration profile', text: 'Choose what to bring over and upload the provisioning package.', to: 'profiles' },
    { done: t.stats.total > 0, icon: Download, title: 'Install the agent', text: 'Run the profile\'s install script on each computer, or push it with your RMM.', to: 'profiles' },
    { done: (s.ready ?? 0) + (t.stats.migrated ?? 0) > 0, icon: Users, title: 'Check user mapping & readiness', text: 'Match each local account to its work account, then run the readiness check.', to: 'accounts' },
    { done: (t.stats.migrated ?? 0) > 0, icon: Play, title: 'Start migrations', text: 'Pick one, several, or all devices and start.', to: 'devices' },
  ];

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5">
        <div className="col-span-2 sm:col-span-1"><Stat label="Devices" value={t.stats.total} icon={<Laptop className="h-5 w-5" />} tone="blue" /></div>
        <Stat label="Ready" value={s.ready ?? 0} tone="green" />
        <Stat label="In progress" value={(s.migrating ?? 0) + (s.queued ?? 0) + (s.awaiting_logon ?? 0)} tone="amber" />
        <Stat label="Migrated" value={t.stats.migrated ?? 0} tone="green" />
        <Stat label="Failed / rolled back" value={(s.failed ?? 0) + (s.rolled_back ?? 0)} tone="red" />
      </div>

      <Card title="Migration progress">
        <StateBar byState={s} total={t.stats.total} />
        <div className="mt-3"><StateLegend /></div>
      </Card>

      <div className="grid gap-5 sm:gap-6 lg:grid-cols-2">
        <Card title="Getting started" subtitle="Steps to migrate this client">
          <ol className="space-y-3">
            {steps.map((st, i) => (
              <li key={i}>
                <Link to={`/tenants/${t.id}/${st.to}`} className="flex items-start gap-3 rounded-lg p-2 -m-2 hover:bg-slate-50">
                  {st.done ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" /> : <CircleDashed className="mt-0.5 h-5 w-5 shrink-0 text-slate-300" />}
                  <div>
                    <div className={cx('text-sm font-medium', st.done ? 'text-slate-500 line-through decoration-slate-300' : 'text-slate-900')}>{i + 1}. {st.title}</div>
                    <div className="text-xs text-slate-500">{st.text}</div>
                  </div>
                </Link>
              </li>
            ))}
          </ol>
        </Card>
        <Card title="Live activity" subtitle="Latest events reported by agents" bodyClass="p-0">
          {!activity.data?.length ? <div className="p-5 text-sm text-slate-500">No activity yet.</div> : (
            <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {activity.data.map((a) => (
                <li key={a.id} className="flex gap-3 px-4 py-2.5 text-sm sm:px-5">
                  <span className={cx('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', a.level === 'error' ? 'bg-red-500' : a.level === 'warn' ? 'bg-amber-500' : 'bg-blue-400')} />
                  <div className="min-w-0 flex-1 break-words">
                    <Link to={`/tenants/${t.id}/devices/${a.device_id}`} className="font-medium text-slate-900 hover:underline">{a.hostname}</Link>
                    <span className="text-slate-600"> — {a.message}</span>
                  </div>
                  <span className="shrink-0 text-xs text-slate-400">{timeAgo(a.ts)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
