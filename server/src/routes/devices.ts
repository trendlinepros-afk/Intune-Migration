import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../lib/db.js';
import { HttpError, requireTenant, requireUser, visibleTenantFilter } from '../lib/auth.js';
import { decrypt, entraSidFromObjectId } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { bulkAction, type CommandType } from '../lib/commands.js';

const ONLINE = `(d.last_seen_at > now() - interval '90 seconds' AND d.state <> 'uninstalled')`;

function deviceOut(d: any) {
  return {
    id: d.id, tenantId: d.tenant_id, tenantName: d.tenant_name, hostname: d.hostname, serial: d.serial, manufacturer: d.manufacturer, model: d.model,
    osName: d.os_name, osBuild: d.os_build, joinType: d.join_type, domainName: d.domain_name, agentVersion: d.agent_version,
    state: d.state, stateDetail: d.state_detail, online: d.online, lastSeenAt: d.last_seen_at, lastIp: d.last_ip,
    createdAt: d.created_at, uninstalledAt: d.uninstalled_at,
    profileVersionId: d.profile_version_id, profileName: d.profile_name, profileVersion: d.profile_version, profileId: d.profile_id,
    readiness: d.readiness ? { ready: d.readiness.ready, checks: d.readiness.checks } : null, readinessAt: d.readiness_at,
    mappings: d.mappings ?? [],
    currentStep: d.current_step, progress: d.progress,
    hasRecoveryAdmin: !!d.recovery_admin_secret, recoveryAdminUser: d.recovery_admin_user,
  };
}

const deviceSelect = `
  SELECT d.*, t.name AS tenant_name, ${ONLINE} AS online, p.name AS profile_name, pv.version AS profile_version, p.id AS profile_id,
    (SELECT json_agg(json_build_object('id', m.id, 'sourceSid', m.source_sid, 'sourceUsername', m.source_username, 'sourcePath', m.source_path,
        'targetUpn', m.target_upn, 'targetObjectId', m.target_object_id, 'targetSid', m.target_sid, 'matchMethod', m.match_method, 'enabled', m.enabled)
        ORDER BY m.source_username) FROM user_mappings m WHERE m.device_id=d.id) AS mappings,
    lm.current_step,
    (SELECT json_build_object('done', count(*) FILTER (WHERE s.status IN ('succeeded','warning','skipped')), 'total', count(*), 'failed', count(*) FILTER (WHERE s.status='failed'))
       FROM migration_steps s WHERE s.migration_id = lm.id) AS progress
  FROM devices d
  JOIN tenants t ON t.id=d.tenant_id
  LEFT JOIN profile_versions pv ON pv.id=d.profile_version_id
  LEFT JOIN profiles p ON p.id=pv.profile_id
  LEFT JOIN LATERAL (SELECT id, current_step FROM migrations WHERE device_id=d.id ORDER BY created_at DESC LIMIT 1) lm ON true`;

async function loadDevice(id: string) {
  const d = await one<any>(`${deviceSelect} WHERE d.id=$1`, [id]);
  if (!d) throw new HttpError(404, 'Device not found');
  return d;
}

