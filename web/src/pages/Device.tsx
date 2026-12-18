import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ClipboardCheck, Eye, HardDrive, Play, RotateCcw, Trash2, Ban, Cpu, User, Monitor } from 'lucide-react';
import { api, duration, fmtBytes, fmtDate, timeAgo } from '../lib/api';
import type { DeviceDetail, EntraUser, Migration, Profile } from '../lib/types';
import { Badge, Button, Callout, Card, CopyBox, Modal, OnlineDot, ProgressBar, Select, Spinner, StateBadge, StatusIcon, Tabs, stateLabel, useToast, cx } from '../components/ui';
import { useTenant } from './Tenant';
import { TargetPicker } from './tenant/Accounts';

const commandLabel: Record<string, string> = {
  start_migration: 'Start migration', rollback: 'Roll back', uninstall: 'Remove agent', cancel: 'Cancel migration', readiness_check: 'Readiness check',
};

function MigrationTimeline({ m }: { m: Migration }) {
  const done = m.steps.filter((s) => ['succeeded', 'warning', 'skipped'].includes(s.status)).length;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        <StateBadge state={m.status} />
        <span className="text-slate-500">Started {fmtDate(m.startedAt ?? m.createdAt)} by {m.startedBy ?? 'system'}</span>
        {m.profileName && <Badge>{m.profileName} v{m.profileVersion}</Badge>}
        {m.finishedAt && <span className="text-slate-500">· took {duration(m.startedAt ?? m.createdAt, m.finishedAt)}</span>}
      </div>
      <div className="mb-5"><ProgressBar value={(done / m.steps.length) * 100} tone={m.status === 'failed' ? 'red' : m.status === 'succeeded' ? 'green' : 'blue'} /></div>
      {m.error && <div className="mb-4"><Callout tone="red" title="Migration stopped safely">{m.error}</Callout></div>}
      <ol className="relative space-y-0">
        {m.steps.map((s, i) => (
          <li key={s.key} className="flex gap-3">
            <div className="flex flex-col items-center">
              <StatusIcon status={s.status} className="h-5 w-5" />
              {i < m.steps.length - 1 && <div className={cx('my-1 w-px flex-1', ['succeeded', 'warning', 'skipped'].includes(s.status) ? 'bg-emerald-300' : 'bg-slate-200')} />}
            </div>
            <div className="min-w-0 flex-1 pb-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className={cx('min-w-0 text-sm font-medium', s.status === 'pending' ? 'text-slate-400' : 'text-slate-900')}>{s.name}</span>
                {s.startedAt && s.status !== 'pending' && <span className="shrink-0 text-xs text-slate-400">{duration(s.startedAt, s.finishedAt)}</span>}
              </div>
              {s.message && <div className={cx('break-words text-xs', s.status === 'failed' ? 'text-red-600' : s.status === 'warning' ? 'text-amber-700' : 'text-slate-500')}>{s.message}</div>}
            </div>
          </li>
        ))}
      </ol>
      {m.summary && (
        <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="mb-2 text-sm font-semibold text-slate-800">Summary</div>
          <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2 md:grid-cols-3">
            {Object.entries(m.summary).filter(([, v]) => typeof v !== 'object').map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2"><dt className="text-slate-500">{k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())}</dt><dd className="font-medium text-slate-800">{String(v)}</dd></div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

export default function DevicePage() {
  const { tenantId = '', deviceId = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const tenant = useTenant(tenantId);
  const { data: d, isLoading } = useQuery({ queryKey: ['device', deviceId], queryFn: () => api.get<DeviceDetail>(`/api/devices/${deviceId}`), refetchInterval: 3000 });
  const logs = useQuery({ queryKey: ['device-logs', deviceId], queryFn: () => api.get<any[]>(`/api/devices/${deviceId}/logs?limit=500`), refetchInterval: 4000 });
  const users = useQuery({ queryKey: ['entra-users', tenantId], queryFn: () => api.get<EntraUser[]>(`/api/tenants/${tenantId}/entra-users`) });
  const profiles = useQuery({ queryKey: ['profiles', tenantId], queryFn: () => api.get<Profile[]>(`/api/tenants/${tenantId}/profiles`) });
  const [tab, setTab] = useState('migration');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState<{ username: string; password: string } | null>(null);
  const [migIdx, setMigIdx] = useState(0);

  if (isLoading || !d || !tenant.data) return <Spinner />;
  const t = tenant.data;
  const canAct = t.role !== 'readonly';
  const mig = d.migrations[migIdx];
  const locked = ['queued', 'migrating', 'awaiting_logon', 'uninstalled'].includes(d.state);

  async function action(a: string) {
    setBusy(true);
    try {
      const r = await api.post(`/api/tenants/${tenantId}/devices/actions`, { action: a, deviceIds: [d!.id] });
      const res = r.results[0];
      toast(res.ok ? 'success' : 'error', res.ok ? 'Sent to the agent' : res.message);
      setConfirm(null);
      qc.invalidateQueries({ queryKey: ['device', deviceId] });
    } catch (e: any) { toast('error', e.message); } finally { setBusy(false); }
  }

  async function assign(pvId: string) {
    try {
      await api.patch(`/api/devices/${d!.id}`, { profileVersionId: pvId });
      toast('success', 'Profile assigned. Run the readiness check again.');
      qc.invalidateQueries({ queryKey: ['device', deviceId] });
    } catch (e: any) { toast('error', e.message); }
  }

  async function showRecovery() {
    try { setRecovery(await api.post(`/api/devices/${d!.id}/recovery-password`)); } catch (e: any) { toast('error', e.message); }
  }

  const inv = d.inventory ?? {};
  const confirmText: Record<string, string> = {
    start_migration: 'Start the migration on this computer now? The user will see a progress window and a countdown first.',
    rollback: 'Point the user profile(s) back at the original account using the safety backup? Files are not touched.',
    uninstall: 'Remove the agent from this computer? Its record and migration history stay in the portal.',
    cancel: 'Cancel the queued migration before the agent starts it?',
    readiness_check: 'Run a readiness check now?',
  };

  return (
    <>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Link to={`/tenants/${tenantId}/devices`} aria-label="Back to devices" className="-ml-2 shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-100 sm:ml-0"><ArrowLeft className="h-5 w-5 sm:h-4 sm:w-4" /></Link>
          <div className="hidden rounded-lg bg-slate-100 p-2.5 sm:block"><Monitor className="h-5 w-5 text-slate-600" /></div>
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1 break-all text-lg font-semibold text-slate-900 sm:text-xl">{d.hostname} <StateBadge state={d.state} /></h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-slate-500">
              <span className="truncate">{t.name}</span>
              {d.state === 'uninstalled' ? <span>Agent removed {fmtDate(d.uninstalledAt)}</span> : <OnlineDot online={d.online} />}
              <span>Last seen {timeAgo(d.lastSeenAt)}</span>
            </div>
          </div>
        </div>
        {canAct && d.state !== 'uninstalled' && (
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
            <Button variant="secondary" icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => setConfirm('readiness_check')} disabled={locked}>Readiness check</Button>
            {d.state === 'queued' && <Button variant="secondary" icon={<Ban className="h-4 w-4" />} onClick={() => setConfirm('cancel')}>Cancel</Button>}
            {['failed', 'completed', 'awaiting_logon'].includes(d.state) && <Button variant="secondary" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setConfirm('rollback')}>Roll back</Button>}
            <Button variant="success" icon={<Play className="h-4 w-4" />} onClick={() => setConfirm('start_migration')} disabled={!['ready', 'failed', 'rolled_back'].includes(d.state)}>Start migration</Button>
            <Button variant="danger" icon={<Trash2 className="h-4 w-4" />} onClick={() => setConfirm('uninstall')} disabled={['queued', 'migrating', 'awaiting_logon', 'uninstalling'].includes(d.state)}>Remove agent</Button>
          </div>
        )}
      </div>

      {d.stateDetail && <div className="mb-5"><Callout tone={d.state === 'failed' ? 'red' : d.state === 'completed' ? 'green' : d.state === 'not_ready' ? 'amber' : 'blue'}>{d.stateDetail}</Callout></div>}

      <div className="grid gap-5 sm:gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-5 sm:space-y-6 lg:col-span-2">
          <Tabs value={tab} onChange={setTab} tabs={[
            { key: 'migration', label: 'Migration' }, { key: 'readiness', label: 'Readiness' }, { key: 'users', label: `Users (${d.mappings.length})` },
            { key: 'logs', label: 'Logs' }, { key: 'commands', label: 'History' },
          ]} />

          {tab === 'migration' && (
            <Card title="Migration progress" actions={d.migrations.length > 1 && (
              <Select className="w-full max-w-64 sm:text-xs" value={migIdx} onChange={(e) => setMigIdx(Number(e.target.value))} aria-label="Choose migration">
                {d.migrations.map((m, i) => <option key={m.id} value={i}>{fmtDate(m.createdAt)} — {stateLabel(m.status)}</option>)}
              </Select>
            )}>
              {mig ? <MigrationTimeline m={mig} /> : <div className="py-8 text-center text-sm text-slate-500">No migration has been run on this computer yet.</div>}
            </Card>
          )}

          {tab === 'readiness' && (
            <Card title="Readiness check" subtitle={d.readinessAt ? `Checked ${timeAgo(d.readinessAt)}` : 'Not checked yet'}>
              {!d.readiness ? <div className="py-8 text-center text-sm text-slate-500">Run a readiness check to see whether this computer can be migrated.</div> : (
                <>
                  <div className="mb-4"><Callout tone={d.readiness.ready ? 'green' : 'amber'}>{d.readiness.ready ? 'This computer is ready to migrate.' : 'Fix the items marked with a red cross, then run the check again.'}</Callout></div>
                  <ul className="divide-y divide-slate-100">
                    {d.readiness.checks.map((c) => (
                      <li key={c.key} className="flex gap-3 py-2.5">
                        <StatusIcon status={c.status} className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0"><div className="text-sm font-medium text-slate-800">{c.name}</div><div className="break-words text-xs text-slate-500">{c.message}</div></div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
          )}

          {tab === 'users' && (
            <Card title="User profiles on this computer" subtitle="Tick an account and choose its new work account to include it in the migration">
              {!d.mappings.length ? <div className="py-8 text-center text-sm text-slate-500">Waiting for the agent to report user profiles.</div> : (
                <ul className="-my-2 divide-y divide-slate-100">
                  {d.mappings.map((m) => {
                    const p = (inv.profiles ?? []).find((x: any) => x.sid === m.sourceSid);
                    return (
                      <li key={m.id} className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between md:gap-4">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-sm font-medium"><User className="h-4 w-4 shrink-0 text-slate-400" /><span className="break-all">{m.sourceUsername}</span>{p?.loaded && <Badge tone="blue">signed in</Badge>}</div>
                          <div className="truncate font-mono text-[11px] text-slate-400">{m.sourcePath}</div>
                          <div className="text-xs text-slate-500">{fmtBytes(p?.sizeBytes)} · last used {p?.lastUseTime ? timeAgo(p.lastUseTime) : '—'}</div>
                        </div>
                        <TargetPicker tenantId={tenantId} deviceId={d.id} mapping={m} users={users.data ?? []} disabled={!canAct || locked} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          )}

          {tab === 'logs' && (
            <Card title="Agent log" bodyClass="p-0">
              <div className="max-h-[70dvh] overflow-y-auto rounded-b-xl bg-slate-950 p-3 font-mono text-[11px] leading-relaxed sm:max-h-[560px] sm:p-4 sm:text-xs">
                {(logs.data ?? []).length === 0 && <div className="text-slate-500">No log entries yet.</div>}
                {(logs.data ?? []).map((l) => (
                  <div key={l.id} className={'break-words ' + (l.level === 'error' ? 'text-red-400' : l.level === 'warn' ? 'text-amber-300' : 'text-slate-300')}>
                    <span className="text-slate-500">{new Date(l.ts).toLocaleTimeString()}</span> {l.message}
                  </div>
                ))}
              </div>
            </Card>
          )}

          {tab === 'commands' && (
            <Card title="Command history" bodyClass="p-0 overflow-x-auto">
              <table className="data min-w-[480px]">
                <thead><tr><th>Action</th><th>Status</th><th>Requested</th><th>By</th></tr></thead>
                <tbody>
                  {d.commands.length === 0 && <tr><td colSpan={4} className="py-8 text-center text-sm text-slate-500">No commands sent yet.</td></tr>}
                  {d.commands.map((c) => (
                    <tr key={c.id}>
                      <td className="text-sm font-medium">{commandLabel[c.type] ?? c.type.replace(/_/g, ' ')}</td>
                      <td><Badge tone={c.status === 'completed' ? 'green' : c.status === 'failed' ? 'red' : c.status === 'cancelled' ? 'slate' : 'blue'}>{c.status}</Badge></td>
                      <td className="text-xs text-slate-500">{fmtDate(c.createdAt)}</td>
                      <td className="text-xs">{c.createdBy ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-5 sm:space-y-6">
          <Card title="Migration profile">
            {d.profileName ? <div className="mb-3 text-sm"><b>{d.profileName}</b> <Badge tone="blue">v{d.profileVersion}</Badge></div> : <div className="mb-3 text-sm text-amber-700">No profile assigned</div>}
            {canAct && !locked && (
              <Select value={d.profileVersionId ?? ''} onChange={(e) => e.target.value && assign(e.target.value)}>
                <option value="">Change profile…</option>
                {(profiles.data ?? []).filter((p) => !p.archived).flatMap((p) => p.versions.map((v) => (
                  <option key={v.id} value={v.id}>{p.name} — v{v.version}{v === p.versions[0] ? ' (latest)' : ''}</option>
                )))}
              </Select>
            )}
          </Card>

          <Card title="Computer">
            <dl className="space-y-2 text-sm">
              {[
                ['Model', [d.manufacturer, d.model].filter(Boolean).join(' ') || '—'],
                ['Serial', d.serial || '—'],
                ['Windows', `${d.osName} ${d.osBuild}`],
                ['Currently joined to', d.joinType === 'domain' ? `Domain ${d.domainName}` : d.joinType === 'entra' ? `Entra ID ${d.domainName}` : d.joinType],
                ['Agent version', d.agentVersion],
                ['IP address', d.lastIp ?? '—'],
                ['First seen', fmtDate(d.createdAt)],
              ].map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="shrink-0 text-slate-500">{k}</dt><dd className="min-w-0 break-words text-right font-medium text-slate-800">{v}</dd></div>)}
            </dl>
            {inv.extra?.disks && (
              <div className="mt-4 space-y-2">
                {inv.extra.disks.map((k: any) => (
                  <div key={k.name}>
                    <div className="flex justify-between gap-2 text-xs"><span className="flex items-center gap-1"><HardDrive className="h-3 w-3" />{k.name}</span><span>{fmtBytes(k.free)} free of {fmtBytes(k.size)}</span></div>
                    <ProgressBar value={((k.size - k.free) / k.size) * 100} tone={k.free / k.size < 0.1 ? 'red' : 'blue'} />
                  </div>
                ))}
              </div>
            )}
          </Card>

          {d.hasRecoveryAdmin && canAct && (
            <Card title="Recovery admin account">
              <p className="mb-3 text-xs text-slate-500">A temporary local administrator created by the agent so you can always get into this PC. Viewing the password is recorded in the audit log.</p>
              <Button size="sm" variant="secondary" icon={<Eye className="h-3.5 w-3.5" />} onClick={showRecovery}>Show credentials</Button>
            </Card>
          )}

          {inv.browsers?.length > 0 && (
            <Card title="Browsers found">
              <ul className="space-y-1.5 text-sm">
                {inv.browsers.map((b: any, i: number) => (
                  <li key={i} className="flex justify-between gap-3"><span className="min-w-0">{b.browser}{(b.user || b.profile) && <span className="block truncate text-xs text-slate-400">{[b.user, b.profile].filter(Boolean).join(' · ')}</span>}</span><span className="shrink-0 text-xs text-slate-500">{b.bookmarks ?? 0} bookmarks</span></li>
                ))}
              </ul>
            </Card>
          )}
          {inv.extra?.cpu && <div className="flex items-center gap-2 text-xs text-slate-400"><Cpu className="h-3 w-3" />{inv.extra.cpu}</div>}
        </div>
      </div>

      <Modal open={!!confirm} onClose={() => setConfirm(null)} title={confirm ? `${commandLabel[confirm]} — ${d.hostname}` : ''}
        footer={<><Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button><Button variant={confirm === 'uninstall' || confirm === 'rollback' ? 'danger' : confirm === 'start_migration' ? 'success' : 'primary'} loading={busy} onClick={() => confirm && action(confirm)}>{confirm ? commandLabel[confirm] : 'Confirm'}</Button></>}>
        <p className="text-sm text-slate-600">{confirm && confirmText[confirm]}</p>
      </Modal>

      <Modal open={!!recovery} onClose={() => setRecovery(null)} title="Recovery admin credentials" footer={<Button onClick={() => setRecovery(null)}>Close</Button>}>
        {recovery && (
          <div className="space-y-3">
            <div><div className="mb-1 text-sm font-medium text-slate-700">Username</div><CopyBox value={`.\\${recovery.username}`} /></div>
            <div><div className="mb-1 text-sm font-medium text-slate-700">Password</div><CopyBox value={recovery.password} /></div>
            <p className="text-xs text-slate-500">Sign in on the computer with "Other user". The account is removed automatically after a verified migration.</p>
          </div>
        )}
      </Modal>
    </>
  );
}
