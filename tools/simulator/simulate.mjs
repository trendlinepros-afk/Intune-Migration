#!/usr/bin/env node
// Demo / end-to-end exerciser. It creates tenants, profiles and Entra users
// through the portal API, then plays the part of Windows agents via the real
// agent API: registration, inventory, readiness, migrations (succeeded, failed
// and rolled back, in progress, waiting for sign-in) and uninstall.
//
// It is for a local or staging portal only, never production.
//   node tools/simulator/simulate.mjs --url http://localhost:3000 --user admin --password 'Demo-Password-1'
import { randomUUID, randomBytes } from 'node:crypto';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
  return acc;
}, []));
const BASE = (args.url || process.env.PORTAL_URL || 'http://localhost:3000').replace(/\/$/, '');
const USER = args.user || 'admin';
const PASS = args.password || 'Demo-Password-1';

let cookie = '';
async function portal(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), cookie },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return data;
}

function agent(dev) {
  return async (method, path, body) => {
    const res = await fetch(BASE + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Agent ${dev.deviceId}:${dev.agentKey}` },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`[agent ${dev.hostname}] ${method} ${path} -> ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}

const STEPS = ['precheck', 'notify_user', 'recovery_admin', 'backup_registry', 'export_user_data', 'inventory_files', 'full_backup',
  'leave_source', 'join_entra', 'restart', 'reassign_profile', 'prepare_logon', 'await_logon', 'post_logon', 'verify', 'cleanup'];
const STEP_MSG = {
  precheck: 'All safety checks passed',
  notify_user: 'User notified, started after 5-minute countdown',
  recovery_admin: 'MigrationRecovery account created; password stored in portal',
  backup_registry: 'ProfileList keys and user hives backed up',
  export_user_data: 'Exported bookmarks from Edge (2 profiles), Chrome (1 profile)',
  inventory_files: 'Counted 48,213 files (31.4 GB) for verification',
  full_backup: 'Full copy written to C:\\MigrationBackup',
  leave_source: 'Left domain',
  join_entra: 'Joined Entra ID and enrolled in Intune',
  restart: 'Restarted',
  reassign_profile: 'Profile reassigned to new account (files untouched)',
  prepare_logon: 'Sign-in screen set to new account',
  await_logon: 'User signed in',
  post_logon: 'Imported 214 bookmarks, mapped 2 drives, 1 printer',
  verify: 'Verified: 48,213 of 48,213 files present, Intune enrolled',
  cleanup: 'Removed provisioning package and recovery account',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const guid = () => randomUUID();
const mkHw = (hostname, joinType, domainName, i) => ({
  machineGuid: guid(),
  hostname,
  serial: 'PF' + randomBytes(4).toString('hex').toUpperCase(),
  manufacturer: i % 3 === 0 ? 'Dell Inc.' : i % 3 === 1 ? 'LENOVO' : 'HP',
  model: i % 3 === 0 ? 'Latitude 5440' : i % 3 === 1 ? 'ThinkPad T14 Gen 4' : 'EliteBook 840 G10',
  osName: i % 4 === 0 ? 'Windows 10 Pro' : 'Windows 11 Pro',
  osBuild: i % 4 === 0 ? '19045.5371' : '26100.2605',
  joinType,
  domainName,
  agentVersion: '1.0.0',
});

const TENANTS = [
  {
    name: 'Contoso Dental Group', domain: 'contosodental.com', scenario: 'domain_to_entra', join: 'domain', netbios: 'CONTOSO',
    people: [['Sarah', 'Mitchell'], ['James', 'Okafor'], ['Priya', 'Raman'], ['Tom', 'Becker'], ['Lena', 'Novak'], ['Diego', 'Alvarez'], ['Grace', 'Lee'], ['Marcus', 'Hill']],
    devices: 8,
  },
  {
    name: 'Northwind Legal LLP', domain: 'northwindlegal.com', scenario: 'local_to_entra', join: 'workgroup', netbios: '',
    people: [['Anna', 'Schmidt'], ['Robert', 'Chen'], ['Fatima', 'Haddad'], ['Kevin', 'Walsh']],
    devices: 4,
  },
  {
    name: 'Fabrikam Logistics', domain: 'fabrikam.co', scenario: 'entra_to_entra', join: 'entra', netbios: '',
    people: [['Olivia', 'Brown'], ['Noah', 'Wilson'], ['Emma', 'Taylor']],
    devices: 3,
  },
];

async function ensureLogin() {
  const st = await portal('GET', '/api/setup/status');
  if (st.needsSetup) await portal('POST', '/api/setup', { username: USER, displayName: 'MSP Admin', password: PASS });
  else await portal('POST', '/api/auth/login', { username: USER, password: PASS });
}

async function heartbeat(dev, busy = false) {
  return agent(dev)('POST', '/api/agent/heartbeat', { agentVersion: '1.0.0', hostname: dev.hostname, busy });
}

async function runMigration(dev, outcome) {
  const call = agent(dev);
  const hb = await heartbeat(dev, false);
  const cmd = hb.commands.find((c) => c.type === 'start_migration');
  if (!cmd) { console.log(`  ${dev.hostname}: no start command`); return; }
  await call('POST', `/api/agent/commands/${cmd.id}/result`, { status: 'acknowledged' });
  const mid = cmd.payload.migrationId;
  const stopAt = { completed: STEPS.length, failed: STEPS.indexOf('join_entra'), running: STEPS.indexOf('join_entra'), awaiting: STEPS.indexOf('await_logon') }[outcome];
  const logs = [];
  for (let i = 0; i < stopAt; i++) {
    const key = STEPS[i];
    await call('POST', `/api/agent/migrations/${mid}/step`, { key, status: 'running', message: '' });
    let status = 'succeeded';
    let message = STEP_MSG[key];
    if (key === 'full_backup' && dev.index % 2 === 1) { status = 'skipped'; message = 'Skipped: not enough free space for a full copy (profile is reassigned in place, files never move)'; }
    if (key === 'leave_source' && dev.scenario === 'local_to_entra') { status = 'skipped'; message = 'Computer was not joined to a domain'; }
    if (key === 'leave_source' && dev.scenario === 'entra_to_entra') message = 'Left previous Entra tenant and removed old MDM enrollment';
    if (key === 'post_logon' && dev.index === 0) { status = 'warning'; message = 'Imported bookmarks; printer \\\\fs01\\HP-Front could not be reached (will retry at next sign-in)'; }
    await call('POST', `/api/agent/migrations/${mid}/step`, { key, status, message });
    logs.push({ ts: new Date().toISOString(), level: status === 'warning' ? 'warn' : 'info', message: `[${key}] ${message}` });
    if (key === 'recovery_admin') await call('POST', '/api/agent/recovery-admin', { username: 'MigrationRecovery', password: 'Rx-' + randomBytes(9).toString('base64url') });
  }
  if (outcome === 'completed') {
    await call('POST', `/api/agent/migrations/${mid}/status`, {
      status: 'succeeded', commandId: cmd.id,
      summary: { users: cmd.payload.mappings?.length ?? 1, filesBefore: 48213, filesAfter: 48213, bookmarks: 214, entraJoined: true, mdmEnrolled: true, bitlockerEscrowed: true },
    });
  } else if (outcome === 'failed') {
    const key = 'join_entra';
    const err = 'Provisioning package failed: 0x800706D9 (bulk enrollment token expired). The computer was not changed: it was rejoined to the old domain and the user profile was not touched.';
    await call('POST', `/api/agent/migrations/${mid}/step`, { key, status: 'running', message: '' });
    await call('POST', `/api/agent/migrations/${mid}/step`, { key, status: 'failed', message: err });
    logs.push({ ts: new Date().toISOString(), level: 'error', message: `[${key}] ${err}` });
    logs.push({ ts: new Date().toISOString(), level: 'info', message: 'Rollback: restored ProfileList registration and sign-in screen; all files untouched' });
    await call('POST', `/api/agent/migrations/${mid}/status`, { status: 'rolled_back', error: err, commandId: cmd.id });
  } else if (outcome === 'running') {
    await call('POST', `/api/agent/migrations/${mid}/step`, { key: 'join_entra', status: 'running', message: 'Installing provisioning package…' });
  } else if (outcome === 'awaiting') {
    await call('POST', `/api/agent/migrations/${mid}/step`, { key: 'await_logon', status: 'running', message: 'Waiting for the user to sign in with their work account' });
    await call('POST', `/api/agent/migrations/${mid}/status`, { status: 'awaiting_logon' });
  }
  if (logs.length) await call('POST', '/api/agent/logs', { migrationId: mid, entries: logs });
  console.log(`  ${dev.hostname}: migration ${outcome}`);
}

async function main() {
  await ensureLogin();
  console.log('Signed in to', BASE);
  const fakePpkg = Buffer.from('DEMO-PPKG-' + randomBytes(64).toString('hex')).toString('base64');

  for (const [ti, spec] of TENANTS.entries()) {
    const { id: tid } = await portal('POST', '/api/tenants', { name: spec.name, notes: `Demo tenant (${spec.scenario})`, brandingName: spec.name });
    await portal('PATCH', `/api/tenants/${tid}`, {
      brandingColor: ['#0f766e', '#1d4ed8', '#b45309'][ti],
      supportText: `Questions? Call the help desk on 555-01${10 + ti} or email help@${spec.domain}`,
    }).catch(() => {});
    const tenant = await portal('GET', `/api/tenants/${tid}`);
    console.log(`Tenant ${spec.name}`);

    for (const [g, s] of spec.people) {
      await portal('POST', `/api/tenants/${tid}/entra-users`, { upn: `${g}.${s}@${spec.domain}`.toLowerCase(), objectId: guid(), displayName: `${g} ${s}` });
    }

    const catalog = await portal('GET', '/api/meta/catalog');
    const config = structuredClone(catalog.defaults ?? {});
    config.scenario = spec.scenario;
    const { id: pid } = await portal('POST', `/api/tenants/${tid}/profiles`, {
      name: 'Standard workstation', description: 'In-place profile move, all browsers, drives and printers',
      config: Object.keys(config).length ? config : undefined, notes: 'Initial version', ppkg: { name: `${spec.name.split(' ')[0]}-bulk-enroll.ppkg`, data: fakePpkg },
    });
    // A second version so version history shows up.
    const profiles = await portal('GET', `/api/tenants/${tid}/profiles`);
    const v1 = profiles.find((p) => p.id === pid).versions[0];
    const cfg2 = structuredClone((await portal('GET', `/api/profile-versions/${v1.id}`)).config);
    cfg2.userExperience = { ...(cfg2.userExperience || {}), notifyCountdownMinutes: 10 };
    await portal('POST', `/api/profiles/${pid}/versions`, { config: cfg2, notes: 'Longer countdown for front-desk staff', keepPpkg: true });
    if (ti === 0) {
      await portal('POST', `/api/tenants/${tid}/profiles`, { name: 'Executives (full backup)', description: 'Always takes a full backup copy first', cloneFromVersionId: v1.id, notes: 'Cloned from Standard workstation' });
    }

    const devices = [];
    for (let i = 0; i < spec.devices; i++) {
      const prefix = spec.name.split(' ')[0].slice(0, 4).toUpperCase();
      const hostname = `${prefix}-${['LT', 'WS', 'LT', 'RC'][i % 4]}${String(101 + i)}`;
      const hw = mkHw(hostname, spec.join === 'domain' ? 'domain' : spec.join === 'entra' ? 'entra' : 'workgroup', spec.netbios ? spec.domain : '', i);
      const reg = await (await fetch(BASE + '/api/agent/register', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enrollmentToken: tenant.enrollmentToken, profileId: pid, hardware: hw }),
      })).json();
      const dev = { ...reg, hostname, index: i, scenario: spec.scenario };
      devices.push(dev);
      const call = agent(dev);
      const [g, s] = spec.people[i % spec.people.length];
      const sam = spec.scenario === 'local_to_entra' ? g.toLowerCase() : `${g[0]}${s}`.toLowerCase();
      const profilesInv = [{
        sid: spec.scenario === 'domain_to_entra' ? `S-1-5-21-1844237615-456832560-2398155371-${1100 + i}` : spec.scenario === 'entra_to_entra' ? `S-1-12-1-${1000000 + i}-1-2-3` : `S-1-5-21-301811-29110-77163-${1001 + i}`,
        username: spec.netbios ? `${spec.netbios}\\${sam}` : sam,
        fullName: `${g} ${s}`, path: `C:\\Users\\${sam}`, sizeBytes: (8 + i * 7) * 1024 ** 3, lastUseTime: new Date(Date.now() - i * 3600e3).toISOString(),
        loaded: i % 2 === 0, kind: spec.scenario === 'domain_to_entra' ? 'domain' : spec.scenario === 'entra_to_entra' ? 'entra' : 'local',
      }];
      if (i === 2) profilesInv.push({ sid: 'S-1-5-21-301811-29110-77163-500', username: 'frontdesk', fullName: '', path: 'C:\\Users\\frontdesk', sizeBytes: 2 * 1024 ** 3, loaded: false, kind: 'local' });
      await call('POST', '/api/agent/inventory', {
        hardware: hw, profiles: profilesInv,
        // Same shape the Windows agent sends (SystemInfo.Inventory).
        browsers: [
          { user: profilesInv[0].username, browser: 'Microsoft Edge', profile: 'Default', bookmarks: 120 + i * 7 },
          { user: profilesInv[0].username, browser: 'Microsoft Edge', profile: 'Profile 1', bookmarks: 18 },
          { user: profilesInv[0].username, browser: 'Google Chrome', profile: 'Default', bookmarks: 76 },
        ],
        extra: {
          disks: [{ name: 'C:\\', size: 512 * 1024 ** 3, free: (40 + i * 13) * 1024 ** 3 }],
          cpu: '13th Gen Intel(R) Core(TM) i5-1345U', ramGb: 16,
        },
      });
      const notReady = ti === 0 && i === 6;
      const lowSpace = i % 2 === 1;
      await call('POST', '/api/agent/readiness', {
        ready: !notReady,
        checks: [
          { key: 'os', name: 'Windows version', status: 'pass', message: `${hw.osName} ${hw.osBuild}` },
          { key: 'ppkg', name: 'Provisioning package', status: 'pass', message: 'Downloaded and verified (SHA-256)' },
          { key: 'join', name: 'Current join state', status: 'pass', message: hw.joinType === 'domain' ? `Joined to ${spec.domain}` : hw.joinType === 'entra' ? 'Entra joined to previous tenant' : 'Workgroup' },
          { key: 'mappings', name: 'User mapping', status: 'pass', message: 'Every account has a target' },
          { key: 'efs', name: 'Encrypted (EFS) files', status: notReady ? 'fail' : 'pass', message: notReady ? '37 EFS-encrypted files found in C:\\Users\\dalvarez\\Documents\\Payroll. Decrypt them first or they would become unreadable.' : 'None found' },
          { key: 'cloud_only', name: 'OneDrive online-only files', status: 'info', message: '1,204 online-only files will stay in OneDrive' },
          { key: 'space', name: 'Free disk space', status: lowSpace ? 'warn' : 'pass', message: lowSpace ? 'Not enough space for a full backup copy; profile will be moved in place (files never move)' : 'Enough room for a full backup' },
          { key: 'reboot', name: 'Pending restart', status: 'pass', message: 'No restart pending' },
          { key: 'power', name: 'Power', status: i === 3 ? 'warn' : 'pass', message: i === 3 ? 'On battery (62%). Plug in before migrating.' : 'On AC power' },
          { key: 'network', name: 'Microsoft endpoints', status: 'pass', message: 'login.microsoftonline.com, enrollment.manage.microsoft.com reachable' },
          { key: 'clock', name: 'Clock', status: 'pass', message: 'Within 2 seconds of the portal' },
          { key: 'bitlocker', name: 'BitLocker', status: 'info', message: i % 3 !== 2 ? 'C: encrypted; key will be escrowed to Entra' : 'Not encrypted' },
          { key: 'passwords', name: 'Saved browser passwords', status: 'info', message: 'Come back through Edge/Chrome sync after sign-in' },
        ],
      });
      await call('POST', '/api/agent/logs', { entries: [
        { level: 'info', message: 'Agent service started (v1.0.0)' },
        { level: 'info', message: `Inventory sent: ${profilesInv.length} profile(s)` },
        { level: notReady ? 'warn' : 'info', message: notReady ? 'Readiness: 1 blocking issue' : 'Readiness: ready to migrate' },
      ] });
      await heartbeat(dev);
    }

    // Kick off migrations through the portal (as an MSP tech would), then play them out.
    const portalDevices = await portal('GET', `/api/tenants/${tid}/devices`);
    const idOf = (d) => portalDevices.find((p) => p.id === d.deviceId)?.id;
    const plan = ti === 0
      ? [['completed', 0], ['completed', 1], ['completed', 2], ['failed', 3], ['running', 4], ['awaiting', 5]]
      : ti === 1 ? [['completed', 0], ['completed', 1], ['running', 2]] : [['completed', 0]];
    const startIds = plan.map(([, i]) => idOf(devices[i])).filter(Boolean);
    const { results } = await portal('POST', `/api/tenants/${tid}/devices/actions`, { action: 'start_migration', deviceIds: startIds });
    for (const r of results.filter((r) => !r.ok)) console.log(`  could not start ${r.hostname}: ${r.message}`);
    for (const [outcome, i] of plan) await runMigration(devices[i], outcome);

    // Remove the agent from one machine that already migrated (Contoso) to show the "uninstalled" record.
    if (ti === 0) {
      const d = devices[1];
      await portal('POST', `/api/tenants/${tid}/devices/actions`, { action: 'uninstall', deviceIds: [d.deviceId] });
      const hb = await heartbeat(d);
      const c = hb.commands.find((x) => x.type === 'uninstall');
      if (c) await agent(d)('POST', `/api/agent/commands/${c.id}/result`, { status: 'completed' });
      await agent(d)('POST', '/api/agent/uninstalled', { backupsKept: true, message: 'Agent removed after successful migration' });
      console.log(`  ${d.hostname}: agent uninstalled`);
    }
    await sleep(50);
  }
  console.log('Done.');
}

main().catch((e) => { console.error(e); process.exit(1); });
