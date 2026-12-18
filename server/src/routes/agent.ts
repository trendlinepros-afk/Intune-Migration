import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { one, q, tx } from '../lib/db.js';
import { encrypt, randomToken, safeEqual, sha256 } from '../lib/crypto.js';
import { HttpError } from '../lib/auth.js';
import { installerScript, publicBaseUrl } from '../lib/installer.js';
import { matchUser } from '../lib/matching.js';
import { listEntraUsers } from '../lib/graph.js';
import { entraSidFromObjectId } from '../lib/crypto.js';
import { compareVersions } from './admin.js';

/**
 * Agent-facing API. Agents authenticate with "Authorization: Agent <deviceId>:<key>".
 * The enrollment token (per tenant) is only used to download the agent and to register.
 */

async function agentAuth(req: FastifyRequest) {
  const h = req.headers.authorization || '';
  const m = /^Agent ([0-9a-f-]{36}):(.+)$/i.exec(h);
  if (!m) throw new HttpError(401, 'Missing agent credentials');
  const d = await one<any>('SELECT * FROM devices WHERE id=$1', [m[1]]);
  if (!d || !safeEqual(d.agent_key_hash, sha256(m[2]))) throw new HttpError(401, 'Invalid agent credentials');
  return d;
}

async function tenantByToken(token: string | undefined) {
  if (!token) throw new HttpError(401, 'Missing enrollment token');
  const t = await one<any>('SELECT * FROM tenants WHERE enrollment_token=$1 AND archived=false', [token]);
  if (!t) throw new HttpError(401, 'Invalid or revoked enrollment token');
  return t;
}

async function currentRelease() {
  return one<any>('SELECT version, sha256, size FROM agent_releases WHERE is_current=true LIMIT 1');
}

const hardware = z.object({
  machineGuid: z.string().min(1),
  hostname: z.string().min(1),
  serial: z.string().default(''),
  manufacturer: z.string().default(''),
  model: z.string().default(''),
  osName: z.string().default(''),
  osBuild: z.string().default(''),
  joinType: z.string().default('unknown'),
  domainName: z.string().default(''),
  agentVersion: z.string().default(''),
});

const inventorySchema = z.object({
  hardware: hardware.partial().optional(),
  profiles: z.array(z.object({
    sid: z.string(),
    username: z.string(),
    fullName: z.string().default(''),
    path: z.string().default(''),
    sizeBytes: z.number().default(0),
    lastUseTime: z.string().nullable().optional(),
    loaded: z.boolean().default(false),
    kind: z.string().default('local'),       // local | domain | entra | system
  })).default([]),
  browsers: z.array(z.any()).default([]),
  extra: z.record(z.any()).optional(),
});

function stateForReadiness(current: string, ready: boolean): string {
  if (['registered', 'ready', 'not_ready'].includes(current)) return ready ? 'ready' : 'not_ready';
  return current;
}

export async function upsertMappingsFromInventory(deviceId: string, tenantId: string, profiles: z.infer<typeof inventorySchema>['profiles']) {
  const users = await listEntraUsers(tenantId);
  // After an in-place migration the work account's own profile (same folder) shows up in the inventory.
  // It is the target of a mapping, never a source: do not create (and auto-enable) a mapping for it.
  const targetSids = new Set((await q<any>(`SELECT target_sid FROM user_mappings WHERE device_id=$1 AND target_sid<>''`, [deviceId]))
    .map((r) => String(r.target_sid).toUpperCase()));
  for (const p of profiles) {
    if (p.kind === 'system') continue;
    if (targetSids.has(p.sid.toUpperCase())) continue;
    const existing = await one<any>('SELECT * FROM user_mappings WHERE device_id=$1 AND source_sid=$2', [deviceId, p.sid]);
    if (existing) {
      await q('UPDATE user_mappings SET source_username=$3, source_path=$4 WHERE device_id=$1 AND source_sid=$2', [deviceId, p.sid, p.username, p.path]);
      if (existing.target_upn) continue;
    } else {
      await q(`INSERT INTO user_mappings(device_id, source_sid, source_username, source_path, enabled) VALUES ($1,$2,$3,$4,$5)`,
        [deviceId, p.sid, p.username, p.path, false]);
    }
    const hit = matchUser(p.username, p.fullName, users as any);
    if (hit) {
      await q(`UPDATE user_mappings SET target_upn=$3, target_object_id=$4, target_sid=$5, match_method='auto', enabled=true WHERE device_id=$1 AND source_sid=$2 AND target_upn=''`,
        [deviceId, p.sid, hit.upn, hit.object_id, entraSidFromObjectId(hit.object_id)]);
    }
  }
}

