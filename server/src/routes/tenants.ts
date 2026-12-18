import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../lib/db.js';
import { HttpError, requireGlobalAdmin, requireTenant, requireUser, tenantRole, visibleTenantFilter } from '../lib/auth.js';
import { encrypt, entraSidFromObjectId, randomToken } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { listEntraUsers, syncEntraUsers, testGraph } from '../lib/graph.js';
import { matchUser, parseMappingCsv } from '../lib/matching.js';

const ONLINE_SQL = `(d.last_seen_at > now() - interval '90 seconds' AND d.state <> 'uninstalled')`;

function tenantOut(t: any, role: string | null) {
  return {
    id: t.id, name: t.name, notes: t.notes, archived: t.archived, createdAt: t.created_at,
    brandingName: t.branding_name, brandingColor: t.branding_color, brandingLogo: t.branding_logo, supportText: t.support_text,
    entraTenantId: t.entra_tenant_id, graphClientId: t.graph_client_id, graphSecretSet: !!t.graph_client_secret, entraSyncedAt: t.entra_synced_at,
    enrollmentToken: role === 'admin' || role === 'tech' ? t.enrollment_token : undefined,
    role,
    stats: t.stats,
  };
}

export async function tenantStats(tenantIds: string[]) {
  const rows = await q<any>(
    `SELECT d.tenant_id, d.state, count(*)::int AS n, sum(CASE WHEN ${ONLINE_SQL} THEN 1 ELSE 0 END)::int AS online
       FROM devices d WHERE d.tenant_id = ANY($1::uuid[]) GROUP BY d.tenant_id, d.state`,
    [tenantIds],
  );
  const out: Record<string, any> = {};
  for (const id of tenantIds) out[id] = { total: 0, online: 0, migrated: 0, byState: {} as Record<string, number> };
  // Devices whose most recent migration succeeded (still counts after the agent is removed).
  const migrated = await q<any>(
    `SELECT tenant_id, count(*)::int AS n FROM (
       SELECT DISTINCT ON (m.device_id) d.tenant_id, m.status FROM migrations m JOIN devices d ON d.id=m.device_id
        WHERE d.tenant_id = ANY($1::uuid[]) ORDER BY m.device_id, m.created_at DESC) x
      WHERE status='succeeded' GROUP BY tenant_id`,
    [tenantIds],
  );
  for (const r of migrated) if (out[r.tenant_id]) out[r.tenant_id].migrated = r.n;
  for (const r of rows) {
    const s = out[r.tenant_id];
    s.total += r.n;
    s.online += r.online;
    s.byState[r.state] = r.n;
  }
  return out;
}

