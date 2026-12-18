import type { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { one, q, tx } from '../lib/db.js';
import { SESSION_COOKIE, createSession, destroySession, requireUser, requireGlobalAdmin, HttpError, isGlobal } from '../lib/auth.js';
import { audit } from '../lib/audit.js';

const secureCookie = () => process.env.NODE_ENV === 'production';
const passwordRule = z.string().min(10, 'Password must be at least 10 characters');

// Simple in-memory login throttling (per IP + username)
const attempts = new Map<string, { n: number; until: number }>();
function throttle(key: string) {
  const a = attempts.get(key);
  if (a && a.until > Date.now()) throw new HttpError(429, 'Too many failed sign-in attempts. Try again in a few minutes.');
}
function fail(key: string) {
  const a = attempts.get(key) ?? { n: 0, until: 0 };
  a.n++;
  if (a.n >= 5) { a.until = Date.now() + 5 * 60_000; a.n = 0; }
  attempts.set(key, a);
}

function publicUser(u: any, access: { tenant_id: string; role: string; tenant_name?: string }[]) {
  return {
    id: u.id, username: u.username, displayName: u.display_name, globalRole: u.global_role,
    mustChangePassword: u.must_change_password, disabled: u.disabled, createdAt: u.created_at, lastLoginAt: u.last_login_at,
    access: access.map((a) => ({ tenantId: a.tenant_id, role: a.role, tenantName: a.tenant_name })),
  };
}

export default async function authRoutes(app: FastifyInstance) {
  app.get('/api/setup/status', async () => {
    const c = await one<{ n: number }>('SELECT count(*)::int AS n FROM users');
    return { needsSetup: (c?.n ?? 0) === 0 };
  });

  app.post('/api/setup', async (req, reply) => {
    const body = z.object({ username: z.string().min(3), displayName: z.string().default(''), password: passwordRule }).parse(req.body);
    const user = await tx(async (c) => {
      await c.query('LOCK TABLE users IN EXCLUSIVE MODE');
      const n = (await c.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
      if (n > 0) throw new HttpError(409, 'Setup has already been completed');
      const r = await c.query(`INSERT INTO users(username, display_name, password_hash, global_role) VALUES ($1,$2,$3,'global_admin') RETURNING *`,
        [body.username.trim().toLowerCase(), body.displayName || body.username, await bcrypt.hash(body.password, 12)]);
      return r.rows[0];
    });
    const token = await createSession(user.id, req.ip);
    reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookie(), maxAge: 7 * 86400 });
    await audit({ ...req, user: { id: user.id, username: user.username } } as any, 'setup.completed');
    return { ok: true };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = z.object({ username: z.string(), password: z.string() }).parse(req.body);
    const key = `${req.ip}|${body.username.toLowerCase()}`;
    throttle(key);
    const u = await one<any>('SELECT * FROM users WHERE username=$1', [body.username.trim().toLowerCase()]);
    const ok = u && !u.disabled && (await bcrypt.compare(body.password, u.password_hash));
    if (!ok) {
      fail(key);
      throw new HttpError(401, 'Incorrect username or password');
    }
    attempts.delete(key);
    await q('UPDATE users SET last_login_at=now() WHERE id=$1', [u.id]);
    const token = await createSession(u.id, req.ip);
    reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookie(), maxAge: 7 * 86400 });
    req.user = { ...u, access: new Map() };
    await audit(req, 'auth.login');
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) await destroySession(token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const u = requireUser(req);
    const access = await q<any>('SELECT a.tenant_id, a.role, t.name AS tenant_name FROM tenant_access a JOIN tenants t ON t.id=a.tenant_id WHERE a.user_id=$1', [u.id]);
    const row = await one<any>('SELECT * FROM users WHERE id=$1', [u.id]);
    return { ...publicUser(row, access), isGlobal: isGlobal(u) };
  });

  app.post('/api/auth/change-password', async (req) => {
    const u = requireUser(req);
    const body = z.object({ currentPassword: z.string(), newPassword: passwordRule }).parse(req.body);
    const row = await one<any>('SELECT password_hash FROM users WHERE id=$1', [u.id]);
    if (!(await bcrypt.compare(body.currentPassword, row.password_hash))) throw new HttpError(400, 'Current password is incorrect');
    await q('UPDATE users SET password_hash=$2, must_change_password=false WHERE id=$1', [u.id, await bcrypt.hash(body.newPassword, 12)]);
    await q('DELETE FROM sessions WHERE user_id=$1 AND token_hash <> $2', [u.id, require_hash(req)]);
    await audit(req, 'auth.password_changed');
    return { ok: true };
  });

  // ---------------- user management (global admins) ----------------
  app.get('/api/users', async (req) => {
    requireGlobalAdmin(req);
    const users = await q<any>('SELECT * FROM users ORDER BY username');
    const access = await q<any>('SELECT a.user_id, a.tenant_id, a.role, t.name AS tenant_name FROM tenant_access a JOIN tenants t ON t.id=a.tenant_id');
    return users.map((u) => publicUser(u, access.filter((a) => a.user_id === u.id)));
  });

  const accessSchema = z.array(z.object({ tenantId: z.string().uuid(), role: z.enum(['admin', 'tech', 'readonly']) }));
  const roleSchema = z.enum(['none', 'global_admin', 'global_tech', 'global_readonly']);

  app.post('/api/users', async (req) => {
    requireGlobalAdmin(req);
    const body = z.object({
      username: z.string().min(3).regex(/^[a-zA-Z0-9._@-]+$/, 'Username can contain letters, numbers and . _ @ -'),
      displayName: z.string().default(''),
      password: passwordRule,
      globalRole: roleSchema,
      access: accessSchema.default([]),
      mustChangePassword: z.boolean().default(true),
    }).parse(req.body);
    const username = body.username.trim().toLowerCase();
    if (await one('SELECT 1 FROM users WHERE username=$1', [username])) throw new HttpError(409, 'That username is already taken');
    const id = await tx(async (c) => {
      const r = await c.query(`INSERT INTO users(username, display_name, password_hash, global_role, must_change_password) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [username, body.displayName || username, await bcrypt.hash(body.password, 12), body.globalRole, body.mustChangePassword]);
      for (const a of body.access) await c.query('INSERT INTO tenant_access(user_id, tenant_id, role) VALUES ($1,$2,$3)', [r.rows[0].id, a.tenantId, a.role]);
      return r.rows[0].id;
    });
    await audit(req, 'user.created', { target: username, details: { globalRole: body.globalRole, access: body.access } });
    return { id };
  });

  app.patch('/api/users/:id', async (req) => {
    const me = requireGlobalAdmin(req);
    const id = (req.params as any).id;
    const body = z.object({
      displayName: z.string().optional(),
      globalRole: roleSchema.optional(),
      disabled: z.boolean().optional(),
      access: accessSchema.optional(),
      password: passwordRule.optional(),
    }).parse(req.body);
    const u = await one<any>('SELECT * FROM users WHERE id=$1', [id]);
    if (!u) throw new HttpError(404, 'User not found');
    if (id === me.id && (body.disabled || (body.globalRole && body.globalRole !== 'global_admin'))) throw new HttpError(400, 'You cannot remove your own admin access');
    if (u.global_role === 'global_admin' && (body.disabled || (body.globalRole && body.globalRole !== 'global_admin'))) {
      const admins = await one<{ n: number }>(`SELECT count(*)::int n FROM users WHERE global_role='global_admin' AND disabled=false`);
      if ((admins?.n ?? 0) <= 1) throw new HttpError(400, 'There must always be at least one active global admin');
    }
    await tx(async (c) => {
      if (body.displayName !== undefined) await c.query('UPDATE users SET display_name=$2 WHERE id=$1', [id, body.displayName]);
      if (body.globalRole) await c.query('UPDATE users SET global_role=$2 WHERE id=$1', [id, body.globalRole]);
      if (body.disabled !== undefined) {
        await c.query('UPDATE users SET disabled=$2 WHERE id=$1', [id, body.disabled]);
        if (body.disabled) await c.query('DELETE FROM sessions WHERE user_id=$1', [id]);
      }
      if (body.password) {
        await c.query('UPDATE users SET password_hash=$2, must_change_password=true WHERE id=$1', [id, await bcrypt.hash(body.password, 12)]);
        await c.query('DELETE FROM sessions WHERE user_id=$1', [id]);
      }
      if (body.access) {
        await c.query('DELETE FROM tenant_access WHERE user_id=$1', [id]);
        for (const a of body.access) await c.query('INSERT INTO tenant_access(user_id, tenant_id, role) VALUES ($1,$2,$3)', [id, a.tenantId, a.role]);
      }
    });
    await audit(req, 'user.updated', { target: u.username, details: { ...body, password: body.password ? '(reset)' : undefined } });
    return { ok: true };
  });

  app.delete('/api/users/:id', async (req) => {
    const me = requireGlobalAdmin(req);
    const id = (req.params as any).id;
    if (id === me.id) throw new HttpError(400, 'You cannot delete your own account');
    const u = await one<any>('SELECT * FROM users WHERE id=$1', [id]);
    if (!u) throw new HttpError(404, 'User not found');
    if (u.global_role === 'global_admin') {
      const admins = await one<{ n: number }>(`SELECT count(*)::int n FROM users WHERE global_role='global_admin' AND disabled=false`);
      if ((admins?.n ?? 0) <= 1) throw new HttpError(400, 'There must always be at least one active global admin');
    }
    await q('DELETE FROM users WHERE id=$1', [id]);
    await audit(req, 'user.deleted', { target: u.username });
    return { ok: true };
  });
}

import { sha256 } from '../lib/crypto.js';
function require_hash(req: any): string {
  const t = req.cookies?.[SESSION_COOKIE];
  return t ? sha256(t) : '';
}
