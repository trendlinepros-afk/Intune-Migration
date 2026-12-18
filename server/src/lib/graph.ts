import { decrypt } from './crypto.js';
import { q, tx } from './db.js';

/** Minimal Microsoft Graph client (client-credentials) used to look up the client's Entra ID users. */

async function getToken(tenantId: string, clientId: string, secret: string): Promise<string> {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: secret,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });
  const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description?.split('\r\n')[0] || `Token request failed (${r.status})`);
  return j.access_token;
}

export interface GraphTenant {
  entra_tenant_id: string;
  graph_client_id: string;
  graph_client_secret: string;
}

export async function testGraph(t: GraphTenant): Promise<{ ok: boolean; message: string }> {
  try {
    const token = await getToken(t.entra_tenant_id, t.graph_client_id, decrypt(t.graph_client_secret));
    const r = await fetch('https://graph.microsoft.com/v1.0/organization?$select=displayName,verifiedDomains', { headers: { authorization: `Bearer ${token}` } });
    const j: any = await r.json();
    if (!r.ok) return { ok: false, message: j.error?.message || `Graph returned ${r.status}` };
    const org = j.value?.[0];
    return { ok: true, message: `Connected to ${org?.displayName ?? 'tenant'}` };
  } catch (e: any) {
    return { ok: false, message: e.message };
  }
}

export async function syncEntraUsers(tenantDbId: string, t: GraphTenant): Promise<number> {
  const token = await getToken(t.entra_tenant_id, t.graph_client_id, decrypt(t.graph_client_secret));
  let url: string | null =
    'https://graph.microsoft.com/v1.0/users?$top=999&$select=id,userPrincipalName,displayName,mail,givenName,surname,accountEnabled,onPremisesSamAccountName';
  const users: any[] = [];
  while (url) {
    const r: Response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    const j: any = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `Graph returned ${r.status}`);
    users.push(...j.value);
    url = j['@odata.nextLink'] ?? null;
  }
  await tx(async (c) => {
    await c.query(`DELETE FROM entra_users WHERE tenant_id=$1 AND source='graph'`, [tenantDbId]);
    for (const u of users) {
      await c.query(
        `INSERT INTO entra_users(tenant_id, object_id, upn, display_name, mail, given_name, surname, sam_name, enabled, source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'graph')
         ON CONFLICT (tenant_id, object_id) DO UPDATE SET upn=EXCLUDED.upn, display_name=EXCLUDED.display_name, mail=EXCLUDED.mail,
           given_name=EXCLUDED.given_name, surname=EXCLUDED.surname, sam_name=EXCLUDED.sam_name, enabled=EXCLUDED.enabled, source='graph'`,
        [tenantDbId, u.id, u.userPrincipalName, u.displayName ?? '', u.mail ?? '', u.givenName ?? '', u.surname ?? '', u.onPremisesSamAccountName ?? '', u.accountEnabled !== false],
      );
    }
    await c.query('UPDATE tenants SET entra_synced_at=now() WHERE id=$1', [tenantDbId]);
  });
  return users.length;
}

export async function listEntraUsers(tenantId: string) {
  return q('SELECT object_id, upn, display_name, mail, given_name, surname, sam_name, enabled, source FROM entra_users WHERE tenant_id=$1 ORDER BY display_name', [tenantId]);
}
