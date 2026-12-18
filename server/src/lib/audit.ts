import type { FastifyRequest } from 'fastify';
import { q } from './db.js';

export async function audit(req: FastifyRequest | null, action: string, opts: { tenantId?: string | null; target?: string; details?: unknown } = {}) {
  const u = req?.user;
  await q(
    'INSERT INTO audit_log(user_id, username, tenant_id, action, target, details) VALUES ($1,$2,$3,$4,$5,$6)',
    [u?.id ?? null, u?.username ?? 'system', opts.tenantId ?? null, action, opts.target ?? '', opts.details === undefined ? null : JSON.stringify(opts.details)],
  );
}
