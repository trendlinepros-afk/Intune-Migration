import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Laptop, Play, RotateCcw, Search, Trash2, Ban } from 'lucide-react';
import { api, timeAgo } from '../../lib/api';
import type { Device, Tenant } from '../../lib/types';
import { Badge, Button, Callout, Empty, Input, Modal, OnlineDot, ProgressBar, Select, Spinner, StateBadge, stateLabel, useToast, cx } from '../../components/ui';

type Action = 'readiness_check' | 'start_migration' | 'rollback' | 'cancel' | 'uninstall';

const actionInfo: Record<Action, { title: string; verb: string; tone: 'primary' | 'danger' | 'success' | 'secondary'; body: string }> = {
  readiness_check: { title: 'Run readiness check', verb: 'Run check', tone: 'primary', body: 'The agent scans the computer and reports whether it is safe to migrate. Nothing on the computer is changed.' },
  start_migration: { title: 'Start migration', verb: 'Start migration', tone: 'success', body: 'Each selected computer will show a progress window to the user, join the new tenant, restart, and move the user profile to the new work account. Devices that are not Ready are skipped automatically.' },
  rollback: { title: 'Roll back migration', verb: 'Roll back', tone: 'danger', body: 'Points each profile back at the original account using the safety backup taken before migration. Files are never touched. If the PC left a domain it must be re-joined manually.' },
  cancel: { title: 'Cancel queued migration', verb: 'Cancel', tone: 'secondary', body: 'Only migrations the agent has not started yet can be cancelled.' },
  uninstall: { title: 'Remove agent', verb: 'Remove agent', tone: 'danger', body: 'The agent removes itself from each computer. The device and its full migration history stay in the portal. Local safety backups are kept on the computer.' },
};

