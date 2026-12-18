import { useInfiniteQuery } from '@tanstack/react-query';
import { api, fmtDate } from '../lib/api';
import { Badge, Button, PageHeader, Spinner } from '../components/ui';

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
      {q.isLoading ? <Spinner /> : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="data">
            <thead><tr><th>When</th><th>User</th><th>Tenant</th><th>Action</th><th>Target</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap text-xs text-slate-500">{fmtDate(r.ts)}</td>
                  <td className="text-sm font-medium">{r.username}</td>
                  <td className="text-xs">{r.tenant_name ?? '—'}</td>
                  <td><Badge tone={r.action.includes('migration') ? 'green' : r.action.includes('uninstall') || r.action.includes('deleted') ? 'red' : r.action.includes('recovery') ? 'amber' : 'slate'}>{r.action}</Badge></td>
                  <td className="max-w-md truncate text-xs text-slate-600" title={r.target}>{r.target}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {q.hasNextPage && <div className="mt-4 text-center"><Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Load more</Button></div>}
    </>
  );
}
