import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Plus } from 'lucide-react';
import { api, fmtDate } from '../lib/api';
import type { Tenant } from '../lib/types';
import { Badge, Button, Empty, Field, Input, Modal, PageHeader, Spinner, Textarea, useToast } from '../components/ui';
import { useMe } from '../App';
import { StateBar } from './Dashboard';

export default function TenantsPage() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const { data, isLoading } = useQuery({ queryKey: ['tenants'], queryFn: () => api.get<Tenant[]>('/api/tenants'), refetchInterval: 10000 });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', notes: '', brandingName: '' });
  const [busy, setBusy] = useState(false);
  const isAdmin = me.data?.globalRole === 'global_admin';

  async function create() {
    setBusy(true);
    try {
      const r = await api.post('/api/tenants', form);
      await qc.invalidateQueries({ queryKey: ['tenants'] });
      toast('success', `Tenant "${form.name}" created`);
      setOpen(false);
      nav(`/tenants/${r.id}`);
    } catch (e: any) {
      toast('error', e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Tenants" subtitle="Each client you migrate gets its own tenant, with its own profiles, devices and history."
        actions={isAdmin && <Button icon={<Plus className="h-4 w-4" />} onClick={() => { setForm({ name: '', notes: '', brandingName: '' }); setOpen(true); }}>New tenant</Button>} />
      {isLoading ? <Spinner /> : !data?.length ? (
        <Empty icon={<Building2 className="h-5 w-5" />} title="No tenants yet" action={isAdmin && <Button onClick={() => setOpen(true)}>Create your first tenant</Button>}>
          A tenant represents one of your clients.
        </Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.map((t) => (
            <Link key={t.id} to={`/tenants/${t.id}`} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-blue-300 hover:shadow sm:p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  {t.brandingLogo
                    ? <img src={t.brandingLogo} alt="" className="h-10 w-10 shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1" />
                    : <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-sm font-semibold text-white" style={{ background: t.brandingColor }}>
                      {t.name.slice(0, 2).toUpperCase()}
                    </div>}
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900">{t.name}</div>
                    <div className="text-xs text-slate-500">Created {fmtDate(t.createdAt).split(',')[0]}</div>
                  </div>
                </div>
                {t.archived ? <Badge>Archived</Badge> : <Badge tone={t.role === 'admin' ? 'blue' : 'slate'}>{t.role}</Badge>}
              </div>
              <div className="mt-5 grid grid-cols-3 gap-2 text-center">
                <div><div className="text-lg font-semibold text-slate-900">{t.stats.total}</div><div className="text-[11px] text-slate-500">Devices</div></div>
                <div><div className="text-lg font-semibold text-slate-900">{t.stats.online}</div><div className="text-[11px] text-slate-500">Online</div></div>
                <div><div className="text-lg font-semibold text-emerald-600">{t.stats.migrated ?? 0}</div><div className="text-[11px] text-slate-500">Migrated</div></div>
              </div>
              <div className="mt-4"><StateBar byState={t.stats.byState} total={t.stats.total} /></div>
            </Link>
          ))}
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="New tenant"
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={busy} disabled={!form.name.trim()} onClick={create}>Create tenant</Button></>}>
        <div className="space-y-4">
          <Field label="Client name"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Contoso Ltd" /></Field>
          <Field label="Name shown to end users" hint="Shown in the progress window on each computer. Defaults to the client name.">
            <Input value={form.brandingName} onChange={(e) => setForm({ ...form, brandingName: e.target.value })} placeholder="Contoso IT" />
          </Field>
          <Field label="Notes"><Textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}