export default async function agentRoutes(app: FastifyInstance) {
  // ---------- public: installer + downloads (enrollment token) ----------
  app.get('/i/:token/:profileId', async (req, reply) => {
    const { token, profileId } = req.params as any;
    const t = await tenantByToken(token);
    const p = await one<any>('SELECT * FROM profiles WHERE id=$1 AND tenant_id=$2', [profileId, t.id]);
    if (!p) throw new HttpError(404, 'Profile not found');
    const base = publicBaseUrl(req.headers.host, (req.headers['x-forwarded-proto'] as string) || req.protocol);
    reply.type('text/plain; charset=utf-8').send(installerScript({ base, token, profileId, tenantName: t.name, profileName: p.name }));
  });

  app.get('/api/agent/latest', async (req) => {
    await tenantByToken((req.query as any).token);
    return (await currentRelease()) ?? {};
  });

  app.get('/api/agent/package/:version', async (req, reply) => {
    const token = (req.query as any).token;
    if (token) await tenantByToken(token);
    else await agentAuth(req);
    const r = await one<any>('SELECT data, sha256 FROM agent_releases WHERE version=$1', [(req.params as any).version]);
    if (!r) throw new HttpError(404, 'Release not found');
    reply.header('x-sha256', r.sha256).type('application/zip').send(r.data);
  });

  // ---------- registration ----------
  app.post('/api/agent/register', async (req) => {
    const body = z.object({ enrollmentToken: z.string(), profileId: z.string().optional(), hardware }).parse(req.body);
    const t = await tenantByToken(body.enrollmentToken);
    const key = randomToken(32);
    const hw = body.hardware;
    // Re-registering replaces the device's agent key. Never allow that mid-migration: whoever holds the
    // enrollment token could otherwise lock the real agent out while it is moving a profile.
    const existing = await one<any>('SELECT state FROM devices WHERE tenant_id=$1 AND machine_guid=$2', [t.id, hw.machineGuid]);
    if (existing && ['queued', 'migrating', 'awaiting_logon'].includes(existing.state)) {
      throw new HttpError(409, 'This computer is in the middle of a migration, so its agent cannot be re-registered until the migration finishes or is rolled back');
    }
    let pvId: string | null = null;
    if (body.profileId) {
      const pv = await one<any>(
        `SELECT pv.id FROM profile_versions pv JOIN profiles p ON p.id=pv.profile_id WHERE p.id=$1 AND p.tenant_id=$2 ORDER BY pv.version DESC LIMIT 1`,
        [body.profileId, t.id],
      );
      pvId = pv?.id ?? null;
    }
    const d = await one<any>(
      `INSERT INTO devices(tenant_id, machine_guid, hostname, serial, manufacturer, model, os_name, os_build, join_type, domain_name, agent_version, agent_key_hash, profile_version_id, last_seen_at, last_ip, state)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now(), $14, 'registered')
       ON CONFLICT (tenant_id, machine_guid) DO UPDATE SET hostname=EXCLUDED.hostname, serial=EXCLUDED.serial, manufacturer=EXCLUDED.manufacturer,
         model=EXCLUDED.model, os_name=EXCLUDED.os_name, os_build=EXCLUDED.os_build, join_type=EXCLUDED.join_type, domain_name=EXCLUDED.domain_name,
         agent_version=EXCLUDED.agent_version, agent_key_hash=EXCLUDED.agent_key_hash,
         profile_version_id=COALESCE(EXCLUDED.profile_version_id, devices.profile_version_id), last_seen_at=now(), last_ip=EXCLUDED.last_ip,
         uninstalled_at=NULL,
         state=CASE WHEN devices.state IN ('uninstalled','uninstalling') THEN 'registered' ELSE devices.state END
       RETURNING id, state`,
      [t.id, hw.machineGuid, hw.hostname, hw.serial, hw.manufacturer, hw.model, hw.osName, hw.osBuild, hw.joinType, hw.domainName, hw.agentVersion, sha256(key), pvId, req.ip],
    );
    await q(`INSERT INTO device_logs(device_id, level, message) VALUES ($1,'info',$2)`, [d.id, `Agent ${hw.agentVersion} registered`]);
    return { deviceId: d.id, agentKey: key, tenantName: t.name };
  });

  // ---------- heartbeat / command delivery ----------
  app.post('/api/agent/heartbeat', async (req) => {
    const d = await agentAuth(req);
    const body = z.object({
      agentVersion: z.string().optional(),
      hostname: z.string().optional(),
      joinType: z.string().optional(),
      domainName: z.string().optional(),
      busy: z.boolean().optional(),
      activeMigrationId: z.string().nullable().optional(),
    }).parse(req.body ?? {});
    await q(
      `UPDATE devices SET last_seen_at=now(), last_ip=$2, agent_version=COALESCE($3, agent_version), hostname=COALESCE($4, hostname),
         join_type=COALESCE($5, join_type), domain_name=COALESCE($6, domain_name) WHERE id=$1`,
      [d.id, req.ip, body.agentVersion ?? null, body.hostname ?? null, body.joinType ?? null, body.domainName ?? null],
    );
    // Deliver pending commands (oldest first). Delivered-but-unacknowledged commands are re-sent so a crash never loses one.
    const cmds = await q<any>(
      `UPDATE commands SET status='delivered', delivered_at=COALESCE(delivered_at, now())
        WHERE id IN (SELECT id FROM commands WHERE device_id=$1 AND status IN ('pending','delivered') ORDER BY created_at LIMIT 5)
          AND status IN ('pending','delivered')
        RETURNING id, type, payload, created_at`,
      [d.id],
    );
    cmds.sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
    for (const c of cmds) {
      if (c.type === 'start_migration') {
        await q(`UPDATE migrations SET status='running', started_at=COALESCE(started_at, now()) WHERE id=$1 AND status='queued'`, [c.payload.migrationId]);
        await q(`UPDATE devices SET state='migrating', state_detail='Migration started' WHERE id=$1 AND state='queued'`, [d.id]);
      }
    }
    const rel = await currentRelease();
    const update = rel && body.agentVersion && compareVersions(rel.version, body.agentVersion) !== 0 && !body.busy
      ? { version: rel.version, sha256: rel.sha256, size: rel.size, url: `/api/agent/package/${rel.version}` }
      : null;
    return {
      pollSeconds: body.busy ? 10 : 30,
      commands: cmds.map((c) => ({ id: c.id, type: c.type, payload: c.payload })),
      update,
      serverTime: new Date().toISOString(),
    };
  });

  app.post('/api/agent/commands/:id/result', async (req) => {
    const d = await agentAuth(req);
    const body = z.object({ status: z.enum(['completed', 'failed', 'acknowledged']), result: z.any().optional(), message: z.string().optional() }).parse(req.body);
    const id = (req.params as any).id;
    if (body.status === 'acknowledged') {
      await q(`UPDATE commands SET status='completed', completed_at=now(), result=$3 WHERE id=$1 AND device_id=$2 AND status='delivered'`, [id, d.id, JSON.stringify({ acknowledged: true })]);
    } else {
      await q(`UPDATE commands SET status=$3, completed_at=now(), result=$4 WHERE id=$1 AND device_id=$2`, [id, d.id, body.status, JSON.stringify(body.result ?? { message: body.message })]);
    }
    return { ok: true };
  });

  // ---------- inventory & readiness ----------
  app.post('/api/agent/inventory', async (req) => {
    const d = await agentAuth(req);
    const inv = inventorySchema.parse(req.body);
    const hw = inv.hardware ?? {};
    await q(
      `UPDATE devices SET inventory=$2, hostname=COALESCE($3,hostname), serial=COALESCE($4,serial), manufacturer=COALESCE($5,manufacturer),
          model=COALESCE($6,model), os_name=COALESCE($7,os_name), os_build=COALESCE($8,os_build), join_type=COALESCE($9,join_type), domain_name=COALESCE($10,domain_name)
        WHERE id=$1`,
      [d.id, JSON.stringify(inv), hw.hostname ?? null, hw.serial ?? null, hw.manufacturer ?? null, hw.model ?? null, hw.osName ?? null, hw.osBuild ?? null, hw.joinType ?? null, hw.domainName ?? null],
    );
    await upsertMappingsFromInventory(d.id, d.tenant_id, inv.profiles);
    return { ok: true };
  });

  app.post('/api/agent/readiness', async (req) => {
    const d = await agentAuth(req);
    const body = z.object({
      ready: z.boolean(),
      checks: z.array(z.object({ key: z.string(), name: z.string(), status: z.enum(['pass', 'warn', 'fail', 'info']), message: z.string().default(''), details: z.any().optional() })),
      commandId: z.string().optional(),
    }).parse(req.body);
    const state = stateForReadiness(d.state, body.ready);
    const fails = body.checks.filter((c) => c.status === 'fail').length;
    const warns = body.checks.filter((c) => c.status === 'warn').length;
    const detail = body.ready ? (warns ? `Ready with ${warns} warning(s)` : 'Ready to migrate') : `${fails} blocking issue(s)`;
    await q(`UPDATE devices SET readiness=$2, readiness_at=now(), state=$3, state_detail=CASE WHEN $3 IN ('ready','not_ready') THEN $4 ELSE state_detail END WHERE id=$1`,
      [d.id, JSON.stringify(body), state, detail]);
    if (body.commandId) await q(`UPDATE commands SET status='completed', completed_at=now(), result=$3 WHERE id=$1 AND device_id=$2`, [body.commandId, d.id, JSON.stringify({ ready: body.ready, fails, warns })]);
    return { ok: true };
  });

  // ---------- migration progress ----------
  app.post('/api/agent/migrations/:id/step', async (req) => {
    const d = await agentAuth(req);
    const id = (req.params as any).id;
    const body = z.object({ key: z.string(), status: z.enum(['pending', 'running', 'succeeded', 'warning', 'failed', 'skipped']), message: z.string().default(''), details: z.any().optional() }).parse(req.body);
    const mig = await one<any>('SELECT * FROM migrations WHERE id=$1 AND device_id=$2', [id, d.id]);
    if (!mig) throw new HttpError(404, 'Migration not found');
    await q(
      `UPDATE migration_steps SET status=$3, message=$4, details=COALESCE($5, details),
          started_at = CASE WHEN $3='running' THEN COALESCE(started_at, now()) ELSE COALESCE(started_at, now()) END,
          finished_at = CASE WHEN $3 IN ('succeeded','warning','failed','skipped') THEN now() ELSE NULL END
        WHERE migration_id=$1 AND key=$2`,
      [id, body.key, body.status, body.message, body.details === undefined ? null : JSON.stringify(body.details)],
    );
    const stepName = (await one<any>('SELECT name FROM migration_steps WHERE migration_id=$1 AND key=$2', [id, body.key]))?.name ?? body.key;
    if (body.status === 'running') {
      await q(`UPDATE migrations SET current_step=$2 WHERE id=$1`, [id, body.key]);
      await q(`UPDATE devices SET state_detail=$2 WHERE id=$1 AND state IN ('migrating','awaiting_logon')`, [d.id, stepName]);
    }
    return { ok: true };
  });

  app.post('/api/agent/migrations/:id/status', async (req) => {
    const d = await agentAuth(req);
    const id = (req.params as any).id;
    const body = z.object({
      status: z.enum(['running', 'awaiting_logon', 'succeeded', 'failed', 'rolled_back']),
      error: z.string().optional(),
      summary: z.any().optional(),
      commandId: z.string().optional(),
    }).parse(req.body);
    const mig = await one<any>('SELECT * FROM migrations WHERE id=$1 AND device_id=$2', [id, d.id]);
    if (!mig) throw new HttpError(404, 'Migration not found');
    const final = ['succeeded', 'failed', 'rolled_back'].includes(body.status);
    await tx(async (c) => {
      await c.query(
        `UPDATE migrations SET status=$2, error=COALESCE($3, error), summary=COALESCE($4, summary), finished_at=CASE WHEN $5 THEN now() ELSE NULL END WHERE id=$1`,
        [id, body.status, body.error ?? null, body.summary === undefined ? null : JSON.stringify(body.summary), final],
      );
      const deviceState = { running: 'migrating', awaiting_logon: 'awaiting_logon', succeeded: 'completed', failed: 'failed', rolled_back: 'rolled_back' }[body.status];
      const detail = {
        running: 'Migrating',
        awaiting_logon: 'Waiting for the user to sign in with their work account',
        succeeded: 'Migration completed and verified',
        failed: body.error ? `Failed: ${body.error}` : 'Failed',
        rolled_back: 'Rolled back to the original account',
      }[body.status];
      await c.query(`UPDATE devices SET state=$2, state_detail=$3 WHERE id=$1 AND state <> 'uninstalled'`, [d.id, deviceState, detail]);
      if (body.commandId) await c.query(`UPDATE commands SET status=$3, completed_at=now() WHERE id=$1 AND device_id=$2`, [body.commandId, d.id, body.status === 'failed' ? 'failed' : 'completed']);
      if (final) {
        await c.query(`UPDATE commands SET status='completed', completed_at=now() WHERE device_id=$1 AND type='start_migration' AND status='delivered' AND payload->>'migrationId'=$2`, [d.id, id]);
      }
    });
    return { ok: true };
  });

  app.post('/api/agent/logs', async (req) => {
    const d = await agentAuth(req);
    const body = z.object({
      migrationId: z.string().nullable().optional(),
      entries: z.array(z.object({ ts: z.string().optional(), level: z.string().default('info'), message: z.string() })).max(500),
    }).parse(req.body);
    for (const e of body.entries) {
      await q('INSERT INTO device_logs(device_id, migration_id, ts, level, message) VALUES ($1,$2,COALESCE($3::timestamptz, now()),$4,$5)',
        [d.id, body.migrationId ?? null, e.ts ?? null, e.level, e.message.slice(0, 4000)]);
    }
    return { ok: true };
  });

  app.post('/api/agent/recovery-admin', async (req) => {
    const d = await agentAuth(req);
    const body = z.object({ username: z.string(), password: z.string().nullable() }).parse(req.body);
    await q('UPDATE devices SET recovery_admin_user=$2, recovery_admin_secret=$3 WHERE id=$1',
      [d.id, body.password ? body.username : null, body.password ? encrypt(body.password) : null]);
    return { ok: true };
  });

  app.get('/api/agent/ppkg/:versionId', async (req, reply) => {
    const d = await agentAuth(req);
    const pv = await one<any>(
      `SELECT pv.ppkg_data, pv.ppkg_sha256, pv.ppkg_name FROM profile_versions pv JOIN profiles p ON p.id=pv.profile_id WHERE pv.id=$1 AND p.tenant_id=$2`,
      [(req.params as any).versionId, d.tenant_id],
    );
    if (!pv?.ppkg_data) throw new HttpError(404, 'Provisioning package not found');
    reply.header('x-sha256', pv.ppkg_sha256).type('application/octet-stream').send(pv.ppkg_data);
  });

  app.post('/api/agent/uninstalled', async (req) => {
    const d = await agentAuth(req);
    const body = z.object({ backupsKept: z.boolean().optional(), message: z.string().optional() }).parse(req.body ?? {});
    await tx(async (c) => {
      await c.query(`UPDATE devices SET state='uninstalled', state_detail=$2, uninstalled_at=now(), agent_key_hash=$3 WHERE id=$1`,
        [d.id, body.message || 'Agent removed', sha256(randomToken())]); // rotate key: the record is kept but can never authenticate again
      await c.query(`UPDATE commands SET status='completed', completed_at=now() WHERE device_id=$1 AND type='uninstall' AND status IN ('pending','delivered')`, [d.id]);
      await c.query(`INSERT INTO device_logs(device_id, level, message) VALUES ($1,'info',$2)`, [d.id, `Agent uninstalled${body.backupsKept ? ' (local safety backups were kept)' : ''}`]);
    });
    return { ok: true };
  });
}
