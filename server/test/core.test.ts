import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entraSidFromObjectId, encrypt, decrypt } from '../src/lib/crypto.ts';
import { matchUser, parseMappingCsv } from '../src/lib/matching.ts';
import { defaultProfileConfig, profileConfigSchema } from '../src/lib/profileConfig.ts';

test('Entra SID matches the agent (shared vectors)', () => {
  assert.equal(entraSidFromObjectId('04030201-0605-0807-090a-0b0c0d0e0f10'), 'S-1-12-1-67305985-134678021-202050057-269422093');
  assert.equal(entraSidFromObjectId('3b9c7a2e-5d41-4c8a-9e3f-5f3d3c4d5e6f'), 'S-1-12-1-1000110638-1284136257-1029652382-1868451132');
});

test('secrets round-trip and are not plaintext', () => {
  const blob = encrypt('super-secret');
  assert.ok(!blob.includes('super-secret'));
  assert.equal(decrypt(blob), 'super-secret');
});

const users = [
  { object_id: '1', upn: 'john.smith@contoso.com', display_name: 'John Smith', mail: 'john.smith@contoso.com', given_name: 'John', surname: 'Smith', sam_name: 'jsmith', enabled: true },
  { object_id: '2', upn: 'mary.jones@contoso.com', display_name: 'Mary Jones', mail: 'mary.jones@contoso.com', given_name: 'Mary', surname: 'Jones', sam_name: '', enabled: true },
  { object_id: '3', upn: 'john.doe@contoso.com', display_name: 'John Doe', mail: '', given_name: 'John', surname: 'Doe', sam_name: '', enabled: true },
];

test('auto-match prefers exact account names', () => {
  assert.equal(matchUser('CONTOSO\\jsmith', '', users)?.object_id, '1');
  assert.equal(matchUser('PC01\\mary.jones', '', users)?.object_id, '2');
  assert.equal(matchUser('mjones', '', users)?.object_id, '2');
  assert.equal(matchUser('PC01\\Owner', 'Mary Jones', users)?.object_id, '2');
});

test('auto-match never guesses when ambiguous', () => {
  assert.equal(matchUser('PC01\\john', '', users), null); // two Johns
  assert.equal(matchUser('PC01\\nobody', '', users), null);
});

test('CSV parsing accepts header, quotes and semicolons', () => {
  const rows = parseMappingCsv('hostname,source_username,target_upn\n"PC1","CONTOSO\\\\jsmith","john.smith@contoso.com"\nPC2;mjones;mary.jones@contoso.com\n\n# comment');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].hostname, 'PC2');
  assert.equal(rows[1].upn, 'mary.jones@contoso.com');
});

test('profile config defaults are safe', () => {
  const c = defaultProfileConfig();
  assert.equal(c.mode, 'in_place');
  assert.equal(c.safety.blockOnEfs, true);
  assert.equal(c.safety.createRecoveryAdmin, true);
  assert.equal(c.browsers.edge.bookmarks, true);
  // partial configs are completed with defaults
  const p = profileConfigSchema.parse({ mode: 'copy', browsers: { chrome: { enabled: false } } });
  assert.equal(p.browsers.chrome.enabled, false);
  assert.equal(p.browsers.chrome.bookmarks, true);
  assert.equal(p.browsers.edge.enabled, true);
});
