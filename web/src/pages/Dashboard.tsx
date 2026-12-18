import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Building2, CheckCircle2, Laptop, Loader2, Wifi, XCircle } from 'lucide-react';
import { api, timeAgo } from '../lib/api';
import { Card, Empty, PageHeader, Spinner, Stat, StateBadge, cx } from '../components/ui';

const segments: { key: string; cls: string; label: string }[] = [
  { key: 'completed', cls: 'bg-emerald-500', label: 'Completed' },
  { key: 'awaiting_logon', cls: 'bg-violet-500', label: 'Awaiting sign-in' },
  { key: 'migrating', cls: 'bg-blue-500', label: 'Migrating' },
  { key: 'queued', cls: 'bg-indigo-400', label: 'Queued' },
  { key: 'ready', cls: 'bg-emerald-200', label: 'Ready' },
  { key: 'not_ready', cls: 'bg-amber-400', label: 'Not ready' },
  { key: 'registered', cls: 'bg-slate-300', label: 'Registered' },
  { key: 'failed', cls: 'bg-red-500', label: 'Failed' },
  { key: 'rolled_back', cls: 'bg-orange-400', label: 'Rolled back' },
  { key: 'uninstalled', cls: 'bg-slate-400', label: 'Agent removed' },
];

export function StateBar({ byState, total }: { byState: Record<string, number>; total: number }) {
  if (!total) return <div className="h-2 rounded-full bg-slate-100" />;
  return (
    <div className="flex h-2 overflow-hidden rounded-full bg-slate-100">
      {segments.map((s) => byState[s.key] ? <div key={s.key} className={s.cls} style={{ width: `${(byState[s.key] / total) * 100}%` }} title={`${s.label}: ${byState[s.key]}`} /> : null)}
    </div>
  );
}

export function StateLegend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {segments.map((s) => <span key={s.key} className="flex items-center gap-1.5 text-xs text-slate-500"><span className={cx('h-2 w-2 rounded-full', s.cls)} />{s.label}</span>)}
    </div>
  );
}

export default function DashboardPage() {
  const { data, isLoading } = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get('/api/dashboard'), refetchInterval: 5000 });
  if (isLoading || !data) return <Spinner />;
  const t = data.totals as Record<string, number>;
  const all = Object.values(t).reduce((a: number, b: any) => a + b, 0);
  const inProgress = (t.migrating ?? 0) + (t.queued ?? 0) + (t.awaiting_logon ?? 0);

  return (
    <>
      <PageHeader title="Dashboard" subtitle="Migration status across all of your tenants" />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        <Stat label="Tenants" value={data.tenants.length} icon={<Building2 className="h-5 w-5" />} tone="slate" />
        <Stat label="Devices" value={all} icon={<Laptop className="h-5 w-5" />} tone="blue" />
        <Stat label="Agents online" value={data.online} icon={<Wifi className="h-5 w-5" />} tone="violet" />
        <Stat label="In progress" value={inProgress} icon={<Loader2 className="h-5 w-5" />} tone="amber" />
        <Stat label="Migrated" value={data.migrated ?? 0} icon={<CheckCircle2 className="h-5 w-5" />} tone="green" hint={t.failed ? `${t.failed} failed` : undefined} />
      </div>

      <div className="mt-5 grid gap-5 sm:mt-6 sm:gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Tenants" subtitle="Device status per client" bodyClass="p-0">
          {data.tenants.length === 0 ? (
            <div className="p-5"><Empty icon={<Building2 className="h-5 w-5" />} title="No tenants yet">Create a tenant for each client you are migrating.</Empty></div>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.tenants.map((tn: any) => {
                const active = tn.total - (tn.byState.uninstalled ?? 0);
                return (
                  <Link key={tn.id} to={`/tenants/${tn.id}`} className="block px-4 py-4 hover:bg-slate-50 sm:px-5">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <div className="min-w-0 font-medium text-slate-900">{tn.name}</div>
                      <div className="flex items-center gap-3 text-xs text-slate-500 sm:gap-4">
                        <span>{tn.online}/{active} online</span>
                        <span className="font-medium text-slate-700">{tn.migrated ?? 0}/{tn.total} migrated</span>
                        {tn.byState.failed ? <span className="flex items-center gap-1 text-red-600"><XCircle className="h-3.5 w-3.5" />{tn.byState.failed} failed</span> : null}
                      </div>
                    </div>
                    <StateBar byState={tn.byState} total={tn.total} />
                  </Link>
                );
              })}
              <div className="px-4 py-3 sm:px-5"><StateLegend /></div>
            </div>
          )}
        </Card>

        <Card title="Recent migrations" bodyClass="p-0">
          {data.recent.length === 0 ? <div className="p-5 text-sm text-slate-500">No migrations have been run yet.</div> : (
            <ul className="divide-y divide-slate-100">
              {data.recent.map((m: any) => (
                <li key={m.id}>
                  <Link to={`/tenants/${m.tenant_id}/devices/${m.device_id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-slate-900">{m.hostname}</div>
                      <div className="truncate text-xs text-slate-500">{m.tenant_name} · {timeAgo(m.created_at)}</div>
                    </div>
                    <StateBadge state={m.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
