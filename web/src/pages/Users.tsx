import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, UserCog } from 'lucide-react';
import { api, timeAgo } from '../lib/api';
import type { Tenant } from '../lib/types';
import { Badge, Button, Callout, Checkbox, Field, Input, Modal, PageHeader, Select, Spinner, useToast, cx } from '../components/ui';

const roles = [
  ['global_admin', 'Global admin', 'Everything: all tenants, users, agent versions.'],
  ['global_tech', 'Global technician', 'Run migrations on every tenant. Cannot change settings or profiles.'],
  ['global_readonly', 'Global read-only', 'View every tenant.'],
  ['none', 'Specific tenants only', 'Choose tenants and a role for each below.'],
] as const;

const tenantRoles = [['admin', 'Admin — edit settings & profiles'], ['tech', 'Technician — run migrations'], ['readonly', 'Read-only']] as const;

interface Form { id?: string; username: string; displayName: string; password: string; globalRole: string; access: { tenantId: string; role: string }[]; disabled: boolean }

export default function UsersPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.get<any[]>('/api/users') });
  const tenants = useQuery({ queryKey: ['tenants'], queryFn: () => api.get<Tenant[]>('/api/tenants') });
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState<any>(null);

  const open = (u?: any) => setForm(u
    ? { id: u.id, username: u.username, displayName: u.displayName, password: '', globalRole: u.globalRole, access: u.access.map((a: any) => ({ tenantId: a.tenantId, role: a.role })), disabled: u.disabled }
    : { username: '', displayName: '', password: '', globalRole: 'none', access: [], disabled: false });

  async function save() {
    if (!form) return;
    setBusy(true);
    try {
      const access = form.globalRole === 'none' ? form.access : [];
      if (form.id) {
        await api.patch(`/api/users/${form.id}`, { displayName: form.displayName, globalRole: form.globalRole, access, disabled: form.disabled, ...(form.password ? { password: form.password } : {}) });
        toast('success', 'User updated');
      } else {
        await api.post('/api/users', { username: form.username, displayName: form.displayName, password: form.password, globalRole: form.globalRole, access });
        toast('success', `User ${form.username} created. They'll be asked to change their password at first sign-in.`);
      }
      setForm(null);
      qc.invalidateQueries({ queryKey: ['users'] });
    } catch (e: any) { toast('error', e.message); } finally { setBusy(false); }
  }

  async function remove() {
    try {
      await api.del(`/api/users/${del.id}`);
      toast('success', 'User deleted');
      setDel(null);
      qc.invalidateQueries({ queryKey: ['users'] });
    } catch (e: any) { toast('error', e.message); }
  }

  const setAccess = (tenantId: string, role: string | null) => form && setForm({
    ...form, access: role ? [...form.access.filter((a) => a.tenantId !== tenantId), { tenantId, role }] : form.access.filter((a) => a.tenantId !== tenantId),
  });

  return (
    <>
      <PageHeader title="Portal users" subtitle="People who can sign in to this portal, and what they can see." actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => open()}>Add user</Button>} />
      {users.isLoading ? <Spinner /> : (
        <>
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm md:hidden">
          {users.data!.map((u) => (
            <li key={u.id} className={cx('flex items-start justify-between gap-3 p-3', u.disabled && 'opacity-50')}>
              <div className="min-w-0">
                <div className="truncate font-medium text-slate-900">{u.displayName}</div>
                <div className="truncate text-xs text-slate-500">{u.username}{u.disabled && ' · disabled'} · {u.lastLoginAt ? `signed in ${timeAgo(u.lastLoginAt)}` : 'never signed in'}</div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {u.globalRole !== 'none' ? <Badge tone={u.globalRole === 'global_admin' ? 'violet' : 'blue'}>{roles.find((r) => r[0] === u.globalRole)?.[1]}</Badge>
                    : u.access.length ? u.access.map((a: any) => <Badge key={a.tenantId}>{a.tenantName}: {a.role}</Badge>) : <span className="text-xs text-amber-700">No tenants</span>}
                </div>
              </div>
              <div className="flex shrink-0">
                <Button size="sm" variant="ghost" aria-label={`Edit ${u.username}`} icon={<UserCog className="h-4 w-4" />} onClick={() => open(u)} />
                <Button size="sm" variant="ghost" aria-label={`Delete ${u.username}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => setDel(u)} />
              </div>
            </li>
          ))}
        </ul>
        <div className="table-card hidden md:block">
          <table className="data min-w-[560px]">
            <thead><tr><th>User</th><th>Access</th><th>Last sign-in</th><th /></tr></thead>
            <tbody>
              {users.data!.map((u) => (
                <tr key={u.id} className={u.disabled ? 'opacity-50' : ''}>
                  <td><div className="font-medium text-slate-900">{u.displayName}</div><div className="text-xs text-slate-500">{u.username}{u.disabled && ' · disabled'}</div></td>
                  <td>
                    {u.globalRole !== 'none' ? <Badge tone={u.globalRole === 'global_admin' ? 'violet' : 'blue'}>{roles.find((r) => r[0] === u.globalRole)?.[1]}</Badge> : (
                      <div className="flex flex-wrap gap-1">{u.access.length ? u.access.map((a: any) => <Badge key={a.tenantId}>{a.tenantName}: {a.role}</Badge>) : <span className="text-xs text-amber-700">No tenants</span>}</div>
                    )}
                  </td>
                  <td className="text-xs text-slate-500">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'}</td>
                  <td className="whitespace-nowrap text-right">
                    <Button size="sm" variant="ghost" icon={<UserCog className="h-3.5 w-3.5" />} onClick={() => open(u)}>Edit</Button>
                    <Button size="sm" variant="ghost" aria-label={`Delete ${u.username}`} title="Delete user" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setDel(u)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      <Modal wide open={!!form} onClose={() => setForm(null)} title={form?.id ? `Edit ${form.username}` : 'Add portal user'}
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>Cancel</Button><Button loading={busy} onClick={save}>{form?.id ? 'Save' : 'Create user'}</Button></>}>
        {form && (
          <div className="space-y-5">
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Username"><Input disabled={!!form.id} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></Field>
              <Field label="Display name"><Input value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></Field>
              <Field label={form.id ? 'Reset password' : 'Temporary password'} hint={form.id ? 'Leave blank to keep the current password' : 'At least 10 characters. They must change it at first sign-in.'}>
                <Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              </Field>
            </div>
            <div>
              <div className="mb-2 text-sm font-medium text-slate-700">Access level</div>
              <div className="grid gap-2 md:grid-cols-2">
                {roles.map(([k, l, d]) => (
                  <label key={k} className={`cursor-pointer rounded-lg border p-3 ${form.globalRole === k ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200'}`}>
                    <div className="flex items-center gap-2"><input type="radio" className="accent-blue-600" checked={form.globalRole === k} onChange={() => setForm({ ...form, globalRole: k })} /><span className="text-sm font-medium">{l}</span></div>
                    <div className="ml-5 text-xs text-slate-500">{d}</div>
                  </label>
                ))}
              </div>
            </div>
            {form.globalRole === 'none' && (
              <div>
                <div className="mb-2 text-sm font-medium text-slate-700">Tenant access</div>
                {!tenants.data?.length ? <Callout tone="amber">Create a tenant first.</Callout> : (
                  <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {tenants.data.map((t) => {
                      const a = form.access.find((x) => x.tenantId === t.id);
                      return (
                        <div key={t.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:py-2">
                          <Checkbox checked={!!a} onChange={(v) => setAccess(t.id, v ? 'tech' : null)} label={t.name} />
                          <Select className="w-full sm:w-64" disabled={!a} value={a?.role ?? 'tech'} onChange={(e) => setAccess(t.id, e.target.value)}>
                            {tenantRoles.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                          </Select>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {form.id && <Checkbox checked={form.disabled} onChange={(v) => setForm({ ...form, disabled: v })} label="Disable this account" description="Signs them out immediately and blocks sign-in." />}
          </div>
        )}
      </Modal>

      <Modal open={!!del} onClose={() => setDel(null)} title="Delete user?" footer={<><Button variant="secondary" onClick={() => setDel(null)}>Cancel</Button><Button variant="danger" onClick={remove}>Delete</Button></>}>
        <p className="text-sm text-slate-600">Delete <b>{del?.username}</b>? Their past actions stay in the audit log. Consider disabling the account instead.</p>
      </Modal>
    </>
  );
}
