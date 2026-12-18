import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q, tx } from '../lib/db.js';
import { HttpError, requireTenant, requireUser } from '../lib/auth.js';
import { sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { catalog, defaultProfileConfig, migrationSteps, profileConfigSchema } from '../lib/profileConfig.js';
import { installerScript, oneLiner, publicBaseUrl } from '../lib/installer.js';

const MAX_PPKG = 25 * 1024 * 1024;

const versionCols = `pv.id, pv.profile_id, pv.version, pv.config, pv.notes, pv.ppkg_name, pv.ppkg_sha256, pv.ppkg_size, pv.created_at,
  (SELECT username FROM users WHERE id=pv.created_by) AS created_by_name,
  (SELECT count(*)::int FROM devices d WHERE d.profile_version_id=pv.id) AS device_count`;

function versionOut(v: any) {
  return {
    id: v.id, profileId: v.profile_id, version: v.version, config: v.config, notes: v.notes,
    ppkg: v.ppkg_sha256 ? { name: v.ppkg_name, sha256: v.ppkg_sha256, size: v.ppkg_size } : null,
    createdAt: v.created_at, createdBy: v.created_by_name, deviceCount: v.device_count,
  };
}

async function loadProfile(id: string) {
  const p = await one<any>('SELECT * FROM profiles WHERE id=$1', [id]);
  if (!p) throw new HttpError(404, 'Profile not found');
  return p;
}

function decodePpkg(b64: string, name: string) {
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new HttpError(400, 'Provisioning package is empty');
  if (buf.length > MAX_PPKG) throw new HttpError(400, 'Provisioning package is larger than 25 MB');
  if (!/\.ppkg$/i.test(name)) throw new HttpError(400, 'File must be a .ppkg provisioning package');
  return { buf, sha: sha256(buf) };
}

export default async function profileRoutes(app: FastifyInstance) {
  app.get('/api/meta/catalog', async (req) => {
    requireUser(req);
    return { catalog, defaults: defaultProfileConfig(), steps: migrationSteps.map(([key, name]) => ({ key, name })) };
  });

  app.get('/api/tenants/:id/profiles', async (req) => {
    const tid = (req.params as any).id;
    requireTenant(req, tid);
    const profiles = await q<any>('SELECT * FROM profiles WHERE tenant_id=$1 ORDER BY archived, created_at', [tid]);
    const versions = await q<any>(`SELECT ${versionCols} FROM profile_versions pv JOIN profiles p ON p.id=pv.profile_id WHERE p.tenant_id=$1 ORDER BY pv.version DESC`, [tid]);
    return profiles.map((p) => ({
      id: p.id, name: p.name, description: p.description, archived: p.archived, createdAt: p.created_at,
      versions: versions.filter((v) => v.profile_id === p.id).map(versionOut),
    }));
  });

  const createBody = z.object({
    name: z.string().min(1),
    description: z.string().default(''),
    config: z.any().optional(),
    notes: z.string().default(''),
    ppkg: z.object({ name: z.string(), data: z.string() }).optional(),
    cloneFromVersionId: z.string().uuid().optional(),
  });

  app.post('/api/tenants/:id/profiles', async (req) => {
    const tid = (req.params as any).id;
    const u = requireTenant(req, tid, 'admin');
    const body = createBody.parse(req.body);
    let config = profileConfigSchema.parse(body.config ?? defaultProfileConfig());
    let ppkg: { name: string; sha: string; size: number; buf: Buffer | null } | null = null;
    if (body.cloneFromVersionId) {
      const src = await one<any>(`SELECT pv.* FROM profile_versions pv JOIN profiles p ON p.id=pv.profile_id WHERE pv.id=$1 AND p.tenant_id=$2`, [body.cloneFromVersionId, tid]);
      if (!src) throw new HttpError(404, 'Source version not found');
      if (!body.config) config = profileConfigSchema.parse(src.config);
      if (src.ppkg_data) ppkg = { name: src.ppkg_name, sha: src.ppkg_sha256, size: src.ppkg_size, buf: src.ppkg_data };
    }
    if (body.ppkg) { const d = decodePpkg(body.ppkg.data, body.ppkg.name); ppkg = { name: body.ppkg.name, sha: d.sha, size: d.buf.length, buf: d.buf }; }
    const id = await tx(async (c) => {
      const p = await c.query('INSERT INTO profiles(tenant_id, name, description) VALUES ($1,$2,$3) RETURNING id', [tid, body.name.trim(), body.description]);
      await c.query(
        `INSERT INTO profile_versions(profile_id, version, config, notes, ppkg_name, ppkg_sha256, ppkg_size, ppkg_data, created_by) VALUES ($1,1,$2,$3,$4,$5,$6,$7,$8)`,
        [p.rows[0].id, JSON.stringify(config), body.notes || 'Initial version', ppkg?.name ?? null, ppkg?.sha ?? null, ppkg?.size ?? null, ppkg?.buf ?? null, u.id],
      );
      return p.rows[0].id as string;
    });
    await audit(req, 'profile.created', { tenantId: tid, target: body.name, details: { cloneFrom: body.cloneFromVersionId } });
    return { id };
  });

  app.patch('/api/profiles/:pid', async (req) => {
    const p = await loadProfile((req.params as any).pid);
    requireTenant(req, p.tenant_id, 'admin');
    const body = z.object({ name: z.string().min(1).optional(), description: z.string().optional(), archived: z.boolean().optional() }).parse(req.body);
    await q('UPDATE profiles SET name=COALESCE($2,name), description=COALESCE($3,description), archived=COALESCE($4,archived) WHERE id=$1',
      [p.id, body.name ?? null, body.description ?? null, body.archived ?? null]);
    await audit(req, 'profile.updated', { tenantId: p.tenant_id, target: p.name, details: body });
    return { ok: true };
  });

  /** Versions are immutable: saving a profile always creates a new version so past migrations keep an exact record. */
  app.post('/api/profiles/:pid/versions', async (req) => {
    const p = await loadProfile((req.params as any).pid);
    const u = requireTenant(req, p.tenant_id, 'admin');
    const body = z.object({
      config: z.any(),
      notes: z.string().default(''),
      ppkg: z.object({ name: z.string(), data: z.string() }).optional(),
      keepPpkg: z.boolean().default(true),
    }).parse(req.body);
    const config = profileConfigSchema.parse(body.config);
    const latest = await one<any>('SELECT * FROM profile_versions WHERE profile_id=$1 ORDER BY version DESC LIMIT 1', [p.id]);
    let ppkg: any = null;
    if (body.ppkg) { const d = decodePpkg(body.ppkg.data, body.ppkg.name); ppkg = { name: body.ppkg.name, sha: d.sha, size: d.buf.length, buf: d.buf }; }
    else if (body.keepPpkg && latest?.ppkg_data) ppkg = { name: latest.ppkg_name, sha: latest.ppkg_sha256, size: latest.ppkg_size, buf: latest.ppkg_data };
    const v = (latest?.version ?? 0) + 1;
    const r = await one<any>(
      `INSERT INTO profile_versions(profile_id, version, config, notes, ppkg_name, ppkg_sha256, ppkg_size, ppkg_data, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [p.id, v, JSON.stringify(config), body.notes, ppkg?.name ?? null, ppkg?.sha ?? null, ppkg?.size ?? null, ppkg?.buf ?? null, u.id],
    );
    await audit(req, 'profile.version_created', { tenantId: p.tenant_id, target: `${p.name} v${v}`, details: { notes: body.notes, ppkgChanged: !!body.ppkg } });
    return { id: r.id, version: v };
  });

  app.get('/api/profile-versions/:vid', async (req) => {
    const v = await one<any>(`SELECT ${versionCols}, p.tenant_id, p.name AS profile_name FROM profile_versions pv JOIN profiles p ON p.id=pv.profile_id WHERE pv.id=$1`, [(req.params as any).vid]);
    if (!v) throw new HttpError(404, 'Version not found');
    requireTenant(req, v.tenant_id);
    return { ...versionOut(v), profileName: v.profile_name, tenantId: v.tenant_id };
  });

  /** Move devices that were installed with an older version onto the latest version of the profile. */
  app.post('/api/profiles/:pid/assign-latest', async (req) => {
    const p = await loadProfile((req.params as any).pid);
    requireTenant(req, p.tenant_id, 'tech');
    const latest = await one<any>('SELECT id, version FROM profile_versions WHERE profile_id=$1 ORDER BY version DESC LIMIT 1', [p.id]);
    const r = await q(
      `UPDATE devices SET profile_version_id=$2 WHERE profile_version_id IN (SELECT id FROM profile_versions WHERE profile_id=$1)
         AND state IN ('registered','ready','not_ready','failed','rolled_back') RETURNING id`, [p.id, latest.id]);
    await audit(req, 'profile.assign_latest', { tenantId: p.tenant_id, target: `${p.name} v${latest.version}`, details: { devices: r.length } });
    return { updated: r.length };
  });

  app.get('/api/profiles/:pid/script', async (req) => {
    const p = await loadProfile((req.params as any).pid);
    requireTenant(req, p.tenant_id, 'tech');
    const t = await one<any>('SELECT * FROM tenants WHERE id=$1', [p.tenant_id]);
    const base = publicBaseUrl(req.headers.host, (req.headers['x-forwarded-proto'] as string) || req.protocol);
    await audit(req, 'profile.script_viewed', { tenantId: p.tenant_id, target: p.name });
    return {
      oneLiner: oneLiner(base, t.enrollment_token, p.id),
      script: installerScript({ base, token: t.enrollment_token, profileId: p.id, tenantName: t.name, profileName: p.name }),
      fileName: `Install-MigrationAgent-${t.name.replace(/[^a-z0-9]+/gi, '-')}-${p.name.replace(/[^a-z0-9]+/gi, '-')}.ps1`,
    };
  });
}
