import type { FastifyReply, FastifyRequest } from 'fastify';
import { one, q } from './db.js';
import { randomToken, sha256 } from './crypto.js';

export type GlobalRole = 'none' | 'global_admin' | 'global_tech' | 'global_readonly';
export type TenantRole = 'admin' | 'tech' | 'readonly';

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  global_role: GlobalRole;
  must_change_password: boolean;
  access: Map<string, TenantRole>;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export const SESSION_COOKIE = 'imp_session';
const SESSION_DAYS = 7;

export async function createSession(userId: string, ip: string): Promise<string> {
  const token = randomToken(32);
  await q(`INSERT INTO sessions(token_hash, user_id, expires_at, ip) VALUES ($1,$2, now() + interval '${SESSION_DAYS} days', $3)`, [sha256(token), userId, ip]);
  await q('DELETE FROM sessions WHERE expires_at < now()');
  return token;
}

export async function destroySession(token: string) {
  await q('DELETE FROM sessions WHERE token_hash=$1', [sha256(token)]);
}

export async function loadUser(req: FastifyRequest): Promise<AuthUser | undefined> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return undefined;
  const u = await one<any>(
    `SELECT u.id, u.username, u.display_name, u.global_role, u.must_change_password
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash=$1 AND s.expires_at > now() AND u.disabled = false`,
    [sha256(token)],
  );
  if (!u) return undefined;
  const rows = await q<{ tenant_id: string; role: TenantRole }>('SELECT tenant_id, role FROM tenant_access WHERE user_id=$1', [u.id]);
  return { ...u, access: new Map(rows.map((r) => [r.tenant_id, r.role])) };
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, 'Not signed in');
  return req.user;
}

export const isGlobal = (u: AuthUser) => u.global_role !== 'none';
export const isGlobalAdmin = (u: AuthUser) => u.global_role === 'global_admin';

export function requireGlobalAdmin(req: FastifyRequest): AuthUser {
  const u = requireUser(req);
  if (!isGlobalAdmin(u)) throw new HttpError(403, 'Global admin access required');
  return u;
}

/** Effective role for a tenant, or null if the user cannot see it. */
export function tenantRole(u: AuthUser, tenantId: string): TenantRole | null {
  switch (u.global_role) {
    case 'global_admin': return 'admin';
    case 'global_tech': return 'tech';
    case 'global_readonly': return 'readonly';
  }
  return u.access.get(tenantId) ?? null;
}

const rank: Record<TenantRole, number> = { readonly: 1, tech: 2, admin: 3 };

/** level: readonly (view), tech (run migrations), admin (configure tenant/profiles). */
export function requireTenant(req: FastifyRequest, tenantId: string, level: TenantRole = 'readonly'): AuthUser {
  const u = requireUser(req);
  const r = tenantRole(u, tenantId);
  if (!r) throw new HttpError(404, 'Tenant not found');
  if (rank[r] < rank[level]) throw new HttpError(403, `This action needs ${level} access on this tenant`);
  return u;
}

export function visibleTenantFilter(u: AuthUser): { sql: string; params: unknown[] } {
  if (isGlobal(u)) return { sql: 'TRUE', params: [] };
  return { sql: 't.id = ANY($1::uuid[])', params: [[...u.access.keys()]] };
}

export function sendError(reply: FastifyReply, e: unknown) {
  if (e instanceof HttpError) return reply.status(e.status).send({ error: e.message });
  throw e;
}
