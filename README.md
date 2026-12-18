# Intune Migration Portal

A multi-tenant MSP platform for moving Windows 10/11 computers to **Entra ID + Intune** while keeping each user's existing profile: files, desktop, app settings, browser bookmarks, mapped drives and printers.

* Supported moves: **local/workgroup → Entra**, **on-prem AD domain → Entra**, **Entra tenant → Entra tenant**
* A **portal** (Railway-hosted) where you create a tenant per client, build versioned migration **profiles**, generate an install script, and start migrations on one, several or all computers
* A **Windows agent** (a small service) that checks readiness, runs the migration, shows the user a progress window, reports every step back, updates itself, and can be removed while its record stays in the portal

![Dashboard](docs/screenshots/desktop/02-dashboard.png)

The portal works on phones too (tested at iPhone 17 size). On an iPhone, open it in Safari and choose **Share → Add to Home Screen** to get an app icon.
Screenshots: [`desktop`](docs/screenshots/desktop) and [`iphone`](docs/screenshots/iphone).

---

## How a migration works

The method is *in-place profile reassignment*, the same approach used by tools like ForensiT. The user's profile folder is **not copied, moved or deleted**. Windows is told that the folder now belongs to the new work account:

| # | Step | What happens |
|---|------|--------------|
| 1 | Final safety checks | Readiness is re-run. Any blocking issue stops here, and nothing is changed. |
| 2 | Notify user | A branded window with a countdown appears; the user can start right away. |
| 3 | Recovery admin | A hidden local admin (`MigrationRecovery`) is created. Its random password is stored encrypted in the portal, so you can always get into the PC. |
| 4 | Back up profile registry | ProfileList keys plus `NTUSER.DAT` / `UsrClass.dat` are copied to `C:\MigrationBackup\<id>` |
| 5 | Export bookmarks & settings | Edge, Chrome, Brave and Firefox bookmarks, as JSON and HTML |
| 6 | Count files | A file count and size, used later to prove nothing was lost |
| 7 | Full backup (optional) | A complete copy if the profile says so (or "auto" when there is space) |
| 8 | Leave old domain / tenant | Domain unjoin, or `dsregcmd /leave` plus removal of the old MDM enrollment |
| 9 | Join Entra & enroll | The tenant's bulk-enrollment `.ppkg` is installed; the agent waits for Entra join and Intune enrollment |
| 10 | Restart | |
| 11 | Move profile to new account | Registry and file permissions are granted to the new account's SID, and ProfileList is re-pointed. The old key is renamed, never deleted. |
| 12 | Prepare first sign-in | The new account is pre-filled on the sign-in screen |
| 13 | Wait for sign-in | |
| 14 | Post sign-in | Bookmarks are merged into an "Imported from previous account" folder (nothing is removed), drives and printers are mapped, OneDrive starts |
| 15 | Verify | Entra joined, MDM enrolled, profile mapped, file counts match, BitLocker key escrowed |
| 16 | Clean up | The `.ppkg` and recovery admin are removed (the admin is kept if anything failed) |

If anything fails **before the user signs in**, the agent rolls back automatically: the original ProfileList registration and sign-in screen come back, and files are untouched. Backups in `C:\MigrationBackup` are never deleted by the agent.

### Data-safety design
* No step deletes or moves user files. The only file-system change is *adding* a permission entry.
* Every registry change is backed up first; the old profile key is renamed to `<sid>.migrated`, not deleted.
* A durable on-disk journal lets the migration resume after crashes, power loss and reboots. Reports to the portal are queued on disk, so none are lost while offline.
* Readiness blocks known data-loss cases: **EFS-encrypted files** (unreadable under a new account), conflicting target profiles, a missing `.ppkg`, a pending reboot, and so on.
* The portal refuses to start a migration unless the device passed readiness in the last 24 hours, every enabled user has a target, and no two users point at the same work account.
* Firefox saved passwords (`logins.json`/`key4.db`) are deliberately never copied. Passwords come back through Edge/Chrome/Firefox **sync**.

### What can't be moved (shown in the profile editor too)
Saved Wi-Fi passwords for enterprise networks, saved browser passwords (they rely on sync), EFS-encrypted files, Windows Hello PIN and fingerprints, app licences tied to the old account (some Office/Adobe activations), and Credential Manager entries.

---

## Deploying to Railway

1. **New project → Deploy from GitHub repo** and pick this repository. Railway uses the `Dockerfile` (see `railway.json`). The image builds the portal, the web UI **and** the Windows agent, so the agent is ready to download as soon as it's live.
2. **Add a PostgreSQL database** to the project.
3. On the app service, set these variables:

