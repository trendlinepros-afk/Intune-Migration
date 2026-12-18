import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, RefreshCw, UserPlus, Wand2, Users } from 'lucide-react';
import { api, timeAgo } from '../../lib/api';
import type { Device, EntraUser, Mapping, Tenant } from '../../lib/types';
import { Badge, Button, Callout, Empty, Field, Input, Modal, Spinner, Textarea, useToast, cx } from '../../components/ui';

export function TargetPicker({ tenantId, deviceId, mapping, users, disabled }: { tenantId: string; deviceId: string; mapping: Mapping; users: EntraUser[]; disabled?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState(mapping.targetUpn);
  const [dirty, setDirty] = useState(false);
  const listId = `eu-${tenantId}`;
  // Follow changes made elsewhere (auto-match, CSV import, another tab) unless the user is mid-edit.
  // Without this, a stale empty box could be saved on blur and wipe a good mapping.
  useEffect(() => { if (!dirty) setValue(mapping.targetUpn); }, [mapping.targetUpn, dirty]);

  async function commit(upn: string, enabled = true) {
    setDirty(false);
    const u = users.find((x) => x.upn.toLowerCase() === upn.trim().toLowerCase());
    if (upn.trim() && !u) { toast('error', `${upn} is not a known work account. Sync from Entra ID or add it first.`); setValue(mapping.targetUpn); return; }
    if ((u?.upn ?? '') === mapping.targetUpn && enabled === mapping.enabled) { setValue(mapping.targetUpn); return; }
    try {
      await api.put(`/api/devices/${deviceId}/mappings/${mapping.id}`, { targetObjectId: u?.object_id ?? null, enabled: u ? enabled : false });
      if (u && u.upn !== mapping.targetUpn) toast('success', `${mapping.sourceUsername} → ${u.upn}`);
      await Promise.all([qc.invalidateQueries({ queryKey: ['devices', tenantId] }), qc.invalidateQueries({ queryKey: ['device', deviceId] })]);
    } catch (e: any) { toast('error', e.message); setValue(mapping.targetUpn); }
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <input type="checkbox" className="h-5 w-5 shrink-0 accent-blue-600 sm:h-4 sm:w-4" title="Migrate this account" aria-label="Migrate this account" disabled={disabled || !mapping.targetUpn}
        checked={mapping.enabled} onChange={(e) => commit(mapping.targetUpn, e.target.checked)} />
      <input list={listId} disabled={disabled} value={value} placeholder="Choose work account…" type="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        className={cx('min-w-0 flex-1 rounded-md border px-2 py-1.5 text-base sm:w-72 sm:flex-none sm:py-1 sm:text-sm disabled:bg-slate-50', mapping.targetUpn ? 'border-slate-300' : 'border-amber-300 bg-amber-50/50')}
        onChange={(e) => { setDirty(true); setValue(e.target.value); }} onBlur={() => { if (dirty && value !== mapping.targetUpn) commit(value); else setDirty(false); }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setDirty(false); setValue(mapping.targetUpn); } }} />
      <datalist id={listId}>{users.filter((u) => u.enabled).map((u) => <option key={u.object_id} value={u.upn}>{u.display_name}</option>)}</datalist>
      {mapping.matchMethod !== 'none' && <Badge tone={mapping.matchMethod === 'auto' ? 'violet' : 'slate'}>{mapping.matchMethod}</Badge>}
    </div>
  );
}

