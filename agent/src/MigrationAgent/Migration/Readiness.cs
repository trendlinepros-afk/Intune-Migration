using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using Microsoft.Win32;
using MigrationAgent.Core;
using MigrationAgent.Native;

namespace MigrationAgent.Migration
{
    /// <summary>Read-only checks. Nothing here changes the computer.</summary>
    internal static class Readiness
    {
        public static (bool ready, List<Check> checks) Run(ProfileConfig cfg, List<UserMapping> mappings, bool hasPpkg, string serverUrl)
        {
            var checks = new List<Check>();
            cfg = cfg ?? new ProfileConfig();
            var enabled = (mappings ?? new List<UserMapping>()).Where(m => m.Enabled).ToList();

            void Try(string key, string name, Func<Check> f)
            {
                try { checks.Add(f()); }
                catch (Exception e) { checks.Add(Check.Warn(key, name, "Could not check: " + e.Message)); }
            }

            // ---- Windows version
            Try("os", "Windows version", () =>
            {
                var build = SystemInfo.BuildNumber();
                if (build < 17763) return Check.Fail("os", "Windows version", $"Windows build {build} is too old. Windows 10 1809 or later is required.");
                return Check.Pass("os", "Windows version", SystemInfo.OsBuild());
            });

            // ---- Profile assigned / provisioning package
            checks.Add(hasPpkg
                ? Check.Pass("ppkg", "Provisioning package", "The profile has a provisioning package for joining Entra ID")
                : Check.Fail("ppkg", "Provisioning package", "Upload a .ppkg to this device's migration profile"));

            // ---- Join state vs scenario
            JoinState js = null;
            Try("join", "Current join state", () =>
            {
                js = SystemInfo.GetJoinState();
                var desc = js.Type == "domain" ? $"Joined to domain {js.DomainName}" : js.Type == "entra" ? $"Joined to Entra ID tenant {js.EntraTenantName}" :
                           js.Type == "hybrid" ? $"Hybrid joined ({js.DomainName} / {js.EntraTenantName})" : "Workgroup (not joined)";
                var sc = cfg.Scenario;
                if (sc == "domain_to_entra" && !js.DomainJoined) return Check.Fail("join", "Current join state", desc + " - but this profile expects a domain-joined PC");
                if (sc == "local_to_entra" && (js.DomainJoined || js.EntraJoined)) return Check.Fail("join", "Current join state", desc + " - but this profile expects a workgroup PC");
                if (sc == "entra_to_entra" && !js.EntraJoined) return Check.Fail("join", "Current join state", desc + " - but this profile expects a PC joined to another tenant");
                if (js.DomainJoined && !cfg.Join.LeaveDomain) return Check.Fail("join", "Current join state", desc + " - the profile does not allow leaving the domain");
                if (js.EntraJoined && !cfg.Join.LeaveSourceEntra) return Check.Fail("join", "Current join state", desc + " - the profile does not allow leaving the current tenant");
                if (js.Type == "hybrid") return Check.Warn("join", "Current join state", desc + " - the PC will leave both the domain and the tenant");
                return Check.Pass("join", "Current join state", desc);
            });

            // ---- Accounts
            if (enabled.Count == 0) checks.Add(Check.Fail("mapping", "User accounts", "No accounts are selected for migration. Choose a work account for each user in the portal."));
            var profiles = SystemInfo.GetProfiles(false, TimeSpan.Zero);
            foreach (var m in enabled)
            {
                var key = "mapping-" + m.SourceSid;
                var name = $"Account {m.SourceUsername}";
                var p = profiles.FirstOrDefault(x => x.Sid.Equals(m.SourceSid, StringComparison.OrdinalIgnoreCase));
                if (p == null) { checks.Add(Check.Fail(key, name, "This profile no longer exists on the computer")); continue; }
                if (string.IsNullOrEmpty(m.TargetUpn) || string.IsNullOrEmpty(m.TargetSid)) { checks.Add(Check.Fail(key, name, "No work account chosen")); continue; }
                var existing = ProfileOps.ProfilePathFor(m.TargetSid);
                if (existing != null && !ProfileOps.SamePath(existing, p.Path))
                {
                    checks.Add(Check.Fail(key, name, $"{m.TargetUpn} already has its own profile on this computer ({existing}). Sign-ins with the work account before migration create a separate profile. Remove it in System Properties → User Profiles (after saving anything in it) or choose Copy mode."));
                    continue;
                }
                if (!File.Exists(Path.Combine(p.Path, "NTUSER.DAT"))) { checks.Add(Check.Fail(key, name, "Profile folder is missing NTUSER.DAT (damaged profile)")); continue; }
                checks.Add(Check.Pass(key, name, $"{p.Path} → {m.TargetUpn}{(p.Loaded ? " (signed in now - will be signed out during migration)" : "")}"));
            }

            // ---- Disk space and size / EFS scan of each profile
            long totalBytes = 0;
            foreach (var m in enabled)
            {
                var p = profiles.FirstOrDefault(x => x.Sid.Equals(m.SourceSid, StringComparison.OrdinalIgnoreCase));
                if (p == null) continue;
                var w = FileWalker.Measure(p.Path, TimeSpan.FromMinutes(4), detectEncrypted: true, skipDir: FileWalker.IsCacheDir);
                totalBytes += w.Bytes;
                var key = "efs-" + m.SourceSid;
                if (w.Encrypted > 0)
                {
                    var msg = $"{w.Encrypted} EFS-encrypted file(s) found, e.g. {string.Join("; ", w.EncryptedSamples.Take(3))}. Decrypt them first (cipher /d) or they will be unreadable.";
                    checks.Add(cfg.Safety.BlockOnEfs ? Check.Fail(key, $"Encrypted files ({m.SourceUsername})", msg) : Check.Warn(key, $"Encrypted files ({m.SourceUsername})", msg));
                }
                else checks.Add(Check.Pass(key, $"Encrypted files ({m.SourceUsername})", $"None found in {w.Files:N0} files{(w.Complete ? "" : " (scan time limit reached - partial scan)")}"));
                if (w.CloudOnly > 0) checks.Add(Check.Info("cloud-" + m.SourceSid, $"OneDrive cloud-only files ({m.SourceUsername})", $"{w.CloudOnly:N0} files are online-only. They stay in OneDrive and come back when the user signs in to OneDrive."));
            }

            Try("disk", "Free disk space", () =>
            {
                var free = SystemInfo.FreeBytes(Environment.GetFolderPath(Environment.SpecialFolder.Windows));
                var minFree = (long)cfg.Safety.MinFreeSpaceGb * 1024 * 1024 * 1024;
                var gb = free / 1073741824.0;
                if (free < minFree) return Check.Fail("disk", "Free disk space", $"{gb:N1} GB free - at least {cfg.Safety.MinFreeSpaceGb} GB is required");
                var backupTarget = BackupRoot(cfg);
                var backupFree = SystemInfo.FreeBytes(backupTarget);
                var needed = totalBytes + minFree;
                if (cfg.Safety.FullBackup == "always" && backupFree < needed)
                    return Check.Fail("disk", "Free disk space", $"A full backup ({totalBytes / 1073741824.0:N1} GB) is required but {backupTarget} only has {backupFree / 1073741824.0:N1} GB free");
                if (cfg.Safety.FullBackup == "auto" && backupFree < needed)
                    return Check.Warn("disk", "Free disk space", $"{gb:N1} GB free. Not enough for an extra full backup copy ({totalBytes / 1073741824.0:N1} GB), so the in-place method alone will be used (files are never moved).");
                if (!cfg.InPlace && SystemInfo.FreeBytes(Environment.GetFolderPath(Environment.SpecialFolder.Windows)) < totalBytes + minFree)
                    return Check.Fail("disk", "Free disk space", $"Copy mode needs room for a second copy of the profile ({totalBytes / 1073741824.0:N1} GB)");
                return Check.Pass("disk", "Free disk space", $"{gb:N1} GB free; profiles total {totalBytes / 1073741824.0:N1} GB");
            });

            // ---- Pending reboot
            Try("reboot", "Pending restart", () =>
            {
                var reasons = PendingRebootReasons();
                return reasons.Count == 0 ? Check.Pass("reboot", "Pending restart", "No restart pending")
                    : Check.Warn("reboot", "Pending restart", "A restart is pending (" + string.Join(", ", reasons) + "). It is safest to restart before migrating.");
            });

            // ---- Power
            Try("power", "Power", () =>
            {
                Win32.GetSystemPowerStatus(out var ps);
                var onAc = ps.ACLineStatus == 1;
                var noBattery = ps.BatteryFlag == 128;
                var pct = ps.BatteryLifePercent == 255 ? 100 : ps.BatteryLifePercent;
                if (noBattery || onAc) return Check.Pass("power", "Power", noBattery ? "Desktop (mains power)" : $"Plugged in, battery {pct}%");
                if (cfg.Safety.RequireAcPower) return Check.Fail("power", "Power", $"On battery ({pct}%). Plug the laptop in.");
                if (pct < cfg.Safety.MinBatteryPercent) return Check.Fail("power", "Power", $"Battery at {pct}% - at least {cfg.Safety.MinBatteryPercent}% or mains power is required");
                return Check.Warn("power", "Power", $"On battery ({pct}%). Plugging in is recommended.");
            });

            // ---- Network: Microsoft endpoints needed for Entra join / Intune enrollment
            Try("network", "Microsoft 365 connectivity", () =>
            {
                var failed = new List<string>();
                using (var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) })
                    foreach (var url in new[] { "https://login.microsoftonline.com/", "https://enterpriseregistration.windows.net/", "https://enrollment.manage.microsoft.com/" })
                    {
                        try { http.GetAsync(url).GetAwaiter().GetResult(); }
                        catch { failed.Add(new Uri(url).Host); }
                    }
                return failed.Count == 0 ? Check.Pass("network", "Microsoft 365 connectivity", "Entra ID and Intune endpoints are reachable")
                    : Check.Fail("network", "Microsoft 365 connectivity", "Cannot reach " + string.Join(", ", failed));
            });

