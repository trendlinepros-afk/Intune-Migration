import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound, Palette, PlugZap, Save, Building2 } from 'lucide-react';
import { api, fileToDataUrl } from '../../lib/api';
import type { Tenant } from '../../lib/types';
import { Button, Callout, Card, CopyBox, Field, Input, Modal, Textarea, useToast } from '../../components/ui';

export default function TenantSettings({ tenant: t }: { tenant: Tenant }) {
  const qc = useQueryClient();
  const toast = useToast();
  const isAdmin = t.role === 'admin';
  const [f, setF] = useState({
    name: t.name, notes: t.notes, brandingName: t.brandingName, brandingColor: t.brandingColor, brandingLogo: t.brandingLogo, supportText: t.supportText,
    entraTenantId: t.entraTenantId, graphClientId: t.graphClientId, graphClientSecret: '',
  });
  const [busy, setBusy] = useState('');
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [regen, setRegen] = useState(false);

  async function save(part: string, body: any) {
    setBusy(part);
    try {
      await api.patch(`/api/tenants/${t.id}`, body);
      toast('success', 'Saved');
      qc.invalidateQueries({ queryKey: ['tenant', t.id] });
      qc.invalidateQueries({ queryKey: ['tenants'] });
      if (body.graphClientSecret) setF((x) => ({ ...x, graphClientSecret: '' }));
    } catch (e: any) { toast('error', e.message); } finally { setBusy(''); }
  }

  async function testGraph() {
    setBusy('test');
    setTest(null);
    try { setTest(await api.post(`/api/tenants/${t.id}/graph/test`)); } catch (e: any) { setTest({ ok: false, message: e.message }); } finally { setBusy(''); }
  }

  async function regenerate() {
    setBusy('regen');
    try {
      await api.post(`/api/tenants/${t.id}/regenerate-token`);
      setRegen(false);
      toast('success', 'New enrollment token created. Old install scripts no longer work.');
      qc.invalidateQueries({ queryKey: ['tenant', t.id] });
    } catch (e: any) { toast('error', e.message); } finally { setBusy(''); }
  }

  const dis = !isAdmin;
  return (
    <div className="grid gap-5 sm:gap-6 lg:grid-cols-2">
      <Card title={<span className="flex items-center gap-2"><Building2 className="h-4 w-4" /> Tenant details</span>}
        actions={isAdmin && <Button size="sm" icon={<Save className="h-3.5 w-3.5" />} loading={busy === 'details'} onClick={() => save('details', { name: f.name, notes: f.notes })}>Save</Button>}>
        <div className="space-y-4">
          <Field label="Client name"><Input disabled={dis} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Notes"><Textarea disabled={dis} rows={4} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
          {isAdmin && (
            <Button variant="secondary" size="sm" onClick={() => save('details', { archived: !t.archived })}>{t.archived ? 'Restore tenant' : 'Archive tenant'}</Button>
          )}
        </div>
      </Card>

      <Card title={<span className="flex items-center gap-2"><Palette className="h-4 w-4" /> End-user branding</span>} subtitle="Shown in the progress window on each computer"
        actions={isAdmin && <Button size="sm" icon={<Save className="h-3.5 w-3.5" />} loading={busy === 'brand'} onClick={() => save('brand', { brandingName: f.brandingName, brandingColor: f.brandingColor, brandingLogo: f.brandingLogo, supportText: f.supportText })}>Save</Button>}>
        <div className="space-y-4">
          <Field label="Company name shown to users"><Input disabled={dis} value={f.brandingName} onChange={(e) => setF({ ...f, brandingName: e.target.value })} placeholder={t.name} /></Field>
          <div className="flex flex-wrap gap-4">
            <Field label="Accent colour"><input disabled={dis} type="color" value={f.brandingColor} onChange={(e) => setF({ ...f, brandingColor: e.target.value })} className="h-10 w-20 rounded border border-slate-300" /></Field>
            <Field plain label="Logo (PNG or JPEG, under 300 KB)">
              <div className="flex flex-wrap items-center gap-3">
                {f.brandingLogo && <img src={f.brandingLogo} alt="Logo" className="h-10 w-10 rounded border object-contain" />}
                <input disabled={dis} type="file" accept="image/png,image/jpeg" className="max-w-full text-sm" onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  if (file.size > 300_000) return toast('error', 'Logo must be under 300 KB');
                  setF({ ...f, brandingLogo: await fileToDataUrl(file) });
                }} />
                {f.brandingLogo && !dis && <button className="text-xs text-red-600" onClick={() => setF({ ...f, brandingLogo: null })}>Remove</button>}
              </div>
            </Field>
          </div>
          <Field label="Help text" hint="e.g. 'Problems? Call the help desk on 555-0100'"><Input disabled={dis} value={f.supportText} onChange={(e) => setF({ ...f, supportText: e.target.value })} /></Field>
          <div className="overflow-hidden rounded-lg border border-slate-200">
            <div className="break-words px-4 py-2 text-sm font-semibold text-white" style={{ background: f.brandingColor }}>{f.brandingName || t.name} — Moving you to your work account</div>
            <div className="bg-white px-4 py-3 text-xs text-slate-500">Preview of the window header · {f.supportText || 'No help text'}</div>
          </div>
        </div>
      </Card>

      <Card title={<span className="flex items-center gap-2"><PlugZap className="h-4 w-4" /> Microsoft Entra ID connection</span>}
        subtitle="Used only to read the client's user list (User.Read.All, application permission)."
        actions={isAdmin && <>
          <Button size="sm" variant="secondary" loading={busy === 'test'} onClick={testGraph}>Test</Button>
          <Button size="sm" icon={<Save className="h-3.5 w-3.5" />} loading={busy === 'graph'} onClick={() => save('graph', { entraTenantId: f.entraTenantId, graphClientId: f.graphClientId, ...(f.graphClientSecret ? { graphClientSecret: f.graphClientSecret } : {}) })}>Save</Button>
        </>}>
        <div className="space-y-4">
          <Field label="Directory (tenant) ID"><Input disabled={dis} className="font-mono" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={f.entraTenantId} onChange={(e) => setF({ ...f, entraTenantId: e.target.value.trim() })} placeholder="contoso.onmicrosoft.com or GUID" /></Field>
          <Field label="Application (client) ID"><Input disabled={dis} className="font-mono" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={f.graphClientId} onChange={(e) => setF({ ...f, graphClientId: e.target.value.trim() })} /></Field>
          <Field label="Client secret" hint={t.graphSecretSet ? 'A secret is saved (encrypted). Leave blank to keep it.' : 'Stored encrypted.'}>
            <Input disabled={dis} type="password" autoComplete="off" value={f.graphClientSecret} onChange={(e) => setF({ ...f, graphClientSecret: e.target.value })} placeholder={t.graphSecretSet ? '••••••••••••' : ''} />
          </Field>
          {test && <Callout tone={test.ok ? 'green' : 'red'}>{test.message}</Callout>}
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer font-medium">How to create the app registration</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-4">
              <li>Entra admin centre → App registrations → New registration (single tenant).</li>
              <li>API permissions → Add → Microsoft Graph → Application → <b>User.Read.All</b> → Grant admin consent.</li>
              <li>Certificates & secrets → New client secret. Copy the value here.</li>
              <li>Copy the Application (client) ID and Directory (tenant) ID from the Overview page.</li>
            </ol>
          </details>
        </div>
      </Card>

      {t.enrollmentToken && (
        <Card title={<span className="flex items-center gap-2"><KeyRound className="h-4 w-4" /> Agent enrollment token</span>} subtitle="Built into every install script for this tenant">
          <CopyBox value={t.enrollmentToken} />
          <p className="mt-3 text-xs text-slate-500">Anyone with this token can register a computer to this tenant (but cannot read data or start migrations). Regenerate it if a script leaks. Agents that are already installed keep working.</p>
          {isAdmin && <Button className="mt-3" size="sm" variant="danger" onClick={() => setRegen(true)}>Regenerate token</Button>}
        </Card>
      )}

      <Modal open={regen} onClose={() => setRegen(false)} title="Regenerate enrollment token?"
        footer={<><Button variant="secondary" onClick={() => setRegen(false)}>Cancel</Button><Button variant="danger" loading={busy === 'regen'} onClick={regenerate}>Regenerate</Button></>}>
        <p className="text-sm text-slate-600">Install scripts you have already downloaded will stop working. Installed agents are not affected.</p>
      </Modal>
    </div>
  );
}
