import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Button, Callout, Field, Input } from '../components/ui';
import { AuthShell } from './Login';

export default function SetupPage() {
  const qc = useQueryClient();
  const [f, setF] = useState({ username: 'admin', displayName: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (f.password.length < 10) return setError('The password must be at least 10 characters');
    if (f.password !== f.confirm) return setError('Passwords do not match');
    setBusy(true);
    setError('');
    try {
      await api.post('/api/setup', { username: f.username, displayName: f.displayName, password: f.password });
      await qc.invalidateQueries();
      history.replaceState(null, '', '/');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Welcome — let's set up your portal" subtitle="Create the first global admin account. You can add more users afterwards.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Callout tone="red">{error}</Callout>}
        <Field label="Username"><Input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} /></Field>
        <Field label="Your name"><Input value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} placeholder="Jane Smith" /></Field>
        <Field label="Password" hint="At least 10 characters."><Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Confirm password"><Input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        <Button type="submit" className="w-full" loading={busy}>Create admin & continue</Button>
      </form>
    </AuthShell>
  );
}