export default async function tenantRoutes(app: FastifyInstance) {
  app.get('/api/tenants', async (req) => {
    const u = requireUser(req);
    const f = visibleTenantFilter(u);
    const rows = await q<any>(`SELECT * FROM tenants t WHERE ${f.sql} ORDER BY archived, name`, f.params);
    const stats = await tenantStats(rows.map((r) => r.id));
    return rows.map((t) => tenantOut({ ...t, stats: stats[t.id] }, tenantRole(u, t.id)));
  });

  app.post('/api/tenants', async (req) => {
    requireGlobalAdmin(req);
    const body = z.object({ name: z.string().min(1), notes: z.string().default(''), brandingName: z.string().default('') }).parse(req.body);
    const t = await one<any>(`INSERT INTO tenants(name, notes, branding_name, enrollment_token) VALUES ($1,$2,$3,$4) RETURNING *`,
      [body.name.trim(), body.notes, body.brandingName || '', randomToken(24)]);
    await audit(req, 'tenant.created', { tenantId: t.id, target: t.name });
    return { id: t.id };
  });

  app.get('/api/tenants/:id', async (req) => {
    const id = (req.params as any).id;
    const u = requireTenant(req, id);
    const t = await one<any>('SELECT * FROM tenants WHERE id=$1', [id]);
    if (!t) throw new HttpError(404, 'Tenant not found');
    const stats = await tenantStats([id]);
    return tenantOut({ ...t, stats: stats[id] }, tenantRole(u, id));
  });

  app.patch('/api/tenants/:id', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id, 'admin');
    const body = z.object({
      name: z.string().min(1).optional(),
      notes: z.string().optional(),
      brandingName: z.string().optional(),
      brandingColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      brandingLogo: z.string().max(400_000).nullable().optional(),
      supportText: z.string().optional(),
      entraTenantId: z.string().optional(),
      graphClientId: z.string().optional(),
      graphClientSecret: z.string().optional(),
      archived: z.boolean().optional(),
    }).parse(req.body);
    const map: Record<string, string> = {
      name: 'name', notes: 'notes', brandingName: 'branding_name', brandingColor: 'branding_color', brandingLogo: 'branding_logo',
      supportText: 'support_text', entraTenantId: 'entra_tenant_id', graphClientId: 'graph_client_id', archived: 'archived',
    };
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const [k, col] of Object.entries(map)) {
      if ((body as any)[k] !== undefined) { params.push((body as any)[k]); sets.push(`${col}=$${params.length}`); }
    }
    if (body.graphClientSecret) { params.push(encrypt(body.graphClientSecret)); sets.push(`graph_client_secret=$${params.length}`); }
    if (sets.length) await q(`UPDATE tenants SET ${sets.join(', ')} WHERE id=$1`, params);
    await audit(req, 'tenant.updated', { tenantId: id, details: { ...body, graphClientSecret: body.graphClientSecret ? '(changed)' : undefined, brandingLogo: body.brandingLogo ? '(changed)' : undefined } });
    return { ok: true };
  });

  app.post('/api/tenants/:id/regenerate-token', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id, 'admin');
    await q('UPDATE tenants SET enrollment_token=$2 WHERE id=$1', [id, randomToken(24)]);
    await audit(req, 'tenant.token_regenerated', { tenantId: id });
    return { ok: true };
  });

  // ---------------- Entra ID (Graph) ----------------
  app.post('/api/tenants/:id/graph/test', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id, 'admin');
    const t = await one<any>('SELECT * FROM tenants WHERE id=$1', [id]);
    if (!t.entra_tenant_id || !t.graph_client_id || !t.graph_client_secret) return { ok: false, message: 'Enter the tenant ID, client ID and client secret first' };
    return testGraph(t);
  });

  app.post('/api/tenants/:id/graph/sync', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id, 'tech');
    const t = await one<any>('SELECT * FROM tenants WHERE id=$1', [id]);
    if (!t.entra_tenant_id || !t.graph_client_id || !t.graph_client_secret) throw new HttpError(400, 'Microsoft Graph is not configured for this tenant');
    try {
      const n = await syncEntraUsers(id, t);
      await audit(req, 'tenant.entra_synced', { tenantId: id, details: { users: n } });
      return { ok: true, count: n };
    } catch (e: any) {
      throw new HttpError(502, `Graph sync failed: ${e.message}`);
    }
  });

  app.get('/api/tenants/:id/entra-users', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id);
    return listEntraUsers(id);
  });

  app.post('/api/tenants/:id/entra-users', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id, 'tech');
    const body = z.object({
      upn: z.string().email(),
      objectId: z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, 'Object ID must be a GUID'),
      displayName: z.string().default(''),
    }).parse(req.body);
    await q(`INSERT INTO entra_users(tenant_id, object_id, upn, display_name, source) VALUES ($1,$2,$3,$4,'manual')
             ON CONFLICT (tenant_id, object_id) DO UPDATE SET upn=EXCLUDED.upn, display_name=EXCLUDED.display_name`,
      [id, body.objectId.toLowerCase(), body.upn.toLowerCase(), body.displayName || body.upn]);
    await audit(req, 'tenant.entra_user_added', { tenantId: id, target: body.upn });
    return { ok: true };
  });

  // Auto-match every unmapped account on every device in the tenant.
  app.post('/api/tenants/:id/auto-match', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id, 'tech');
    const users = await listEntraUsers(id);
    const rows = await q<any>(
      `SELECT m.*, d.inventory FROM user_mappings m JOIN devices d ON d.id=m.device_id WHERE d.tenant_id=$1 AND m.target_upn='' AND d.state <> 'uninstalled'`, [id]);
    let matched = 0;
    for (const m of rows) {
      const prof = (m.inventory?.profiles ?? []).find((p: any) => p.sid === m.source_sid);
      const hit = matchUser(m.source_username, prof?.fullName ?? '', users as any);
      if (hit) {
        matched++;
        await q(`UPDATE user_mappings SET target_upn=$2, target_object_id=$3, target_sid=$4, match_method='auto', enabled=true WHERE id=$1`,
          [m.id, hit.upn, hit.object_id, entraSidFromObjectId(hit.object_id)]);
      }
    }
    await audit(req, 'tenant.auto_match', { tenantId: id, details: { matched, unmatched: rows.length - matched } });
    return { matched, unmatched: rows.length - matched };
  });

  app.post('/api/tenants/:id/mapping-csv', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id, 'tech');
    const { csv } = z.object({ csv: z.string().max(2_000_000) }).parse(req.body);
    const rows = parseMappingCsv(csv);
    const users = await listEntraUsers(id);
    const results: { line: string; ok: boolean; message: string }[] = [];
    for (const r of rows) {
      const line = `${r.hostname}, ${r.source}, ${r.upn}`;
      const eu = users.find((u: any) => u.upn.toLowerCase() === r.upn.toLowerCase());
      if (!eu) { results.push({ line, ok: false, message: 'Work account not found - sync Entra users or add it manually' }); continue; }
      const maps = await q<any>(
        `SELECT m.id, m.source_username FROM user_mappings m JOIN devices d ON d.id=m.device_id
          WHERE d.tenant_id=$1 AND lower(d.hostname)=lower($2) AND d.state <> 'uninstalled'`, [id, r.hostname]);
      const bare = (s: string) => s.toLowerCase().split('\\').pop()!;
      const m = maps.find((x) => bare(x.source_username) === bare(r.source));
      if (!m) { results.push({ line, ok: false, message: maps.length ? 'Account not found on that device' : 'Device not found' }); continue; }
      await q(`UPDATE user_mappings SET target_upn=$2, target_object_id=$3, target_sid=$4, match_method='csv', enabled=true WHERE id=$1`,
        [m.id, eu.upn, eu.object_id, entraSidFromObjectId(eu.object_id)]);
      results.push({ line, ok: true, message: 'Mapped' });
    }
    await audit(req, 'tenant.mapping_csv', { tenantId: id, details: { rows: rows.length, ok: results.filter((r) => r.ok).length } });
    return { results };
  });

  app.get('/api/tenants/:id/activity', async (req) => {
    const id = (req.params as any).id;
    requireTenant(req, id);
    return q(
      `SELECT l.id, l.ts, l.level, l.message, d.hostname, d.id AS device_id FROM device_logs l JOIN devices d ON d.id=l.device_id
        WHERE d.tenant_id=$1 ORDER BY l.id DESC LIMIT 50`, [id]);
  });
}