export default async function deviceRoutes(app: FastifyInstance) {
  app.get('/api/tenants/:id/devices', async (req) => {
    const tid = (req.params as any).id;
    requireTenant(req, tid);
    const rows = await q<any>(`${deviceSelect} WHERE d.tenant_id=$1 ORDER BY (d.state='uninstalled'), d.hostname`, [tid]);
    return rows.map(deviceOut);
  });

  app.get('/api/devices/:id', async (req) => {
    const d = await loadDevice((req.params as any).id);
    requireTenant(req, d.tenant_id);
    const migrations = await q<any>(
      `SELECT m.*, u.username AS started_by_name, p.name AS profile_name, pv.version AS profile_version FROM migrations m
         LEFT JOIN users u ON u.id=m.started_by LEFT JOIN profile_versions pv ON pv.id=m.profile_version_id LEFT JOIN profiles p ON p.id=pv.profile_id
        WHERE m.device_id=$1 ORDER BY m.created_at DESC`, [d.id]);
    const steps = migrations.length
      ? await q<any>('SELECT * FROM migration_steps WHERE migration_id = ANY($1::uuid[]) ORDER BY ord', [migrations.map((m) => m.id)])
      : [];
    const commands = await q<any>(
      `SELECT c.id, c.type, c.status, c.created_at, c.delivered_at, c.completed_at, c.result, u.username AS created_by_name
         FROM commands c LEFT JOIN users u ON u.id=c.created_by WHERE c.device_id=$1 ORDER BY c.created_at DESC LIMIT 50`, [d.id]);
    return {
      ...deviceOut(d),
      inventory: d.inventory,
      migrations: migrations.map((m) => ({
        id: m.id, status: m.status, currentStep: m.current_step, error: m.error, summary: m.summary, mappings: m.mappings,
        createdAt: m.created_at, startedAt: m.started_at, finishedAt: m.finished_at, startedBy: m.started_by_name,
        profileName: m.profile_name, profileVersion: m.profile_version,
        steps: steps.filter((s) => s.migration_id === m.id).map((s) => ({
          key: s.key, name: s.name, status: s.status, message: s.message, details: s.details, startedAt: s.started_at, finishedAt: s.finished_at,
        })),
      })),
      commands: commands.map((c) => ({ id: c.id, type: c.type, status: c.status, createdAt: c.created_at, deliveredAt: c.delivered_at, completedAt: c.completed_at, result: c.result, createdBy: c.created_by_name })),
    };
  });

  app.get('/api/devices/:id/logs', async (req) => {
    const d = await loadDevice((req.params as any).id);
    requireTenant(req, d.tenant_id);
    const { migrationId, limit } = req.query as any;
    const lim = Math.min(Number(limit) || 300, 2000);
    const rows = migrationId
      ? await q('SELECT id, ts, level, message, migration_id FROM device_logs WHERE device_id=$1 AND migration_id=$2 ORDER BY id DESC LIMIT $3', [d.id, migrationId, lim])
      : await q('SELECT id, ts, level, message, migration_id FROM device_logs WHERE device_id=$1 ORDER BY id DESC LIMIT $2', [d.id, lim]);
    return rows.reverse();
  });

  app.patch('/api/devices/:id', async (req) => {
    const d = await loadDevice((req.params as any).id);
    requireTenant(req, d.tenant_id, 'tech');
    const body = z.object({ profileVersionId: z.string().uuid() }).parse(req.body);
    if (['queued', 'migrating', 'awaiting_logon', 'uninstalling', 'uninstalled'].includes(d.state)) throw new HttpError(409, 'Profile cannot be changed in the current state');
    const pv = await one<any>(`SELECT pv.id, pv.version, p.name FROM profile_versions pv JOIN profiles p ON p.id=pv.profile_id WHERE pv.id=$1 AND p.tenant_id=$2`, [body.profileVersionId, d.tenant_id]);
    if (!pv) throw new HttpError(404, 'Profile version not found');
    await q('UPDATE devices SET profile_version_id=$2 WHERE id=$1', [d.id, pv.id]);
    await audit(req, 'device.profile_assigned', { tenantId: d.tenant_id, target: d.hostname, details: { profile: `${pv.name} v${pv.version}` } });
    return { ok: true };
  });

  app.put('/api/devices/:id/mappings/:mid', async (req) => {
    const d = await loadDevice((req.params as any).id);
    requireTenant(req, d.tenant_id, 'tech');
    if (['queued', 'migrating', 'awaiting_logon', 'uninstalled'].includes(d.state)) throw new HttpError(409, 'Mappings are locked while a migration is in progress');
    const body = z.object({ targetObjectId: z.string().nullable(), enabled: z.boolean() }).parse(req.body);
    const m = await one<any>('SELECT * FROM user_mappings WHERE id=$1 AND device_id=$2', [(req.params as any).mid, d.id]);
    if (!m) throw new HttpError(404, 'Mapping not found');
    if (body.targetObjectId) {
      const eu = await one<any>('SELECT * FROM entra_users WHERE tenant_id=$1 AND object_id=$2', [d.tenant_id, body.targetObjectId]);
      if (!eu) throw new HttpError(404, 'Work account not found');
      await q(`UPDATE user_mappings SET target_upn=$2, target_object_id=$3, target_sid=$4, match_method='manual', enabled=$5 WHERE id=$1`,
        [m.id, eu.upn, eu.object_id, entraSidFromObjectId(eu.object_id), body.enabled]);
    } else {
      await q(`UPDATE user_mappings SET target_upn='', target_object_id='', target_sid='', match_method='none', enabled=false WHERE id=$1`, [m.id]);
    }
    await audit(req, 'device.mapping_changed', { tenantId: d.tenant_id, target: `${d.hostname} / ${m.source_username}`, details: body });
    return { ok: true };
  });

  const actions = ['readiness_check', 'start_migration', 'rollback', 'cancel', 'uninstall'] as const;
  const actionLevel: Record<string, 'tech' | 'admin'> = { readiness_check: 'tech', start_migration: 'tech', rollback: 'tech', cancel: 'tech', uninstall: 'tech' };

  app.post('/api/tenants/:id/devices/actions', async (req) => {
    const tid = (req.params as any).id;
    const body = z.object({ action: z.enum(actions), deviceIds: z.array(z.string().uuid()).optional(), all: z.boolean().default(false) }).parse(req.body);
    const u = requireTenant(req, tid, actionLevel[body.action]);
    let ids: string[];
    if (body.all) {
      ids = (await q<any>(`SELECT id FROM devices WHERE tenant_id=$1 AND state <> 'uninstalled'`, [tid])).map((r) => r.id);
    } else {
      ids = body.deviceIds ?? [];
      const valid = new Set((await q<any>('SELECT id FROM devices WHERE tenant_id=$1 AND id = ANY($2::uuid[])', [tid, ids])).map((r) => r.id));
      ids = ids.filter((i) => valid.has(i));
    }
    if (!ids.length) throw new HttpError(400, 'No devices selected');
    const results = await bulkAction(ids, body.action as CommandType, u.id);
    await audit(req, `device.${body.action}`, {
      tenantId: tid,
      target: results.map((r) => r.hostname).join(', ').slice(0, 500),
      details: { requested: ids.length, ok: results.filter((r) => r.ok).length, results },
    });
    return { results };
  });

  app.post('/api/devices/:id/recovery-password', async (req) => {
    const d = await loadDevice((req.params as any).id);
    requireTenant(req, d.tenant_id, 'tech');
    if (!d.recovery_admin_secret) throw new HttpError(404, 'No recovery admin account exists for this device');
    await audit(req, 'device.recovery_password_viewed', { tenantId: d.tenant_id, target: d.hostname });
    return { username: d.recovery_admin_user, password: decrypt(d.recovery_admin_secret) };
  });

  // --------- global dashboard ---------
  app.get('/api/dashboard', async (req) => {
    const u = requireUser(req);
    const f = visibleTenantFilter(u);
    const tenants = await q<any>(`SELECT t.id, t.name FROM tenants t WHERE ${f.sql} AND t.archived=false ORDER BY t.name`, f.params);
    const ids = tenants.map((t) => t.id);
    const states = await q<any>(
      `SELECT d.tenant_id, d.state, count(*)::int n, sum(CASE WHEN ${ONLINE} THEN 1 ELSE 0 END)::int online FROM devices d WHERE d.tenant_id = ANY($1::uuid[]) GROUP BY 1,2`, [ids]);
    const recent = await q<any>(
      `SELECT m.id, m.status, m.created_at, m.finished_at, d.hostname, d.id AS device_id, t.name AS tenant_name, t.id AS tenant_id
         FROM migrations m JOIN devices d ON d.id=m.device_id JOIN tenants t ON t.id=d.tenant_id
        WHERE t.id = ANY($1::uuid[]) ORDER BY m.created_at DESC LIMIT 12`, [ids]);
    const totals: Record<string, number> = {};
    let online = 0;
    const perTenant: Record<string, any> = Object.fromEntries(tenants.map((t) => [t.id, { id: t.id, name: t.name, total: 0, online: 0, migrated: 0, byState: {} }]));
    for (const s of states) {
      totals[s.state] = (totals[s.state] ?? 0) + s.n;
      online += s.online;
      const pt = perTenant[s.tenant_id];
      pt.total += s.n; pt.online += s.online; pt.byState[s.state] = s.n;
    }
    const migratedRows = await q<any>(
      `SELECT tenant_id, count(*)::int AS n FROM (
       SELECT DISTINCT ON (m.device_id) d.tenant_id, m.status FROM migrations m JOIN devices d ON d.id=m.device_id
        WHERE d.tenant_id = ANY($1::uuid[]) ORDER BY m.device_id, m.created_at DESC) x
      WHERE status='succeeded' GROUP BY tenant_id`, [ids]);
    let migrated = 0;
    for (const r of migratedRows) { migrated += r.n; if (perTenant[r.tenant_id]) perTenant[r.tenant_id].migrated = r.n; }
    return { tenants: Object.values(perTenant), totals, online, migrated, recent };
  });
}
