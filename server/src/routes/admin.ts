import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { one, q, tx } from '../lib/db.js';
import { HttpError, requireGlobalAdmin, requireUser, isGlobal } from '../lib/auth.js';
import { sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';

const versionRe = /^\d+\.\d+\.\d+(\.\d+)?$/;

/** Register the agent build shipped inside the Docker image (built from /agent) and make it current if it is newer. */
export async function registerBundledAgent() {
  const dir = process.env.AGENT_BUNDLE_DIR || path.resolve(process.cwd(), 'agent-dist');
  const verFile = path.join(dir, 'version.txt');
  if (!fs.existsSync(verFile)) {
    console.log(`[agent] no bundled agent found in ${dir}`);
    return;
  }
  const version = fs.readFileSync(verFile, 'utf8').trim();
  const zip = path.join(dir, 'MigrationAgent.zip');
  if (!versionRe.test(version) || !fs.existsSync(zip)) return;
  const exists = await one('SELECT 1 FROM agent_releases WHERE version=$1', [version]);
  if (exists) return;
  const data = fs.readFileSync(zip);
  await tx(async (c) => {
    const cur = (await c.query('SELECT version FROM agent_releases WHERE is_current')).rows[0];
    const makeCurrent = !cur || compareVersions(version, cur.version) > 0;
    if (makeCurrent) await c.query('UPDATE agent_releases SET is_current=false');
    await c.query(`INSERT INTO agent_releases(version, sha256, size, data, notes, is_current, source) VALUES ($1,$2,$3,$4,$5,$6,'bundled')`,
      [version, sha256(data), data.length, data, 'Bundled with server deployment', makeCurrent]);
  });
  console.log(`[agent] registered bundled agent ${version}`);
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export default async function adminRoutes(app: FastifyInstance) {
  app.get('/api/agent-releases', async (req) => {
    requireUser(req);
    const rows = await q<any>(`SELECT version, sha256, size, notes, is_current, source, created_at,
      (SELECT count(*)::int FROM devices d WHERE d.agent_version = r.version AND d.state <> 'uninstalled') AS devices
      FROM agent_releases r ORDER BY created_at DESC`);
    return rows.sort((a, b) => compareVersions(b.version, a.version)).map((r) => ({
      version: r.version, sha256: r.sha256, size: r.size, notes: r.notes, isCurrent: r.is_current, source: r.source, createdAt: r.created_at, devices: r.devices,
    }));
  });

  app.post('/api/agent-releases', async (req) => {
    requireGlobalAdmin(req);
    const body = z.object({ version: z.string().regex(versionRe, 'Version must look like 1.2.3'), notes: z.string().default(''), data: z.string(), makeCurrent: z.boolean().default(true) }).parse(req.body);
    const buf = Buffer.from(body.data, 'base64');
    if (buf.length < 1000 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new HttpError(400, 'Upload must be the agent .zip package');
    if (await one('SELECT 1 FROM agent_releases WHERE version=$1', [body.version])) throw new HttpError(409, 'That version already exists');
    await tx(async (c) => {
      if (body.makeCurrent) await c.query('UPDATE agent_releases SET is_current=false');
      await c.query(`INSERT INTO agent_releases(version, sha256, size, data, notes, is_current, source) VALUES ($1,$2,$3,$4,$5,$6,'upload')`,
        [body.version, sha256(buf), buf.length, buf, body.notes, body.makeCurrent]);
    });
    await audit(req, 'agent_release.uploaded', { target: body.version, details: { makeCurrent: body.makeCurrent } });
    return { ok: true };
  });

  app.post('/api/agent-releases/:version/current', async (req) => {
    requireGlobalAdmin(req);
    const v = (req.params as any).version;
    if (!(await one('SELECT 1 FROM agent_releases WHERE version=$1', [v]))) throw new HttpError(404, 'Release not found');
    await tx(async (c) => {
      await c.query('UPDATE agent_releases SET is_current=false');
      await c.query('UPDATE agent_releases SET is_current=true WHERE version=$1', [v]);
    });
    await audit(req, 'agent_release.made_current', { target: v });
    return { ok: true };
  });

  app.get('/api/audit', async (req) => {
    const u = requireUser(req);
    const { tenantId, limit, before } = req.query as any;
    const lim = Math.min(Number(limit) || 100, 500);
    const params: unknown[] = [];
    const where: string[] = [];
    if (!isGlobal(u)) {
      params.push([...u.access.keys()]);
      where.push(`a.tenant_id = ANY($${params.length}::uuid[])`);
    }
    if (tenantId) { params.push(tenantId); where.push(`a.tenant_id = $${params.length}`); }
    if (before) { params.push(Number(before)); where.push(`a.id < $${params.length}`); }
    params.push(lim);
    return q(
      `SELECT a.id, a.ts, a.username, a.action, a.target, a.details, a.tenant_id, t.name AS tenant_name
         FROM audit_log a LEFT JOIN tenants t ON t.id=a.tenant_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY a.id DESC LIMIT $${params.length}`, params);
  });
}
