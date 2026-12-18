import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Info, Package, Save, ShieldCheck, Upload, XCircle } from 'lucide-react';
import { api, fileToBase64, fmtBytes } from '../lib/api';
import type { Profile } from '../lib/types';
import { Badge, Button, Callout, Card, Checkbox, Field, Input, Select, Spinner, Textarea, Toggle, useToast, cx } from '../components/ui';

const set = (obj: any, path: string, value: any) => {
  const next = structuredClone(obj);
  const keys = path.split('.');
  let o = next;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = value;
  return next;
};

function RadioCard({ checked, onClick, title, children, badge }: { checked: boolean; onClick: () => void; title: string; children: ReactNode; badge?: string }) {
  return (
    <button type="button" onClick={onClick}
      className={cx('rounded-xl border p-4 text-left transition', checked ? 'border-blue-500 bg-blue-50/60 ring-2 ring-blue-500/20' : 'border-slate-200 bg-white hover:border-slate-300')}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-slate-900">{title}</span>
        {badge && <Badge tone="green">{badge}</Badge>}
        {checked && !badge && <Check className="h-4 w-4 text-blue-600" />}
      </div>
      <div className="mt-1 text-xs leading-relaxed text-slate-500">{children}</div>
    </button>
  );
}

function Row({ label, description, children, wide }: { label: string; description?: ReactNode; children: ReactNode; wide?: boolean }) {
  // wide: the control is too big to sit beside the text on a phone, so it goes underneath
  return (
    <div className={cx('flex py-3', wide ? 'flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6' : 'items-start justify-between gap-4 sm:gap-6')}>
      <div className="min-w-0"><div className="text-sm font-medium text-slate-800">{label}</div>{description && <div className="mt-0.5 text-xs text-slate-500">{description}</div>}</div>
      <div className={cx('shrink-0', wide && 'w-full sm:w-auto')}>{children}</div>
    </div>
  );
}

const sections = [
  ['basics', 'Basics'], ['type', 'Migration type'], ['join', 'Join & enrollment'], ['data', 'Files & folders'], ['browsers', 'Web browsers'],
  ['settings', 'Settings'], ['safety', 'Safety'], ['ux', 'User experience'], ['post', 'After migration'], ['limits', 'What can\'t move'],
];

