/** Generates the PowerShell installer an MSP tech runs (or pushes via RMM) on a client PC. */

export function publicBaseUrl(reqHost: string | undefined, proto: string | undefined): string {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  return `${proto || 'http'}://${reqHost || 'localhost:3000'}`;
}

export function oneLiner(base: string, token: string, profileId: string): string {
  return `powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; iex (irm '${base}/i/${token}/${profileId}')"`;
}

export function installerScript(opts: { base: string; token: string; profileId: string; tenantName: string; profileName: string }): string {
  const esc = (s: string) => s.replace(/'/g, "''");
  return `#Requires -RunAsAdministrator
<#
  Intune Migration Agent installer
  Tenant : ${esc(opts.tenantName)}
  Profile: ${esc(opts.profileName)}
  Generated ${new Date().toISOString()}

  Installs the migration agent as a Windows service. The agent only makes outbound HTTPS
  connections to the portal and does NOTHING to the computer until a migration is started
  from the portal.
#>
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Portal     = '${esc(opts.base)}'
$Token      = '${esc(opts.token)}'
$ProfileId  = '${esc(opts.profileId)}'
$InstallDir = Join-Path $env:ProgramFiles 'MigrationAgent'
$DataDir    = Join-Path $env:ProgramData 'MigrationAgent'
$Temp       = Join-Path $env:TEMP ("ima-" + [guid]::NewGuid().ToString('N'))

function Say($m) { Write-Host "[MigrationAgent] $m" }

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this script as Administrator.' }
if ([Environment]::OSVersion.Version.Major -lt 10) { throw 'Windows 10 or 11 is required.' }
if (-not [Environment]::Is64BitOperatingSystem) { Say 'Warning: 32-bit Windows detected.' }

Say "Contacting portal $Portal ..."
$info = Invoke-RestMethod -UseBasicParsing -Uri "$Portal/api/agent/latest?token=$Token"
if (-not $info.version) { throw 'The portal has no agent release available yet.' }
Say "Downloading agent version $($info.version) ..."
New-Item -ItemType Directory -Force -Path $Temp | Out-Null
$zip = Join-Path $Temp 'agent.zip'
Invoke-WebRequest -UseBasicParsing -Uri "$Portal/api/agent/package/$($info.version)?token=$Token" -OutFile $zip
$hash = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
if ($hash -ne $info.sha256.ToLower()) { throw "Download verification failed (hash mismatch). Nothing was installed." }

$existing = Get-Service -Name 'MigrationAgent' -ErrorAction SilentlyContinue
if ($existing) {
  Say 'Existing agent found - stopping it for reinstall (migration state and backups are preserved).'
  Stop-Service -Name 'MigrationAgent' -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
Expand-Archive -Path $zip -DestinationPath $InstallDir -Force

$cfgPath = Join-Path $DataDir 'enroll.json'
@{ serverUrl = $Portal; enrollmentToken = $Token; profileId = $ProfileId } | ConvertTo-Json | Set-Content -Path $cfgPath -Encoding UTF8

$exe = Join-Path $InstallDir 'MigrationAgent.exe'
& $exe install
if ($LASTEXITCODE -ne 0) { throw "Agent install step failed with exit code $LASTEXITCODE" }

Remove-Item -Recurse -Force $Temp -ErrorAction SilentlyContinue
Say 'Installed. This computer will appear in the portal within a minute.'
`;
}