export default function TenantDevices({ tenant: t }: { tenant: Tenant }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading } = useQuery({ queryKey: ['devices', t.id], queryFn: () => api.get<Device[]>(`/api/tenants/${t.id}/devices`), refetchInterval: 4000 });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  const [confirm, setConfirm] = useState<{ action: Action; all: boolean } | null>(null);
  const [results, setResults] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const canAct = t.role !== 'readonly';

  const rows = useMemo(() => (data ?? []).filter((d) => {
    if (!showRemoved && d.state === 'uninstalled' && stateFilter !== 'uninstalled') return false;
    if (stateFilter && d.state !== stateFilter) return false;
    const s = search.toLowerCase();
    return !s || d.hostname.toLowerCase().includes(s) || d.mappings.some((m) => m.sourceUsername.toLowerCase().includes(s) || m.targetUpn.toLowerCase().includes(s));
  }), [data, search, stateFilter, showRemoved]);

  // Actions only ever apply to devices that are selected AND visible, so a filter can't hide a selected device.
  const selected = rows.filter((d) => sel.has(d.id));
  const allSelected = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const toggleAll = () => setSel(allSelected ? new Set() : new Set(rows.map((r) => r.id)));
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const d of data ?? []) c[d.state] = (c[d.state] ?? 0) + 1;
    return c;
  }, [data]);

  async function run() {
    if (!confirm) return;
    setBusy(true);
    try {
      const readyIds = (data ?? []).filter((d) => d.state === 'ready').map((d) => d.id);
      const body = confirm.all
        ? (confirm.action === 'start_migration' ? { action: confirm.action, deviceIds: readyIds } : { action: confirm.action, all: true })
        : { action: confirm.action, deviceIds: selected.map((d) => d.id) };
      const r = await api.post(`/api/tenants/${t.id}/devices/actions`, body);
      const ok = r.results.filter((x: any) => x.ok).length;
      const failed = r.results.filter((x: any) => !x.ok);
      toast(failed.length ? 'info' : 'success', `${actionInfo[confirm.action].title}: ${ok} ${confirm.action === 'cancel' ? 'cancelled' : 'sent'}${failed.length ? `, ${failed.length} skipped` : ''}`);
      if (failed.length) setResults(r.results);
      setConfirm(null);
      setSel(new Set());
      qc.invalidateQueries({ queryKey: ['devices', t.id] });
      qc.invalidateQueries({ queryKey: ['tenant', t.id] });
    } catch (e: any) {
      toast('error', e.message);
    } finally {
      setBusy(false);
    }
  }

  const ask = (action: Action, all = false) => setConfirm({ action, all });
  const targetCount = confirm?.all
    ? (data ?? []).filter((d) => (confirm.action === 'start_migration' ? d.state === 'ready' : d.state !== 'uninstalled')).length
    : selected.length;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2 sm:gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input type="search" className="pl-9" placeholder="Search computer or user…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="min-w-0 flex-1 sm:w-52 sm:flex-none">
          <Select value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} aria-label="Filter by status">
            <option value="">All states ({(data ?? []).filter((d) => showRemoved || d.state !== 'uninstalled').length})</option>
            {Object.entries(counts).map(([k, n]) => <option key={k} value={k}>{stateLabel(k)} ({n})</option>)}
          </Select>
        </div>
        <label className="flex items-center gap-2 whitespace-nowrap py-1 text-sm text-slate-600">
          <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} /> Removed ({counts.uninstalled ?? 0})
        </label>
        <div className="hidden flex-1 lg:block" />
        {canAct && (
          <div className="grid w-full grid-cols-2 gap-2 lg:flex lg:w-auto">
            <Button variant="secondary" icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => ask('readiness_check', true)} disabled={!data?.length}>Check all</Button>
            <Button variant="success" icon={<Play className="h-4 w-4" />} onClick={() => ask('start_migration', true)} disabled={!counts.ready}>Migrate ready ({counts.ready ?? 0})</Button>
          </div>
        )}
      </div>

      {canAct && selected.length > 0 && (
        <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2.5 shadow-sm sm:px-4 lg:top-0">
          <span className="mr-1 text-sm font-medium text-blue-900">{selected.length} selected</span>
          <Button size="sm" variant="secondary" icon={<ClipboardCheck className="h-3.5 w-3.5" />} onClick={() => ask('readiness_check')}>Readiness check</Button>
          <Button size="sm" variant="success" icon={<Play className="h-3.5 w-3.5" />} onClick={() => ask('start_migration')}>Start migration</Button>
          <Button size="sm" variant="secondary" icon={<Ban className="h-3.5 w-3.5" />} onClick={() => ask('cancel')}>Cancel queued</Button>
          <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => ask('rollback')}>Roll back</Button>
          <Button size="sm" variant="danger" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => ask('uninstall')}>Remove agent</Button>
          <div className="flex-1" />
          <button className="text-xs text-blue-700 hover:underline" onClick={() => setSel(new Set())}>Clear selection</button>
        </div>
      )}

      {isLoading ? <Spinner /> : !data?.length ? (
        <Empty icon={<Laptop className="h-5 w-5" />} title="No computers yet"
          action={<Link to={`/tenants/${t.id}/profiles`}><Button>Get install script</Button></Link>}>
          Open a migration profile and run its install script on each computer. They will show up here within a minute.
        </Empty>
      ) : (
        <>
        {/* Phones: one card per computer */}
        <div className="space-y-2 md:hidden">
          {canAct && rows.length > 0 && (
            <label className="flex items-center gap-2 px-1 py-1 text-sm text-slate-600">
              <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={allSelected} onChange={toggleAll} /> Select all {rows.length}
            </label>
          )}
          {rows.map((d) => {
            const enabled = d.mappings.filter((m) => m.enabled);
            const pct = d.progress && d.progress.total ? (d.progress.done / d.progress.total) * 100 : 0;
            return (
              <div key={d.id} className={cx('flex gap-3 rounded-xl border bg-white p-3 shadow-sm', sel.has(d.id) ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200', d.state === 'uninstalled' && 'opacity-60')}>
                {canAct && <input type="checkbox" aria-label={`Select ${d.hostname}`} className="mt-1 h-5 w-5 shrink-0 accent-blue-600" checked={sel.has(d.id)} onChange={() => toggle(d.id)} />}
                <Link to={`/tenants/${t.id}/devices/${d.id}`} className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-900">{d.hostname}</div>
                      <div className="truncate text-xs text-slate-500">{[d.manufacturer, d.model].filter(Boolean).join(' ') || '—'}</div>
                    </div>
                    <StateBadge state={d.state} />
                  </div>
                  {d.stateDetail && <div className="mt-1.5 line-clamp-2 text-xs text-slate-600">{d.stateDetail}</div>}
                  {['migrating', 'awaiting_logon'].includes(d.state) && d.progress && <div className="mt-2"><ProgressBar value={pct} /></div>}
                  {d.state === 'not_ready' && d.readiness && (
                    <div className="mt-1 text-xs text-amber-700">{d.readiness.checks.filter((c) => c.status === 'fail').map((c) => c.name).join(', ')}</div>
                  )}
                  <div className="mt-2 space-y-0.5">
                    {enabled.length === 0 ? <span className="text-xs text-amber-700">{d.mappings.length ? 'No accounts selected' : 'Waiting for inventory'}</span> : enabled.map((m) => (
                      <div key={m.id} className="truncate text-xs">
                        <span className="text-slate-500">{m.sourceUsername}</span> <span className="text-slate-400">→</span>{' '}
                        {m.targetUpn ? <span className="font-medium text-slate-800">{m.targetUpn}</span> : <span className="text-amber-700">not mapped</span>}
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                    {d.state === 'uninstalled' ? <span>Removed {timeAgo(d.uninstalledAt)}</span> : <OnlineDot online={d.online} />}
                    <span>{d.profileName ? `${d.profileName} v${d.profileVersion}` : <span className="text-amber-700">No profile</span>}</span>
                    <span>seen {timeAgo(d.lastSeenAt)}</span>
                  </div>
                </Link>
              </div>
            );
          })}
          {rows.length === 0 && <div className="rounded-xl border border-dashed border-slate-300 py-10 text-center text-sm text-slate-500">No devices match your filters.</div>}
        </div>

        <div className="table-card hidden md:block">
          <table className="data">
            <thead>
              <tr>
                <th className="w-10">{canAct && <input type="checkbox" aria-label="Select all" className="accent-blue-600" checked={allSelected} onChange={toggleAll} />}</th>
                <th>Computer</th>
                <th>Users → work account</th>
                <th>Status</th>
                <th>Profile</th>
                <th>Agent</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => {
                const enabled = d.mappings.filter((m) => m.enabled);
                const pct = d.progress && d.progress.total ? (d.progress.done / d.progress.total) * 100 : 0;
                return (
                  <tr key={d.id} className={cx(sel.has(d.id) && 'bg-blue-50/50', d.state === 'uninstalled' && 'opacity-60')}>
                    <td>{canAct && <input type="checkbox" aria-label={`Select ${d.hostname}`} className="accent-blue-600" checked={sel.has(d.id)} onChange={() => toggle(d.id)} />}</td>
                    <td>
                      <Link to={`/tenants/${t.id}/devices/${d.id}`} className="font-medium text-slate-900 hover:text-blue-700">{d.hostname}</Link>
                      <div className="text-xs text-slate-500">{[d.manufacturer, d.model].filter(Boolean).join(' ') || '—'}</div>
                      <div className="mt-0.5 text-xs text-slate-400">{d.joinType === 'domain' ? `Domain: ${d.domainName}` : d.joinType === 'entra' ? 'Entra joined' : d.joinType === 'workgroup' ? 'Workgroup' : d.joinType}</div>
                    </td>
                    <td className="max-w-xs">
                      {enabled.length === 0 ? <span className="text-xs text-amber-700">{d.mappings.length ? 'No accounts selected' : 'Waiting for inventory'}</span> : enabled.map((m) => (
                        <div key={m.id} className="truncate text-xs">
                          <span className="text-slate-600">{m.sourceUsername}</span> <span className="text-slate-400">→</span>{' '}
                          {m.targetUpn ? <span className="font-medium text-slate-800">{m.targetUpn}</span> : <span className="text-amber-700">not mapped</span>}
                        </div>
                      ))}
                    </td>
                    <td className="min-w-52">
                      <StateBadge state={d.state} />
                      <div className="mt-1 max-w-60 truncate text-xs text-slate-500" title={d.stateDetail}>{d.stateDetail}</div>
                      {['migrating', 'awaiting_logon'].includes(d.state) && d.progress && <div className="mt-1.5 w-48"><ProgressBar value={pct} /></div>}
                      {d.state === 'not_ready' && d.readiness && (
                        <div className="mt-1 text-xs text-amber-700">{d.readiness.checks.filter((c) => c.status === 'fail').map((c) => c.name).join(', ')}</div>
                      )}
                    </td>
                    <td className="text-xs">
                      {d.profileName ? <><div className="font-medium text-slate-700">{d.profileName}</div><Badge>v{d.profileVersion}</Badge></> : <span className="text-amber-700">None</span>}
                    </td>
                    <td>
                      {d.state === 'uninstalled' ? <span className="text-xs text-slate-500">Removed {timeAgo(d.uninstalledAt)}</span> : <OnlineDot online={d.online} />}
                      <div className="text-xs text-slate-400">v{d.agentVersion || '?'} · {timeAgo(d.lastSeenAt)}</div>
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={6} className="py-10 text-center text-sm text-slate-500">No devices match your filters.</td></tr>}
            </tbody>
          </table>
        </div>
        </>
      )}

      <Modal open={!!confirm} onClose={() => setConfirm(null)} title={confirm ? actionInfo[confirm.action].title : ''}
        footer={confirm && <>
          <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant={actionInfo[confirm.action].tone} loading={busy} disabled={!targetCount} onClick={run}>{actionInfo[confirm.action].verb} on {targetCount} device{targetCount === 1 ? '' : 's'}</Button>
        </>}>
        {confirm && (
          <div className="space-y-3 text-sm text-slate-600">
            <p>{actionInfo[confirm.action].body}</p>
            {confirm.all && <Callout tone="amber">{confirm.action === 'start_migration'
              ? <>This starts the migration on <b>every Ready device</b> in {t.name} ({targetCount}).</>
              : <>This applies to <b>every</b> device in {t.name} ({targetCount}). Devices that are not in the right state are skipped and listed afterwards.</>}</Callout>}
            {!confirm.all && selected.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs">
                {selected.map((d) => <div key={d.id} className="flex justify-between py-0.5"><span className="font-medium">{d.hostname}</span><span>{stateLabel(d.state)}</span></div>)}
              </div>
            )}
            {confirm.action === 'start_migration' && (
              <Callout tone="blue" title="Safety rules (always on)">
                The migration only starts on a device whose latest readiness check passed in the last 24 hours. Every user profile is backed up before it changes, and nothing is ever deleted.
              </Callout>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!results} onClose={() => setResults(null)} title="Some devices were skipped" footer={<Button onClick={() => setResults(null)}>OK</Button>}>
        <div className="max-h-96 space-y-1 overflow-y-auto text-sm">
          {results?.map((r) => (
            <div key={r.deviceId} className="flex flex-wrap justify-between gap-x-4 border-b border-slate-100 py-1.5">
              <span className="font-medium">{r.hostname}</span>
              <span className={r.ok ? 'text-emerald-700' : 'text-amber-700'}>{r.message}</span>
            </div>
          ))}
        </div>
      </Modal>
    </>
  );
}