export default function TenantAccounts({ tenant: t }: { tenant: Tenant }) {
  const qc = useQueryClient();
  const toast = useToast();
  const devices = useQuery({ queryKey: ['devices', t.id], queryFn: () => api.get<Device[]>(`/api/tenants/${t.id}/devices`), refetchInterval: 10000 });
  const users = useQuery({ queryKey: ['entra-users', t.id], queryFn: () => api.get<EntraUser[]>(`/api/tenants/${t.id}/entra-users`) });
  const [busy, setBusy] = useState('');
  const [csvOpen, setCsvOpen] = useState(false);
  const [csv, setCsv] = useState('');
  const [csvResults, setCsvResults] = useState<any[] | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [add, setAdd] = useState({ upn: '', objectId: '', displayName: '' });
  const [filter, setFilter] = useState<'all' | 'unmapped'>('all');
  const canAct = t.role !== 'readonly';
  const graphReady = t.entraTenantId && t.graphClientId && t.graphSecretSet;

  const rows = useMemo(() => {
    const out: { d: Device; m: Mapping }[] = [];
    for (const d of devices.data ?? []) {
      if (d.state === 'uninstalled') continue;
      for (const m of d.mappings) if (filter === 'all' || !m.targetUpn) out.push({ d, m });
    }
    return out;
  }, [devices.data, filter]);
  const unmapped = (devices.data ?? []).filter((d) => d.state !== 'uninstalled').flatMap((d) => d.mappings).filter((m) => !m.targetUpn).length;

  async function act(name: string, fn: () => Promise<any>) {
    setBusy(name);
    try { await fn(); } catch (e: any) { toast('error', e.message); } finally { setBusy(''); }
  }

  const sync = () => act('sync', async () => {
    const r = await api.post(`/api/tenants/${t.id}/graph/sync`);
    toast('success', `Synced ${r.count} work accounts from Entra ID`);
    qc.invalidateQueries({ queryKey: ['entra-users', t.id] });
    qc.invalidateQueries({ queryKey: ['tenant', t.id] });
  });
  const autoMatch = () => act('match', async () => {
    const r = await api.post(`/api/tenants/${t.id}/auto-match`);
    toast(r.matched ? 'success' : 'info', `Auto-matched ${r.matched} account(s). ${r.unmatched} still need a choice.`);
    qc.invalidateQueries({ queryKey: ['devices', t.id] });
  });
  const importCsv = () => act('csv', async () => {
    const r = await api.post(`/api/tenants/${t.id}/mapping-csv`, { csv });
    setCsvResults(r.results);
    qc.invalidateQueries({ queryKey: ['devices', t.id] });
  });
  const addUser = () => act('add', async () => {
    await api.post(`/api/tenants/${t.id}/entra-users`, add);
    toast('success', `${add.upn} added`);
    setAddOpen(false);
    setAdd({ upn: '', objectId: '', displayName: '' });
    qc.invalidateQueries({ queryKey: ['entra-users', t.id] });
  });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-slate-600">
          <b>{users.data?.length ?? 0}</b> work accounts known{t.entraSyncedAt ? <> · last synced {timeAgo(t.entraSyncedAt)}</> : null} · <b className={unmapped ? 'text-amber-700' : ''}>{unmapped}</b> local accounts without a work account
        </div>
        {canAct && (
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
            <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} loading={busy === 'sync'} disabled={!graphReady} onClick={sync} title={graphReady ? '' : 'Connect Entra ID in Settings first'}>Sync from Entra ID</Button>
            <Button variant="secondary" icon={<UserPlus className="h-4 w-4" />} onClick={() => setAddOpen(true)}>Add manually</Button>
            <Button variant="secondary" icon={<FileUp className="h-4 w-4" />} onClick={() => { setCsv(''); setCsvResults(null); setCsvOpen(true); }}>Import CSV</Button>
            <Button icon={<Wand2 className="h-4 w-4" />} loading={busy === 'match'} onClick={autoMatch}>Auto-match</Button>
          </div>
        )}
      </div>

      {!graphReady && <div className="mb-4"><Callout tone="blue">Connect Microsoft Entra ID under <Link className="font-medium underline" to={`/tenants/${t.id}/settings`}>Settings</Link> to pull the client's work accounts automatically. You can also add accounts by hand using their Object ID.</Callout></div>}

      <div className="no-scrollbar mb-3 flex gap-2 overflow-x-auto text-sm">
        {(['all', 'unmapped'] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={cx('shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 sm:py-1', filter === f ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200')}>
            {f === 'all' ? 'All accounts' : `Needs a work account (${unmapped})`}
          </button>
        ))}
      </div>

      {devices.isLoading || users.isLoading ? <Spinner /> : !rows.length ? (
        <Empty icon={<Users className="h-5 w-5" />} title={filter === 'unmapped' ? 'Every account has a work account' : 'No accounts found yet'}>
          Accounts appear here once the agent on each computer reports its local user profiles.
        </Empty>
      ) : (
        <>
        <div className="space-y-2 md:hidden">
          {rows.map(({ d, m }) => (
            <div key={m.id} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-slate-900">{m.sourceUsername}</div>
                  <div className="truncate font-mono text-[11px] text-slate-400">{m.sourcePath}</div>
                </div>
                <Link to={`/tenants/${t.id}/devices/${d.id}`} className="shrink-0 text-xs font-medium text-blue-700">{d.hostname}</Link>
              </div>
              <TargetPicker tenantId={t.id} deviceId={d.id} mapping={m} users={users.data ?? []}
                disabled={!canAct || ['queued', 'migrating', 'awaiting_logon'].includes(d.state)} />
            </div>
          ))}
        </div>
        <div className="table-card hidden md:block">
          <table className="data">
            <thead><tr><th>Computer</th><th>Current account</th><th>Profile folder</th><th>New work account (tick = migrate)</th></tr></thead>
            <tbody>
              {rows.map(({ d, m }) => (
                <tr key={m.id}>
                  <td><Link to={`/tenants/${t.id}/devices/${d.id}`} className="font-medium text-slate-900 hover:text-blue-700">{d.hostname}</Link></td>
                  <td className="text-sm">{m.sourceUsername}<div className="font-mono text-[11px] text-slate-400">{m.sourceSid}</div></td>
                  <td className="font-mono text-xs text-slate-500">{m.sourcePath}</td>
                  <td><TargetPicker tenantId={t.id} deviceId={d.id} mapping={m} users={users.data ?? []}
                    disabled={!canAct || ['queued', 'migrating', 'awaiting_logon'].includes(d.state)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      <Modal wide open={csvOpen} onClose={() => setCsvOpen(false)} title="Import user mapping from CSV"
        footer={<><Button variant="secondary" onClick={() => setCsvOpen(false)}>Close</Button><Button loading={busy === 'csv'} disabled={!csv.trim()} onClick={importCsv}>Import</Button></>}>
        <div className="space-y-3">
          <p className="text-sm text-slate-600">One row per account: <code className="rounded bg-slate-100 px-1">computer name, current username, new work email</code>. A header row is optional.</p>
          <Textarea rows={8} className="font-mono text-xs" value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'hostname,source_username,target_upn\nCONTOSO-LT01,jsmith,john.smith@contoso.com\nCONTOSO-LT02,CONTOSO\\mjones,mary.jones@contoso.com'} />
          <input type="file" accept=".csv,.txt,text/csv" className="w-full text-sm" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} />
          {csvResults && (
            <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 text-xs">
              {csvResults.map((r, i) => (
                <div key={i} className="flex flex-wrap justify-between gap-x-4 border-b border-slate-100 px-3 py-1.5">
                  <span className="min-w-0 break-all font-mono">{r.line}</span><span className={r.ok ? 'text-emerald-700' : 'text-red-600'}>{r.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add a work account manually"
        footer={<><Button variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Button><Button loading={busy === 'add'} onClick={addUser} disabled={!add.upn || !add.objectId}>Add</Button></>}>
        <div className="space-y-4">
          <Callout tone="blue">The Object ID is in the Entra admin centre → Users → the user → Overview. The agent uses it to work out the account's Windows SID.</Callout>
          <Field label="Work email / UPN"><Input type="email" autoCapitalize="none" autoCorrect="off" value={add.upn} onChange={(e) => setAdd({ ...add, upn: e.target.value })} placeholder="john.smith@contoso.com" /></Field>
          <Field label="Object ID"><Input className="font-mono" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={add.objectId} onChange={(e) => setAdd({ ...add, objectId: e.target.value.trim() })} placeholder="00000000-0000-0000-0000-000000000000" /></Field>
          <Field label="Display name"><Input value={add.displayName} onChange={(e) => setAdd({ ...add, displayName: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}
