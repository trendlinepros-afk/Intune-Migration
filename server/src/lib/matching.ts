export interface EntraUserLite {
  object_id: string;
  upn: string;
  display_name: string;
  mail: string;
  given_name: string;
  surname: string;
  sam_name: string;
  enabled: boolean;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

/**
 * Find the Entra user that a local/domain account belongs to. Only returns a match when exactly one
 * candidate fits the strongest rule that produced any candidate - an ambiguous match is never guessed.
 */
export function matchUser(sourceUsername: string, fullName: string, users: EntraUserLite[]): EntraUserLite | null {
  const bare = sourceUsername.includes('\\') ? sourceUsername.split('\\').pop()! : sourceUsername.split('@')[0];
  const u = norm(bare);
  const fn = norm(fullName || '');
  const active = users.filter((x) => x.enabled);
  const localPart = (s: string) => norm((s || '').split('@')[0]);

  const rules: ((x: EntraUserLite) => boolean)[] = [
    (x) => !!x.sam_name && norm(x.sam_name) === u,
    (x) => localPart(x.upn) === u,
    (x) => !!x.mail && localPart(x.mail) === u,
    (x) => !!fn && norm(x.display_name) === fn,
    (x) => !!fn && norm(`${x.given_name}${x.surname}`) === fn,
    (x) => !!x.given_name && !!x.surname && (norm(x.given_name[0] + x.surname) === u || norm(x.given_name + x.surname[0]) === u || norm(x.given_name + x.surname) === u),
    (x) => !!x.given_name && norm(x.given_name) === u,
  ];
  if (!u) return null;
  for (const rule of rules) {
    const hits = active.filter(rule);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null; // ambiguous - require a human
  }
  return null;
}

/** Parse a simple CSV: hostname,source_username,target_upn (header optional). */
export function parseMappingCsv(text: string): { hostname: string; source: string; upn: string }[] {
  const out: { hostname: string; source: string; upn: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const cols = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (cols.length < 3) continue;
    if (/hostname|computer|device/i.test(cols[0]) && /upn|target|email/i.test(cols[2])) continue;
    out.push({ hostname: cols[0], source: cols[1], upn: cols[2] });
  }
  return out;
}
