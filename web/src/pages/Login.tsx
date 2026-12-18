import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { Button, Callout, Field, Input } from '../components/ui';

export function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-full">
      <div className="hidden w-[44%] flex-col justify-between bg-slate-900 p-12 lg:flex">
        <div className="flex items-center gap-2.5">
          <div className="rounded-lg bg-blue-600 p-2"><ArrowRightLeft className="h-5 w-5 text-white" /></div>
          <span className="text-lg font-semibold text-white">Intune Migration</span>
        </div>
        <div>
          <h2 className="text-3xl font-semibold leading-tight text-white">Move every user to Entra ID and Intune — in bulk, with zero data loss.</h2>
          <ul className="mt-8 space-y-3 text-sm text-slate-300">
            {['Multi-tenant MSP dashboard', 'Versioned migration profiles', 'Profiles reassigned in place: no files are moved or deleted',
              'Bookmarks for every browser carried across automatically', 'Live progress and a full history for every device'].map((t) => (
              <li key={t} className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-blue-400" /> {t}</li>
            ))}
          </ul>
        </div>
        <div className="text-xs text-slate-500">Local and domain accounts → Microsoft Entra ID</div>
      </div>
      <div className="flex flex-1 items-center justify-center px-5 py-10 pt-[max(2.5rem,env(safe-area-inset-top))] sm:p-8">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <div className="rounded-lg bg-blue-600 p-2"><ArrowRightLeft className="h-5 w-5 text-white" /></div>
            <span className="text-lg font-semibold text-slate-900">Intune Migration</span>
          </div>
          <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
          <p className="mt-1 text-sm text-slate-500">{subtitle}</p>
          <div className="mt-8">{children}</div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/api/auth/login', { username, password });
      // Go back to the page that asked for sign-in (only same-site paths).
      const next = new URLSearchParams(location.search).get('next');
      if (next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/login')) { location.replace(next); return; }
      await qc.invalidateQueries();
      history.replaceState(null, '', '/');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Sign in" subtitle="Use your portal username and password.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Callout tone="red">{error}</Callout>}
        <Field label="Username"><Input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} /></Field>
        <Field label="Password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
        <Button type="submit" className="w-full" loading={busy}>Sign in</Button>
      </form>
    </AuthShell>
  );
}
