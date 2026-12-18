import { HttpError } from './auth.js';
import { one, q, tx } from './db.js';
import { migrationSteps, profileConfigSchema } from './profileConfig.js';
import { entraSidFromObjectId } from './crypto.js';

export type CommandType = 'readiness_check' | 'start_migration' | 'rollback' | 'cancel' | 'uninstall';

const ACTIVE_STATES = ['queued', 'migrating', 'awaiting_logon', 'uninstalling'];

export interface ActionResult { deviceId: string; hostname: string; ok: boolean; message: string }

async function profileFor(deviceId: string) {
  return one<any>(
    `SELECT pv.id, pv.version, pv.config, pv.ppkg_sha256, pv.ppkg_name, pv.ppkg_size, p.name AS profile_name, p.id AS profile_id
       FROM devices d JOIN profile_versions pv ON pv.id = d.profile_version_id JOIN profiles p ON p.id = pv.profile_id
      WHERE d.id = $1`,
    [deviceId],
  );
}

export async function mappingsFor(deviceId: string) {
  const rows = await q<any>('SELECT * FROM user_mappings WHERE device_id=$1 ORDER BY source_username', [deviceId]);
  return rows.map((m) => ({
    sourceSid: m.source_sid,
    sourceUsername: m.source_username,
    sourcePath: m.source_path,
    targetUpn: m.target_upn,
    targetObjectId: m.target_object_id,
    targetSid: m.target_sid || (m.target_object_id ? entraSidFromObjectId(m.target_object_id) : ''),
    enabled: m.enabled,
  }));
}

