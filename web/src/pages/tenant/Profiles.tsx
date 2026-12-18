import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, FileCog, Download, Pencil, Plus, Terminal, Archive, ArrowUpCircle, Package } from 'lucide-react';
import { api, fmtBytes, fmtDate } from '../../lib/api';
import type { Profile, Tenant } from '../../lib/types';
import { Badge, Button, Callout, Card, CopyBox, Empty, Field, Input, Modal, Spinner, useToast } from '../../components/ui';

export function describeConfig(c: any): string[] {
  const out: string[] = [];
  out.push(c.mode === 'copy' ? 'Copy mode (new profile)' : 'In-place (profile reassigned)');
  out.push({ auto: 'Auto-detect source', local_to_entra: 'Local → Entra', domain_to_entra: 'Domain → Entra', entra_to_entra: 'Tenant → tenant' }[c.scenario as string] ?? c.scenario);
  const browsers = ['edge', 'chrome', 'firefox', 'brave'].filter((b) => c.browsers?.[b]?.enabled);
  out.push(`${browsers.length} browser${browsers.length === 1 ? '' : 's'}`);
  const settings = Object.values(c.settings ?? {}).filter(Boolean).length;
  out.push(`${settings} settings`);
  if (c.safety?.fullBackup !== 'never') out.push(c.safety?.fullBackup === 'always' ? 'Full backup: always' : 'Full backup: if space');
  if (c.safety?.createRecoveryAdmin) out.push('Recovery admin');
  return out;
}