export default function ProfileEditorPage() {
  const { tenantId = '', profileId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const meta = useQuery({ queryKey: ['catalog'], queryFn: () => api.get('/api/meta/catalog') });
  const profiles = useQuery({ queryKey: ['profiles', tenantId], queryFn: () => api.get<Profile[]>(`/api/tenants/${tenantId}/profiles`) });
  const profile = profiles.data?.find((p) => p.id === profileId);
  const latest = profile?.versions[0];

  const [cfg, setCfg] = useState<any>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [ppkg, setPpkg] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [active, setActive] = useState('basics');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (cfg || !meta.data) return;
    if (profileId) {
      if (!latest) return;
      // merge with defaults so options added after this version was saved show up with their default value
      setCfg(deepMerge(meta.data.defaults, latest.config));
      setName(profile!.name);
      setDescription(profile!.description);
    } else {
      setCfg(structuredClone(meta.data.defaults));
      setName('Standard migration');
    }
  }, [meta.data, latest, profileId, cfg, profile]);

  if (!cfg || !meta.data) return <Spinner />;
  const catalog = meta.data.catalog;
  const sec = (k: string) => catalog.sections.find((s: any) => s.key === k);
  const upd = (path: string) => (v: any) => setCfg((c: any) => set(c, path, v));
  const inPlace = cfg.mode === 'in_place';

  async function save() {
    setSaving(true);
    try {
      const ppkgBody = ppkg ? { name: ppkg.name, data: await fileToBase64(ppkg) } : undefined;
      if (profileId) {
        if (name !== profile!.name || description !== profile!.description) await api.patch(`/api/profiles/${profileId}`, { name, description });
        const r = await api.post(`/api/profiles/${profileId}/versions`, { config: cfg, notes, ppkg: ppkgBody });
        toast('success', `Saved as version ${r.version}`);
      } else {
        await api.post(`/api/tenants/${tenantId}/profiles`, { name, description, config: cfg, notes: notes || 'Initial version', ppkg: ppkgBody });
        toast('success', 'Profile created');
      }
      await qc.invalidateQueries({ queryKey: ['profiles', tenantId] });
      nav(`/tenants/${tenantId}/profiles`);
    } catch (e: any) {
      toast('error', e.message);
    } finally {
      setSaving(false);
    }
  }

  const go = (k: string) => { setActive(k); document.getElementById(`sec-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 sm:mb-6">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Link to={`/tenants/${tenantId}/profiles`} aria-label="Back to profiles" className="-ml-2 shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-100 sm:ml-0"><ArrowLeft className="h-5 w-5 sm:h-4 sm:w-4" /></Link>
          <div className="min-w-0">
            <h1 className="break-words text-lg font-semibold text-slate-900 sm:text-xl">{profileId ? `Edit ${profile?.name}` : 'New migration profile'}</h1>
            <p className="text-sm text-slate-500">{profileId ? `Saving creates version ${(latest?.version ?? 0) + 1}. Version ${latest?.version} stays unchanged for the devices that use it.` : 'Choose exactly how migrations for this client should run.'}</p>
          </div>
        </div>
        <div className="hidden sm:block"><Button icon={<Save className="h-4 w-4" />} loading={saving} onClick={save} disabled={!name.trim()}>{profileId ? 'Save new version' : 'Create profile'}</Button></div>
      </div>

      {/* Phones and tablets: jump-to-section chips */}
      <div className="no-scrollbar sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-20 -mx-4 mb-4 flex gap-2 overflow-x-auto border-b border-slate-200 bg-slate-50/95 px-4 py-2 backdrop-blur lg:hidden">
        {sections.map(([k, l]) => (
          <button key={k} onClick={() => go(k)} className={cx('shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium', active === k ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200')}>{l}</button>
        ))}
      </div>

      <div className="flex gap-8">
        <nav className="sticky top-0 hidden h-fit w-44 shrink-0 space-y-0.5 lg:block">
          {sections.map(([k, l]) => (
            <button key={k} onClick={() => go(k)} className={cx('block w-full rounded-md px-3 py-1.5 text-left text-sm', active === k ? 'bg-blue-50 font-medium text-blue-700' : 'text-slate-600 hover:bg-slate-100')}>{l}</button>
          ))}
        </nav>

        <div className="min-w-0 flex-1 space-y-5 sm:space-y-6 [&>section]:scroll-mt-32 lg:[&>section]:scroll-mt-4">
          <section id="sec-basics"><Card title="Basics">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Profile name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="What changed in this version?" hint="Shown in the version history."><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Added Firefox, turned off full backup" /></Field>
              <div className="md:col-span-2"><Field label="Description"><Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Who or what this profile is for" /></Field></div>
            </div>
          </Card></section>

          <section id="sec-type"><Card title="Migration type" subtitle={sec('scenario')?.description}>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <RadioCard checked={cfg.scenario === 'auto'} onClick={() => upd('scenario')('auto')} title="Auto-detect">The agent checks whether the PC is in a workgroup, on a domain or in another tenant.</RadioCard>
              <RadioCard checked={cfg.scenario === 'local_to_entra'} onClick={() => upd('scenario')('local_to_entra')} title="Local → Entra">Home or workgroup PCs with local accounts.</RadioCard>
              <RadioCard checked={cfg.scenario === 'domain_to_entra'} onClick={() => upd('scenario')('domain_to_entra')} title="Domain → Entra">PCs joined to on-premises Active Directory.</RadioCard>
              <RadioCard checked={cfg.scenario === 'entra_to_entra'} onClick={() => upd('scenario')('entra_to_entra')} title="Tenant → tenant">PCs joined to a different Microsoft 365 tenant.</RadioCard>
            </div>
            <div className="mt-5 text-sm font-medium text-slate-800">How should the user's profile be moved?</div>
            <div className="mt-2 grid gap-3 md:grid-cols-2">
              <RadioCard checked={inPlace} onClick={() => upd('mode')('in_place')} title="In place" badge="Recommended">
                The existing profile folder is handed over to the new work account. No files are copied, moved or deleted, so it is fast and
                everything stays exactly where it was: files, app settings, browser data, wallpaper and more.
              </RadioCard>
              <RadioCard checked={!inPlace} onClick={() => upd('mode')('copy')} title="Copy into a fresh profile">
                Windows creates a brand-new, clean profile when the user first signs in. The items you tick below are then copied into it.
                The old profile is left untouched as a backup. Slower, but leaves behind any clutter.
              </RadioCard>
            </div>
          </Card></section>

          <section id="sec-join"><Card title="Join Entra ID & enroll in Intune">
            <Field plain label="Provisioning package (.ppkg)" hint={<>Create it in <b>Windows Configuration Designer</b> → "Provision desktop devices" → Account Management → "Enroll in Azure AD" (bulk token). Intune automatic enrollment must be enabled for the users.</>}>
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3">
                <Package className="h-5 w-5 shrink-0 text-slate-400" />
                <div className="min-w-0 flex-1 break-words text-sm">
                  {ppkg ? <span className="font-medium text-slate-800">{ppkg.name} <span className="text-slate-500">({fmtBytes(ppkg.size)}) — will be uploaded on save</span></span>
                    : latest?.ppkg ? <span className="text-slate-700">Current: <b>{latest.ppkg.name}</b> ({fmtBytes(latest.ppkg.size)}) · SHA-256 {latest.ppkg.sha256.slice(0, 12)}…</span>
                    : <span className="text-amber-700">No package uploaded yet. Migrations can't start without one.</span>}
                </div>
                <input ref={fileRef} type="file" accept=".ppkg" className="hidden" onChange={(e) => setPpkg(e.target.files?.[0] ?? null)} />
                <Button size="sm" variant="secondary" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => fileRef.current?.click()}>{latest?.ppkg || ppkg ? 'Replace' : 'Upload'}</Button>
              </div>
            </Field>
            <Callout tone="amber">The bulk enrollment token inside a .ppkg expires after 180 days at most. If enrollment starts failing, make a new package and save a new profile version.</Callout>
            <div className="mt-2 divide-y divide-slate-100">
              <Row label="Leave the old Active Directory domain" description="Required for domain → Entra. The computer object in AD is left in place (disable it yourself later)."><Toggle checked={cfg.join.leaveDomain} onChange={upd('join.leaveDomain')} /></Row>
              <Row label="Leave the old Entra ID tenant" description="Required for tenant → tenant. Removes the old work account join and MDM enrollment."><Toggle checked={cfg.join.leaveSourceEntra} onChange={upd('join.leaveSourceEntra')} /></Row>
              <Row label="Require a confirmed Intune enrollment" description="The migration counts as failed if the device does not show as MDM-enrolled by the end."><Toggle checked={cfg.join.requireMdmEnrollment} onChange={upd('join.requireMdmEnrollment')} /></Row>
              <Row label="Wait for the join to finish (minutes)"><Input type="number" className="w-24" value={cfg.join.waitForJoinMinutes} inputMode="numeric" min={1} onChange={(e) => upd('join.waitForJoinMinutes')(num(e.target.value))} /></Row>
            </div>
          </Card></section>

          <section id="sec-data"><Card title="Files & folders" subtitle={sec('data')?.description}>
            {inPlace && <div className="mb-4"><Callout tone="green" title="In-place mode keeps every file automatically">All of the user's folders stay exactly where they are. The ticked folders are counted before and after so the migration can prove nothing went missing.</Callout></div>}
            <div className="grid gap-3 md:grid-cols-3">
              {sec('data').items.map(([k, l]: string[]) => <Checkbox key={k} checked={cfg.data[k]} onChange={upd(`data.${k}`)} label={l} />)}
            </div>
            <div className="mt-5 grid gap-4 md:grid-cols-2">
              <Field label="Extra folders to include" hint="One per line. Use %USERPROFILE% for the user folder, e.g. %USERPROFILE%\Projects or C:\Data\Shared">
                <Textarea rows={3} value={cfg.data.customPaths.join('\n')} onChange={(e) => upd('data.customPaths')(e.target.value.split('\n').filter((s) => s.trim()))} />
              </Field>
              <Field label="Skip files matching" hint="One pattern per line. Only used in Copy mode.">
                <Textarea rows={3} value={cfg.data.excludePatterns.join('\n')} onChange={(e) => upd('data.excludePatterns')(e.target.value.split('\n').filter((s) => s.trim()))} />
              </Field>
            </div>
          </Card></section>

          <section id="sec-browsers"><Card title="Web browsers" subtitle={sec('browsers')?.description}>
            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0"><table className="data min-w-[520px]">
              <thead><tr><th>Browser</th>{sec('browsers').browserItems.map(([k, l]: string[]) => <th key={k} className="text-center">{l}</th>)}</tr></thead>
              <tbody>
                {sec('browsers').browsers.map(([b, label]: string[]) => (
                  <tr key={b}>
                    <td><Checkbox checked={cfg.browsers[b].enabled} onChange={upd(`browsers.${b}.enabled`)} label={label} /></td>
                    {sec('browsers').browserItems.map(([k]: string[]) => (
                      <td key={k} className="text-center">
                        <input type="checkbox" className="h-4 w-4 accent-blue-600" disabled={!cfg.browsers[b].enabled} checked={cfg.browsers[b][k]} onChange={(e) => upd(`browsers.${b}.${k}`)(e.target.checked)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table></div>
            <div className="mt-4 divide-y divide-slate-100">
              <Row label="Save a bookmarks backup file for each browser" description="A standard bookmarks .html file per browser profile is kept in the safety backup. It can be imported into any browser."><Toggle checked={cfg.browsers.exportBookmarksHtml} onChange={upd('browsers.exportBookmarksHtml')} /></Row>
              <Row label="Import bookmarks into the new profile automatically" description="If the browser starts a fresh profile after sign-in (common with Edge work accounts), the old bookmarks are added in a folder called 'Imported from previous account'."><Toggle checked={cfg.browsers.importIntoNewProfile} onChange={upd('browsers.importIntoNewProfile')} /></Row>
            </div>
            <div className="mt-3"><Callout tone="amber" title="Saved passwords">Windows locks saved Edge, Chrome and Brave passwords to the old account. Before you migrate, ask users to turn on browser sync. The progress window reminds them too. In in-place mode Firefox keeps its saved passwords.</Callout></div>
          </Card></section>

          <section id="sec-settings"><Card title="Settings & personalization" subtitle={inPlace ? 'In-place mode keeps these automatically. The ticked items are also exported to the safety backup and checked after sign-in.' : 'Ticked items are copied into the new profile.'}>
            <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
              {sec('settings').items.map(([k, l, d]: string[]) => <Checkbox key={k} checked={cfg.settings[k]} onChange={upd(`settings.${k}`)} label={l} description={d} />)}
            </div>
          </Card></section>

          <section id="sec-safety"><Card title={<span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-emerald-600" />Safety</span>} subtitle="These protect against data loss. The profile registry backup, the 'never delete' rule and automatic rollback on failure are always on.">
            <div className="divide-y divide-slate-100">
              <Row wide label="Full copy of the profile before migrating" description="'If space' makes the copy only when the disk has room for it plus the free-space buffer, and otherwise relies on the in-place method, which never moves files.">
                <Select className="w-full sm:w-44" value={cfg.safety.fullBackup} onChange={(e) => upd('safety.fullBackup')(e.target.value)}>
                  <option value="auto">If space</option><option value="always">Always (block if no space)</option><option value="never">Never</option>
                </Select>
              </Row>
              <Row wide label="Backup location" description="Leave blank for C:\MigrationBackup. A UNC path (\\server\share) also works if the computer's account can write to it.">
                <Input className="w-full sm:w-72" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={cfg.safety.backupPath} onChange={(e) => upd('safety.backupPath')(e.target.value)} placeholder="C:\MigrationBackup" />
              </Row>
              <Row label="Keep backups for (days)" description="Backups are only cleared after a successful, verified migration. 0 = keep forever."><Input type="number" className="w-24" value={cfg.safety.keepBackupDays} inputMode="numeric" min={0} onChange={(e) => upd('safety.keepBackupDays')(num(e.target.value))} /></Row>
              <Row label="Create a temporary recovery admin account" description="A local admin with a random password, viewable in the portal, so you can always get into the PC. It is removed after a successful migration."><Toggle checked={cfg.safety.createRecoveryAdmin} onChange={upd('safety.createRecoveryAdmin')} /></Row>
              <Row label="Block if EFS-encrypted files are found" description="Files encrypted with Windows EFS would become unreadable under the new account."><Toggle checked={cfg.safety.blockOnEfs} onChange={upd('safety.blockOnEfs')} /></Row>
              <Row label="Verify file counts before and after"><Toggle checked={cfg.safety.verifyFileCounts} onChange={upd('safety.verifyFileCounts')} /></Row>
              <Row label="Require mains power (laptops)"><Toggle checked={cfg.safety.requireAcPower} onChange={upd('safety.requireAcPower')} /></Row>
              <Row label="Minimum battery %"><Input type="number" className="w-24" value={cfg.safety.minBatteryPercent} inputMode="numeric" min={0} onChange={(e) => upd('safety.minBatteryPercent')(num(e.target.value))} /></Row>
              <Row label="Minimum free disk space (GB)"><Input type="number" className="w-24" value={cfg.safety.minFreeSpaceGb} inputMode="numeric" min={0} onChange={(e) => upd('safety.minFreeSpaceGb')(num(e.target.value))} /></Row>
            </div>
          </Card></section>

          <section id="sec-ux"><Card title="User experience">
            <div className="divide-y divide-slate-100">
              <Row label="Show the progress window on the computer" description="Branded window listing each step, with a tick or a cross and a 'please don't turn off' message."><Toggle checked={cfg.userExperience.showProgressWindow} onChange={upd('userExperience.showProgressWindow')} /></Row>
              <Row label="Warn the user before starting" description="Shows a countdown so the user can save their work. The migration starts automatically when it reaches zero."><Toggle checked={cfg.userExperience.notifyBeforeStart} onChange={upd('userExperience.notifyBeforeStart')} /></Row>
              <Row label="Countdown (minutes)"><Input type="number" className="w-24" value={cfg.userExperience.notifyCountdownMinutes} inputMode="numeric" min={0} onChange={(e) => upd('userExperience.notifyCountdownMinutes')(num(e.target.value))} /></Row>
              <Row label="Block sign-in while the profile is being moved" description="Shows 'Migration in progress' on the sign-in screen."><Toggle checked={cfg.userExperience.blockSignInDuringMigration} onChange={upd('userExperience.blockSignInDuringMigration')} /></Row>
              <Row label="Pre-fill the new work account on the sign-in screen"><Toggle checked={cfg.userExperience.setLastLoggedOnUser} onChange={upd('userExperience.setLastLoggedOnUser')} /></Row>
              <Row label="Show a summary after first sign-in"><Toggle checked={cfg.userExperience.showCompletionSummary} onChange={upd('userExperience.showCompletionSummary')} /></Row>
            </div>
            <Field label="Message shown when finished"><Textarea rows={2} value={cfg.userExperience.completionMessage} onChange={(e) => upd('userExperience.completionMessage')(e.target.value)} /></Field>
          </Card></section>

          <section id="sec-post"><Card title="After migration">
            <div className="divide-y divide-slate-100">
              <Row label="Set up OneDrive for the new account" description="Opens OneDrive sign-in for the new account. Known Folder Move should be set in Intune."><Toggle checked={cfg.postMigration.setupOneDrive} onChange={upd('postMigration.setupOneDrive')} /></Row>
              <Row label="Back up the BitLocker recovery key to Entra ID"><Toggle checked={cfg.postMigration.escrowBitLocker} onChange={upd('postMigration.escrowBitLocker')} /></Row>
              <Row label="Remove the recovery admin account" description="Only after the migration is verified."><Toggle checked={cfg.postMigration.cleanupRecoveryAdmin} onChange={upd('postMigration.cleanupRecoveryAdmin')} /></Row>
              <Row label="Remove old cached sign-in entries" description="Deletes the old account's sign-in entry only. The profile folder is never deleted."><Toggle checked={cfg.postMigration.removeOldCachedAccounts} onChange={upd('postMigration.removeOldCachedAccounts')} /></Row>
              <Row label="Remove the agent automatically when finished" description="Otherwise remove it from the portal when you are happy."><Toggle checked={cfg.postMigration.autoUninstallAgent} onChange={upd('postMigration.autoUninstallAgent')} /></Row>
            </div>
          </Card></section>

          <section id="sec-limits"><Card title="What Windows won't let any tool move" subtitle="Users are warned about these in the progress window.">
            <ul className="space-y-3">
              {catalog.notMigratable.map(([t, d]: string[]) => (
                <li key={t} className="flex gap-3 text-sm"><XCircle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" /><div><div className="font-medium text-slate-800">{t}</div><div className="text-slate-500">{d}</div></div></li>
              ))}
            </ul>
            <div className="mt-4 flex items-center gap-2 text-xs text-slate-500"><Info className="h-3.5 w-3.5" /> Outlook mail, calendars and Teams chats live in Microsoft 365 and come back when the user signs in. Local PST archive files are kept.</div>
          </Card></section>

          <div className="sticky bottom-0 z-10 -mx-4 flex items-center justify-between gap-3 border-t border-slate-200 bg-white/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:mx-0 sm:mb-6 sm:rounded-xl sm:border sm:pb-3 sm:shadow-lg">
            <span className="hidden text-xs text-slate-500 sm:block">{profileId ? `Saves as version ${(latest?.version ?? 0) + 1}. Devices on older versions are not changed.` : 'You can change everything later.'}</span>
            <Button className="w-full sm:w-auto" icon={<Save className="h-4 w-4" />} loading={saving} onClick={save} disabled={!name.trim()}>{profileId ? 'Save new version' : 'Create profile'}</Button>
          </div>
        </div>
      </div>
    </>
  );
}

function num(v: string): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function deepMerge(base: any, over: any): any {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out: any = { ...base };
  for (const k of Object.keys(over ?? {})) out[k] = k in base ? deepMerge(base[k], over[k]) : over[k];
  return out;
}