| Variable | Value |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `APP_SECRET` | A long random string (32+ characters). It encrypts Graph secrets and recovery passwords. **Keep it safe and never change it**, or stored secrets can no longer be read. |
| `PUBLIC_URL` | *(optional)* e.g. `https://migrate.yourmsp.com`. If unset, Railway's domain is used. Install scripts point here. |
| `DATABASE_SSL` | *(optional)* `true` if your database requires TLS |

4. Under **Settings → Networking**, generate a domain (or add your own).
5. Open the site. The first visit asks you to create the **first global admin** account.

Database tables are created and upgraded automatically on start.

---

## Setting up a client (tenant)

1. **Tenants → New tenant.**
2. **Settings tab**
   * *Branding*: the name and colour the user sees in the progress window.
   * *Microsoft Graph connection* (recommended): in the client's Entra admin centre, go to **App registrations → New registration**. Add the **Application** permission `User.Read.All`, grant admin consent, and create a client secret. Paste the tenant ID, client ID and secret, then click **Test**. This lets the portal list the client's users for automatic matching.
3. **Create a bulk-enrollment provisioning package (.ppkg)**
   * Install **Windows Configuration Designer** (Microsoft Store), choose *Provision desktop devices*, and set *Enroll in Azure AD* with **Get Bulk Token**, signing in as an admin of the client tenant.
   * The bulk token is valid for at most 180 days. Make sure the client tenant allows the package account to join devices and that Intune automatic MDM enrollment is set to *All*.
   * Export the `.ppkg`.
4. **Migration profiles tab → New profile.** Tick what to migrate, upload the `.ppkg` and save. Every save makes a new **version**; devices keep the version they were given until you assign the latest.
5. **User mapping tab.** Click **Sync from Entra ID**, or add users manually or upload a CSV (`computer,source_user,target_upn`). Accounts are auto-matched by username, email and name; anything ambiguous is left for you to pick.

## Installing the agent

In **Migration profiles**, click **Get install script**. Run the one-liner in an elevated PowerShell, or push it with your RMM as SYSTEM. Installing the agent **changes nothing** on the computer: it registers, sends an inventory, runs a readiness check and waits.

## Running migrations

**Devices tab**: tick devices (or the select-all box), then **Readiness check**, **Start migration**, **Roll back**, **Cancel queued** or **Remove agent**. **Migrate all ready** starts every device that passed readiness. Each device's page shows the live step timeline, readiness results, logs, command history and the recovery admin credentials (viewing them is audited).

Removing an agent keeps the device and its full migration history in the portal, marked **Agent removed**.

## Portal users

**Portal users** (global admins only): create users with a global role (admin, technician, read-only) or with access to specific tenants only. Sign-in is username and password. Logins are throttled after 5 failures. No email is sent.

## Agent updates

The agent bundled in the Docker image is registered automatically. To ship a new agent version, bump `<AgentVersion>` in `agent/Directory.Build.props` and redeploy. Every online agent that isn't in the middle of a migration updates itself, verifies the SHA-256 and rolls back if the new version won't start. You can also upload a zip under **Agent versions**.

The agent is currently **unsigned**. Some EDR products may want an allow-rule for `C:\Program Files\MigrationAgent\MigrationAgent.exe`. A code-signing step can be added to the Dockerfile/CI later.

---

## Repository layout

```
server/   Fastify + PostgreSQL API (TypeScript). Tests: npm test
web/      React dashboard (Vite + Tailwind)
agent/    Windows agent, C# / .NET Framework 4.8 (built into Windows 10/11)
tools/simulator/  Demo data + end-to-end exerciser of the agent API
docs/screenshots/
```

### Local development
```bash
# Postgres on localhost:5432 with a database named "migrate"
cd server && npm install && APP_SECRET=dev-secret-change-me npm run dev
cd web && npm install && npm run dev          # http://localhost:5173
# Demo data, playing the part of several Windows agents:
node tools/simulator/simulate.mjs --url http://localhost:3000 --user admin --password 'Demo-Password-1'
```

The agent builds on Linux or Windows with the .NET 8 SDK: `cd agent && dotnet build -c Release`. GitHub Actions also builds and tests it on Windows.

## Before production use, test on real machines

The portal, API, matching and SID logic are covered by automated tests, and the agent compiles and its unit tests pass. **The Windows-specific steps (domain leave, .ppkg join, profile reassignment, rollback) have not yet been run on real hardware.** Before using this with clients, test each scenario on a spare or virtual machine:
1. local → Entra
2. domain → Entra
3. tenant → tenant
4. a deliberate failure (e.g. an expired .ppkg) to confirm the rollback

Agent logs are in `C:\ProgramData\MigrationAgent\logs` and in the portal.
