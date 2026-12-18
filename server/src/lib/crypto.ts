import crypto from 'node:crypto';

let warned = false;
function key(): Buffer {
  let secret = process.env.APP_SECRET;
  if (!secret) {
    if (!warned) {
      console.warn('[security] APP_SECRET is not set - using an insecure development key. Set APP_SECRET in production!');
      warned = true;
    }
    secret = 'dev-insecure-secret-change-me';
  }
  return crypto.createHash('sha256').update(secret).digest();
}

export function encrypt(plain: string): string {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decrypt(blob: string | null | undefined): string {
  if (!blob) return '';
  const [v, iv, tag, data] = blob.split(':');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

export const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Entra ID (Azure AD) user SID from object id.
 * Windows builds S-1-12-1-a-b-c-d from the 16 GUID bytes (in .NET Guid.ToByteArray order)
 * read as four little-endian uint32 values.
 */
export function entraSidFromObjectId(objectId: string): string {
  const hex = objectId.replace(/[{}-]/g, '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error('Invalid object id');
  const raw = Buffer.from(hex, 'hex'); // big-endian textual order
  const b = Buffer.alloc(16);
  // Data1 (4 bytes), Data2 (2), Data3 (2) are little-endian in ToByteArray; Data4 (8) as-is.
  b[0] = raw[3]; b[1] = raw[2]; b[2] = raw[1]; b[3] = raw[0];
  b[4] = raw[5]; b[5] = raw[4];
  b[6] = raw[7]; b[7] = raw[6];
  raw.copy(b, 8, 8, 16);
  const parts = [0, 4, 8, 12].map((o) => b.readUInt32LE(o));
  return `S-1-12-1-${parts.join('-')}`;
}
