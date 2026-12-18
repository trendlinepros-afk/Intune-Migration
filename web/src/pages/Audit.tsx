import { useInfiniteQuery } from '@tanstack/react-query';
import { api, fmtDate } from '../lib/api';
import { Badge, Button, PageHeader, Spinner } from '../components/ui';

const tone = (a: string) => a.includes('migration') ? 'green' : a.includes('uninstall') || a.includes('deleted') ? 'red' : a.includes('recovery') ? 'amber' : 'slate';

export default function AuditPage() {
  const q = useInfiniteQuery({
    queryKey: ['audit'],
    queryFn: ({ pageParam }) => api.get<any[]>(`/api/audit?limit=100${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.length === 100 ? last[last.length - 1].id : undefined),
  });
  const rows = q.data?.pages.flat() ?? [];
  return (
    <>
      <PageHeader title="Audit log" subtitle="Every action taken in the portal: who did it, and when." />
      {q.isLoading ? <Spinner /> : !rows.length ? <div className="rounded-xl border border-dashed border-slate-300 bg-white py-10 text-center text-sm text-slate-500">Nothing has been recorded yet.</div> : (
        <>
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm md:hidden">
          {rows.map((r) => (
            <li key={r.id} className="p-3">
              <div className="flex items-center justify-between gap-2">
                <Badge tone={tone(r.action)}>{r.action}</Badge>
                <span className="shrink-0 text-xs text-slate-400">{fmtDate(r.ts)}</span>
              </div>
              <div className="mt-1 text-sm"><span className="font-medium">{r.username}</span>{r.tenant_name && <span className="text-slate-500"> · {r.tenant_name}</span>}</div>
              {r.target && <div className="break-words text-xs text-slate-600">{r.target}</div>}
            </li>
          ))}
        </ul>
        <div className="table-card hidden md:block">
          <table className="data min-w-[720px]">
            <thead><tr><th>When</th><th>User</th><th>Tenant</th><th>Action</th><th>Target</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap text-xs text-slate-500">{fmtDate(r.ts)}</td>
                  <td className="whitespace-nowrap text-sm font-medium">{r.username}</td>
                  <td className="text-xs">{r.tenant_name ?? '—'}</td>
                  <td><Badge tone={tone(r.action)}>{r.action}</Badge></td>
                  <td className="max-w-md truncate text-xs text-slate-600" title={r.target}>{r.target}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
      {q.hasNextPage && <div className="mt-4 text-center"><Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Load more</Button></div>}
    </>
  );
}
