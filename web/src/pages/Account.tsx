import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Button, Callout, Card, Field, Input, PageHeader, useToast } from '../components/ui';

export default function AccountPage({ forced }: { forced?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (f.newPassword !== f.confirm) return setError('New passwords do not match');
    setBusy(true);
    setError('');
    try {
      await api.post('/api/auth/change-password', { currentPassword: f.currentPassword, newPassword: f.newPassword });
      toast('success', 'Password changed');
      setF({ currentPassword: '', newPassword: '', confirm: '' });
      qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err: any) { setError(err.message); } finally { setBusy(false); }
  }

  const body = (
    <Card title="Change password" className="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        {forced && <Callout tone="amber">Your administrator set a temporary password. Choose your own to continue.</Callout>}
        {error && <Callout tone="red">{error}</Callout>}
        <Field label="Current password"><Input type="password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} /></Field>
        <Field label="New password" hint="At least 10 characters."><Input type="password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} /></Field>
        <Field label="Confirm new password"><Input type="password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        <Button type="submit" loading={busy}>Change password</Button>
      </form>
    </Card>
  );
  if (forced) return <div className="flex min-h-full items-center justify-center bg-slate-50 p-8">{body}</div>;
  return <><PageHeader title="My account" />{body}</>;
}