            // ---- Time sync (Entra join fails if the clock is off)
            Try("time", "Clock", () =>
            {
                using (var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) })
                {
                    var res = http.SendAsync(new HttpRequestMessage(HttpMethod.Head, serverUrl)).GetAwaiter().GetResult();
                    var server = res.Headers.Date;
                    if (server == null) return Check.Info("time", "Clock", "Could not compare");
                    var skew = Math.Abs((DateTimeOffset.UtcNow - server.Value).TotalMinutes);
                    return skew > 5 ? Check.Fail("time", "Clock", $"The clock is {skew:N0} minutes off. Fix the time before migrating.")
                        : Check.Pass("time", "Clock", "Clock is correct");
                }
            });

            // ---- BitLocker (info)
            Try("bitlocker", "BitLocker", () =>
            {
                var r = Proc.PowerShell("(Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction SilentlyContinue).ProtectionStatus", 60);
                var s = (r.Output ?? "").Trim();
                return Check.Info("bitlocker", "BitLocker", s == "On" ? "Enabled. The recovery key will be backed up to Entra ID." : "Not enabled on the system drive");
            });

            // ---- Things users should know
            checks.Add(Check.Info("passwords", "Saved browser passwords", "Edge, Chrome and Brave saved passwords are locked to the old account. Ask users to turn on browser sync before migrating."));

            var ready = checks.All(c => c.Status != "fail");
            return (ready, checks);
        }

        public static string BackupRoot(ProfileConfig cfg) =>
            string.IsNullOrWhiteSpace(cfg.Safety.BackupPath) ? Path.Combine(Path.GetPathRoot(Environment.GetFolderPath(Environment.SpecialFolder.Windows)), "MigrationBackup") : cfg.Safety.BackupPath.Trim();

        public static List<string> PendingRebootReasons()
        {
            var reasons = new List<string>();
            using (var h = SystemInfo.Hklm)
            {
                using (var k = h.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending")) if (k != null) reasons.Add("Windows servicing");
                using (var k = h.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired")) if (k != null) reasons.Add("Windows Update");
                using (var k = h.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Session Manager"))
                    if (k?.GetValue("PendingFileRenameOperations") is string[] ops && ops.Length > 0) reasons.Add("pending file renames");
                using (var a = h.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\ComputerName\ActiveComputerName"))
                using (var p = h.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\ComputerName\ComputerName"))
                    if (!string.Equals(a?.GetValue("ComputerName") as string, p?.GetValue("ComputerName") as string, StringComparison.OrdinalIgnoreCase)) reasons.Add("computer rename");
            }
            return reasons;
        }
    }
}