export default function TenantProfiles({ tenant: t }: { tenant: Tenant }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const { data, isLoading } = useQuery({ queryKey: ['profiles', t.id], queryFn: () => api.get<Profile[]>(`/api/tenants/${t.id}/profiles`) });
  const [script, setScript] = useState<{ profile: Profile; oneLiner: string; script: string; fileName: string } | null>(null);
  const [clone, setClone] = useState<{ profile: Profile; name: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const isAdmin = t.role === 'admin';
  const canTech = t.role !== 'readonly';

  async function openScript(p: Profile) {
    try {
      const r = await api.get(`/api/profiles/${p.id}/script`);
      setScript({ profile: p, ...r });
    } catch (e: any) { toast('error', e.message); }
  }

  async function doClone() {
    if (!clone) return;
    try {
      const r = await api.post(`/api/tenants/${t.id}/profiles`, { name: clone.name, description: clone.profile.description, cloneFromVersionId: clone.profile.versions[0].id, notes: `Cloned from ${clone.profile.name} v${clone.profile.versions[0].version}` });
      toast('success', 'Profile cloned');
      setClone(null);
      await qc.invalidateQueries({ queryKey: ['profiles', t.id] });
      nav(`/tenants/${t.id}/profiles/${r.id}/edit`);
    } catch (e: any) { toast('error', e.message); }
  }

  async function archive(p: Profile, archived: boolean) {
    try {
      await api.patch(`/api/profiles/${p.id}`, { archived });
      toast('success', archived ? `${p.name} archived` : `${p.name} restored`);
      qc.invalidateQueries({ queryKey: ['profiles', t.id] });
    } catch (e: any) { toast('error', e.message); }
  }

  async function assignLatest(p: Profile) {
    try {
      const r = await api.post(`/api/profiles/${p.id}/assign-latest`);
      toast('success', `${r.updated} device(s) moved to v${p.versions[0].version}`);
      qc.invalidateQueries({ queryKey: ['profiles', t.id] });
    } catch (e: any) { toast('error', e.message); }
  }

  function download() {
    if (!script) return;
    const blob = new Blob([script.script.replace(/\n/g, '\r\n')], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = script.fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  if (isLoading) return <Spinner />;
  const list = (data ?? []).filter((p) => showArchived || !p.archived);

  return (
    <>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-slate-500">
          A profile is a saved recipe for how a migration runs. Every save creates a new version, and each device remembers the exact version it ran,
          so you can try a new version without losing the old one.
        </p>
        <div className="flex shrink-0 items-center justify-between gap-3">
          <label className="flex items-center gap-2 whitespace-nowrap text-sm text-slate-600"><input type="checkbox" className="h-4 w-4 accent-blue-600" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Show archived</label>
          {isAdmin && <Link to={`/tenants/${t.id}/profiles/new`}><Button icon={<Plus className="h-4 w-4" />}>New profile</Button></Link>}
        </div>
      </div>

      {!list.length ? (
        <Empty icon={<FileCog className="h-5 w-5" />} title="No migration profiles yet" action={isAdmin && <Link to={`/tenants/${t.id}/profiles/new`}><Button>Build a profile</Button></Link>}>
          Build a profile to choose what gets migrated, then get the install script for your computers.
        </Empty>
      ) : (
        <div className="space-y-4">
          {list.map((p) => {
            const latest = p.versions[0];
            const onOld = p.versions.slice(1).reduce((a, v) => a + v.deviceCount, 0);
            return (
              <Card key={p.id}
                title={<span className="flex flex-wrap items-center gap-2">{p.name} <Badge tone="blue">v{latest?.version}</Badge> {p.archived && <Badge>Archived</Badge>}</span>}
                subtitle={p.description || undefined}
                actions={<>
                  {canTech && <Button size="sm" icon={<Terminal className="h-3.5 w-3.5" />} onClick={() => openScript(p)}>Get install script</Button>}
                  {isAdmin && <Link to={`/tenants/${t.id}/profiles/${p.id}/edit`}><Button size="sm" variant="secondary" icon={<Pencil className="h-3.5 w-3.5" />}>Edit</Button></Link>}
                  {isAdmin && <Button size="sm" variant="secondary" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => setClone({ profile: p, name: `${p.name} (copy)` })}>Clone</Button>}
                  {isAdmin && <Button size="sm" variant="ghost" icon={<Archive className="h-3.5 w-3.5" />} onClick={() => archive(p, !p.archived)}>{p.archived ? 'Restore' : 'Archive'}</Button>}
                </>}>
                <div className="flex flex-wrap gap-1.5 [&>*]:max-w-full [&>*]:truncate">
                  {describeConfig(latest.config).map((s) => <Badge key={s}>{s}</Badge>)}
                  {latest.ppkg
                    ? <Badge tone="green"><Package className="mr-1 h-3 w-3" />{latest.ppkg.name} ({fmtBytes(latest.ppkg.size)})</Badge>
                    : <Badge tone="amber">No provisioning package — migrations can't start yet</Badge>}
                </div>
                {onOld > 0 && canTech && (
                  <div className="mt-3"><Callout tone="amber">
                    {onOld} device(s) are still on an older version of this profile.{' '}
                    <button className="font-medium underline" onClick={() => assignLatest(p)}><ArrowUpCircle className="mb-0.5 inline h-3.5 w-3.5" /> Move them to v{latest.version}</button>
                  </Callout></div>
                )}
                <details className="mt-4 min-w-0">
                  <summary className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-700">Version history ({p.versions.length})</summary>
                  <div className="mt-2 overflow-x-auto"><table className="data min-w-[560px]">
                    <thead><tr><th>Version</th><th>Notes</th><th>Package</th><th>Devices</th><th>Saved</th></tr></thead>
                    <tbody>
                      {p.versions.map((v) => (
                        <tr key={v.id}>
                          <td><Badge tone={v === latest ? 'blue' : 'slate'}>v{v.version}</Badge></td>
                          <td className="text-xs text-slate-600">{v.notes || '—'}</td>
                          <td className="text-xs text-slate-500">{v.ppkg ? v.ppkg.name : '—'}</td>
                          <td className="text-xs">{v.deviceCount}</td>
                          <td className="text-xs text-slate-500">{fmtDate(v.createdAt)} {v.createdBy && `by ${v.createdBy}`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table></div>
                </details>
              </Card>
            );
          })}
        </div>
      )}

      <Modal wide open={!!script} onClose={() => setScript(null)} title={`Install script — ${script?.profile.name}`}
        footer={<><Button variant="secondary" onClick={() => setScript(null)}>Close</Button><Button icon={<Download className="h-4 w-4" />} onClick={download}>Download .ps1</Button></>}>
        {script && (
          <div className="space-y-4">
            {!script.profile.versions[0].ppkg && <Callout tone="amber">This profile has no provisioning package yet. Agents can be installed and readiness-checked, but migrations won't start until you upload one.</Callout>}
            <Field plain label="Option 1 — one-line command" hint="Paste into an elevated PowerShell or Command Prompt, or into your RMM's 'run script as SYSTEM' action.">
              <CopyBox value={script.oneLiner} />
            </Field>
            <Field plain label="Option 2 — full script" hint="The same installer as a file. It checks the download's SHA-256 hash before installing.">
              <CopyBox multiline value={script.script} />
            </Field>
            <Callout tone="blue">Installing the agent changes nothing on the computer. It reports its inventory and waits for you to start a migration from this portal.</Callout>
          </div>
        )}
      </Modal>

      <Modal open={!!clone} onClose={() => setClone(null)} title="Clone profile"
        footer={<><Button variant="secondary" onClick={() => setClone(null)}>Cancel</Button><Button onClick={doClone} disabled={!clone?.name.trim()}>Clone & edit</Button></>}>
        <Field label="New profile name"><Input autoFocus value={clone?.name ?? ''} onChange={(e) => clone && setClone({ ...clone, name: e.target.value })} /></Field>
      </Modal>
    </>
  );
}