/** Create a command for one device, enforcing safety rules. Throws HttpError with a readable reason. */
export async function issueCommand(deviceId: string, type: CommandType, userId: string | null): Promise<string> {
  const d = await one<any>('SELECT * FROM devices WHERE id=$1', [deviceId]);
  if (!d) throw new HttpError(404, 'Device not found');
  if (d.state === 'uninstalled') throw new HttpError(409, 'Agent has been uninstalled');

  const pending = await one<any>(`SELECT id, type FROM commands WHERE device_id=$1 AND status IN ('pending','delivered') AND type=$2`, [deviceId, type]);
  if (pending && type !== 'cancel') throw new HttpError(409, `A ${type.replace('_', ' ')} is already pending`);

  if (type === 'readiness_check') {
    if (['migrating', 'queued', 'uninstalling'].includes(d.state)) throw new HttpError(409, 'Device is busy');
    const pv = await profileFor(deviceId);
    const payload = { profile: pv ? profileConfigSchema.parse(pv.config) : null, profileVersionId: pv?.id ?? null, hasPpkg: !!pv?.ppkg_sha256, mappings: await mappingsFor(deviceId) };
    const c = await one<{ id: string }>(`INSERT INTO commands(device_id, type, payload, created_by) VALUES ($1,'readiness_check',$2,$3) RETURNING id`, [deviceId, payload, userId]);
    return c!.id;
  }

  if (type === 'start_migration') {
    if (ACTIVE_STATES.includes(d.state)) throw new HttpError(409, 'A migration is already in progress');
    if (!['ready', 'failed', 'rolled_back', 'completed'].includes(d.state)) throw new HttpError(409, 'Run a readiness check first - the device must be marked Ready');
    if (d.state === 'completed') throw new HttpError(409, 'Device already migrated. Roll back first if you need to run it again.');
    const pv = await profileFor(deviceId);
    if (!pv) throw new HttpError(409, 'No migration profile assigned to this device');
    if (!pv.ppkg_sha256) throw new HttpError(409, `Profile "${pv.profile_name}" v${pv.version} has no provisioning package (.ppkg) uploaded`);
    const mappings = (await mappingsFor(deviceId)).filter((m) => m.enabled);
    if (!mappings.length) throw new HttpError(409, 'No user accounts are selected for migration on this device');
    const missing = mappings.filter((m) => !m.targetUpn || !m.targetSid);
    if (missing.length) throw new HttpError(409, `Choose a new work account for: ${missing.map((m) => m.sourceUsername).join(', ')}`);
    const dupes = new Set<string>();
    for (const m of mappings) {
      if (dupes.has(m.targetSid)) throw new HttpError(409, `Two local accounts are mapped to the same work account (${m.targetUpn})`);
      dupes.add(m.targetSid);
    }
    const readiness = d.readiness as any;
    if (!readiness?.ready) throw new HttpError(409, 'Latest readiness check did not pass');
    if (d.readiness_at && Date.now() - new Date(d.readiness_at).getTime() > 24 * 3600 * 1000) {
      throw new HttpError(409, 'Readiness check is more than 24 hours old - run it again');
    }

    const config = profileConfigSchema.parse(pv.config);
    return tx(async (c) => {
      // Claim the device first: two concurrent requests (double click, overlapping bulk actions) must not both queue a migration.
      const claimed = await c.query(`UPDATE devices SET state='queued', state_detail='Waiting for agent to pick up the migration' WHERE id=$1 AND state=$2`, [deviceId, d.state]);
      if (!claimed.rowCount) throw new HttpError(409, 'The device state changed while starting the migration - refresh and try again');
      const mig = await c.query(
        `INSERT INTO migrations(device_id, profile_version_id, status, mappings, started_by) VALUES ($1,$2,'queued',$3,$4) RETURNING id`,
        [deviceId, pv.id, JSON.stringify(mappings), userId],
      );
      const migrationId = mig.rows[0].id;
      let i = 0;
      for (const [key, name] of migrationSteps) {
        await c.query('INSERT INTO migration_steps(migration_id, key, name, ord) VALUES ($1,$2,$3,$4)', [migrationId, key, name, i++]);
      }
      const t = (await c.query('SELECT name, branding_name, branding_color, support_text FROM tenants WHERE id=$1', [d.tenant_id])).rows[0];
      const payload = {
        migrationId,
        branding: { name: t.branding_name || t.name, color: t.branding_color, supportText: t.support_text },
        profileVersionId: pv.id,
        profileName: `${pv.profile_name} v${pv.version}`,
        profile: config,
        mappings,
        ppkg: { name: pv.ppkg_name, sha256: pv.ppkg_sha256, size: pv.ppkg_size },
      };
      const cmd = await c.query(`INSERT INTO commands(device_id, type, payload, created_by) VALUES ($1,'start_migration',$2,$3) RETURNING id`, [deviceId, payload, userId]);
      return cmd.rows[0].id as string;
    });
  }

  if (type === 'rollback') {
    if (!['failed', 'completed', 'awaiting_logon'].includes(d.state)) throw new HttpError(409, 'Rollback is only available after a migration has run');
    const mig = await one<any>('SELECT id FROM migrations WHERE device_id=$1 ORDER BY created_at DESC LIMIT 1', [deviceId]);
    if (!mig) throw new HttpError(409, 'No migration to roll back');
    const c = await one<{ id: string }>(`INSERT INTO commands(device_id, type, payload, created_by) VALUES ($1,'rollback',$2,$3) RETURNING id`, [deviceId, { migrationId: mig.id }, userId]);
    return c!.id;
  }

  if (type === 'cancel') {
    // Only a queued migration that the agent has not started yet can be cancelled from the portal.
    if (d.state !== 'queued') throw new HttpError(409, 'Only a queued migration can be cancelled. Running migrations stop themselves safely on failure.');
    return tx(async (c) => {
      const r = await c.query(`UPDATE commands SET status='cancelled', completed_at=now() WHERE device_id=$1 AND type='start_migration' AND status='pending' RETURNING payload`, [deviceId]);
      if (!r.rowCount) throw new HttpError(409, 'The agent already picked this migration up');
      await c.query(`UPDATE migrations SET status='cancelled', finished_at=now() WHERE id=$1`, [r.rows[0].payload.migrationId]);
      await c.query(`UPDATE devices SET state='ready', state_detail='Migration cancelled before it started' WHERE id=$1`, [deviceId]);
      return r.rows[0].payload.migrationId as string;
    });
  }

  if (type === 'uninstall') {
    if (['migrating', 'queued'].includes(d.state)) throw new HttpError(409, 'Cannot uninstall while a migration is running');
    if (d.state === 'awaiting_logon') throw new HttpError(409, 'Migration is waiting for the user to sign in - uninstalling now would skip the import and verification steps');
    return tx(async (c) => {
      const r = await c.query(`INSERT INTO commands(device_id, type, payload, created_by) VALUES ($1,'uninstall','{}',$2) RETURNING id`, [deviceId, userId]);
      await c.query(`UPDATE devices SET state='uninstalling', state_detail='Waiting for agent to remove itself' WHERE id=$1`, [deviceId]);
      return r.rows[0].id as string;
    });
  }
  throw new HttpError(400, 'Unknown action');
}

export async function bulkAction(deviceIds: string[], type: CommandType, userId: string | null): Promise<ActionResult[]> {
  const out: ActionResult[] = [];
  for (const id of deviceIds) {
    const d = await one<any>('SELECT hostname FROM devices WHERE id=$1', [id]);
    try {
      await issueCommand(id, type, userId);
      out.push({ deviceId: id, hostname: d?.hostname ?? id, ok: true, message: type === 'cancel' ? 'Cancelled' : 'Sent to the agent' });
    } catch (e: any) {
      out.push({ deviceId: id, hostname: d?.hostname ?? id, ok: false, message: e.message });
    }
  }
  return out;
}
