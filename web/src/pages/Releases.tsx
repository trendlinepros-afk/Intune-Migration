import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PackageCheck, Upload } from 'lucide-react';
import { api, fileToBase64, fmtBytes, fmtDate } from '../lib/api';
import { Badge, Button, Callout, Checkbox, Empty, Field, Input, Modal, PageHeader, Spinner, Textarea, useToast } from '../components/ui';

export default function ReleasesPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading } = useQuery({ queryKey: ['releases'], queryFn: () => api.get<any[]>('/api/agent-releases'), refetchInterval: 15000 });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<{ version: string; notes: string; file: File | null; makeCurrent: boolean }>({ version: '', notes: '', file: null, makeCurrent: true });
  const [busy, setBusy] = useState(false);

  async function upload() {
    if (!f.file) return;
    setBusy(true);
    try {
      await api.post('/api/agent-releases', { version: f.version, notes: f.notes, makeCurrent: f.makeCurrent, data: await fileToBase64(f.file) });
      toast('success', `Agent ${f.version} uploaded`);
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['releases'] });
    } catch (e: any) { toast('error', e.message); } finally { setBusy(false); }
  }

  async function makeCurrent(v: string) {
    try {
      await api.post(`/api/agent-releases/${v}/current`);
      toast('success', `${v} is now the current version. Agents will update within a minute.`);
      qc.invalidateQueries({ queryKey: ['releases'] });
    } catch (e: any) { toast('error', e.message); }
  }

  return (
    <>
      <PageHeader title="Agent versions" subtitle="Agents check in every 30 seconds and update themselves to the current version. They never update in the middle of a migration."
        actions={<Button icon={<Upload className="h-4 w-4" />} onClick={() => { setF({ version: '', notes: '', file: null, makeCurrent: true }); setOpen(true); }}>Upload version</Button>} />
      <div className="mb-4"><Callout tone="blue">Each deployment of this portal includes the agent built from the same code and registers it automatically. You only need to upload a version by hand for special builds, such as a code-signed one.</Callout></div>
      {isLoading ? <Spinner /> : !data?.length ? <Empty icon={<PackageCheck className="h-5 w-5" />} title="No agent versions yet">Deploy the portal with the bundled agent, or upload a build.</Empty> : (
        <>
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm md:hidden">
          {data.map((r) => (
            <li key={r.version} className="flex items-start justify-between gap-3 p-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 font-medium">{r.version} {r.isCurrent && <Badge tone="green">current</Badge>}<Badge>{r.source}</Badge></div>
                {r.notes && <div className="text-xs text-slate-500">{r.notes}</div>}
                <div className="mt-1 text-xs text-slate-500">{r.devices} device(s) · {fmtBytes(r.size)} · {fmtDate(r.createdAt)}</div>
                <div className="truncate font-mono text-[11px] text-slate-400">SHA-256 {r.sha256.slice(0, 16)}…</div>
              </div>
              {!r.isCurrent && <Button size="sm" variant="secondary" onClick={() => makeCurrent(r.version)}>Make current</Button>}
            </li>
          ))}
        </ul>
        <div className="table-card hidden md:block">
          <table className="data min-w-[720px]">
            <thead><tr><th>Version</th><th>Source</th><th>Size</th><th>Devices running it</th><th>Added</th><th>SHA-256</th><th /></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.version}>
                  <td className="font-medium">{r.version} {r.isCurrent && <Badge tone="green">current</Badge>}<div className="text-xs font-normal text-slate-500">{r.notes}</div></td>
                  <td><Badge>{r.source}</Badge></td>
                  <td className="text-xs">{fmtBytes(r.size)}</td>
                  <td className="text-xs">{r.devices}</td>
                  <td className="text-xs text-slate-500">{fmtDate(r.createdAt)}</td>
                  <td className="font-mono text-[11px] text-slate-400">{r.sha256.slice(0, 16)}…</td>
                  <td className="text-right">{!r.isCurrent && <Button size="sm" variant="secondary" onClick={() => makeCurrent(r.version)}>Make current</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Upload agent version"
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={busy} disabled={!f.file || !f.version} onClick={upload}>Upload</Button></>}>
        <div className="space-y-4">
          <Field label="Version" hint="Must match the version built into the agent, e.g. 1.0.3"><Input value={f.version} onChange={(e) => setF({ ...f, version: e.target.value.trim() })} /></Field>
          <Field label="Agent package (.zip)"><input type="file" accept=".zip,application/zip" className="w-full text-sm" onChange={(e) => setF({ ...f, file: e.target.files?.[0] ?? null })} /></Field>
          <Field label="Release notes"><Textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
          <Checkbox checked={f.makeCurrent} onChange={(v) => setF({ ...f, makeCurrent: v })} label="Make this the current version" description="All online agents that aren't busy will update to it." />
        </div>
      </Modal>
    </>
  );
}
