using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
using Microsoft.Win32;
using MigrationAgent.Native;

namespace MigrationAgent.Core
{
    internal sealed class JoinState
    {
        public bool DomainJoined { get; set; }
        public string DomainName { get; set; } = "";
        public bool EntraJoined { get; set; }
        public string EntraTenantName { get; set; } = "";
        public string EntraTenantId { get; set; } = "";
        public bool WorkplaceJoined { get; set; }
        public string Type => EntraJoined && DomainJoined ? "hybrid" : EntraJoined ? "entra" : DomainJoined ? "domain" : "workgroup";
        public string DisplayName => EntraJoined ? EntraTenantName : DomainJoined ? DomainName : "";
    }

    internal sealed class LocalProfile
    {
        public string Sid { get; set; }
        public string Username { get; set; }
        public string FullName { get; set; } = "";
        public string Path { get; set; }
        public long SizeBytes { get; set; }
        public string LastUseTime { get; set; }
        public bool Loaded { get; set; }
        public string Kind { get; set; } // local | domain | entra | system
    }

    internal static class SystemInfo
    {
        public static string MachineGuid()
        {
            using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(@"SOFTWARE\Microsoft\Cryptography"))
                return k?.GetValue("MachineGuid") as string ?? Environment.MachineName;
        }

        private static string Wmi(string cls, string prop)
        {
            try
            {
                using (var s = new ManagementObjectSearcher($"SELECT {prop} FROM {cls}"))
                    foreach (ManagementObject o in s.Get()) return (o[prop]?.ToString() ?? "").Trim();
            }
            catch (Exception e) { Log.Debug($"WMI {cls}.{prop}: {e.Message}"); }
            return "";
        }

        public static JoinState GetJoinState()
        {
            var js = new JoinState();
            var (status, name) = Win32.GetJoinInfo();
            if (status == 3) { js.DomainJoined = true; js.DomainName = name; }
            var r = Proc.Run(Proc.Sys("dsregcmd.exe"), "/status", 60, logCommand: false);
            foreach (var raw in (r.Output ?? "").Split('\n'))
            {
                var line = raw.Trim();
                var idx = line.IndexOf(" : ", StringComparison.Ordinal);
                if (idx < 0) continue;
                var key = line.Substring(0, idx).Trim();
                var val = line.Substring(idx + 3).Trim();
                switch (key)
                {
                    case "AzureAdJoined": js.EntraJoined = val.Equals("YES", StringComparison.OrdinalIgnoreCase); break;
                    case "DomainJoined": if (val.Equals("YES", StringComparison.OrdinalIgnoreCase)) js.DomainJoined = true; break;
                    case "DomainName": if (string.IsNullOrEmpty(js.DomainName)) js.DomainName = val; break;
                    case "TenantName": js.EntraTenantName = val; break;
                    case "TenantId": js.EntraTenantId = val; break;
                    case "WorkplaceJoined": js.WorkplaceJoined = val.Equals("YES", StringComparison.OrdinalIgnoreCase); break;
                }
            }
            return js;
        }

        public static object Hardware()
        {
            var js = GetJoinState();
            return new
            {
                machineGuid = MachineGuid(),
                hostname = Environment.MachineName,
                serial = Wmi("Win32_BIOS", "SerialNumber"),
                manufacturer = Wmi("Win32_ComputerSystem", "Manufacturer"),
                model = Wmi("Win32_ComputerSystem", "Model"),
                osName = Wmi("Win32_OperatingSystem", "Caption"),
                osBuild = OsBuild(),
                joinType = js.Type,
                domainName = js.DisplayName,
                agentVersion = Paths.Version,
            };
        }

        public static string OsBuild()
        {
            using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
            {
                var build = k?.GetValue("CurrentBuildNumber") as string ?? "";
                var ubr = k?.GetValue("UBR");
                var display = k?.GetValue("DisplayVersion") as string ?? "";
                return $"{display} ({build}{(ubr != null ? "." + ubr : "")})".Trim();
            }
        }

        public static int BuildNumber()
        {
            using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                return int.TryParse(k?.GetValue("CurrentBuildNumber") as string, out var b) ? b : 0;
        }

        public const string ProfileListKey = @"SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList";

        public static RegistryKey Hklm => RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);

        /// <summary>Enumerate user profiles from ProfileList + Win32_UserProfile (for Loaded/LastUseTime).</summary>
        public static List<LocalProfile> GetProfiles(bool computeSizes, TimeSpan sizeBudgetPerProfile)
        {
            var wmi = new Dictionary<string, (bool loaded, DateTime? lastUse, bool special)>(StringComparer.OrdinalIgnoreCase);
            try
            {
                using (var s = new ManagementObjectSearcher("SELECT SID, Loaded, LastUseTime, Special FROM Win32_UserProfile"))
                    foreach (ManagementObject o in s.Get())
                    {
                        DateTime? lu = null;
                        var raw = o["LastUseTime"] as string;
                        if (!string.IsNullOrEmpty(raw)) try { lu = ManagementDateTimeConverter.ToDateTime(raw).ToUniversalTime(); } catch { }
                        wmi[(string)o["SID"]] = ((bool?)o["Loaded"] ?? false, lu, (bool?)o["Special"] ?? false);
                    }
            }
            catch (Exception e) { Log.Debug("Win32_UserProfile: " + e.Message); }

            var list = new List<LocalProfile>();
            using (var pl = Hklm.OpenSubKey(ProfileListKey))
            {
                if (pl == null) return list;
                foreach (var sid in pl.GetSubKeyNames())
                {
                    if (sid.EndsWith(".bak", StringComparison.OrdinalIgnoreCase) || sid.Contains(".migrated")) continue;
                    using (var k = pl.OpenSubKey(sid))
                    {
                        var path = Environment.ExpandEnvironmentVariables(k?.GetValue("ProfileImagePath") as string ?? "");
                        var kind = Sids.IsEntraSid(sid) ? "entra" : Sids.IsDomainOrLocalUser(sid) ? "user" : "system";
                        wmi.TryGetValue(sid, out var w);
                        if (w.special) kind = "system";
                        if (kind == "system" || string.IsNullOrEmpty(path)) continue;
                        var name = Sids.TryTranslate(sid) ?? System.IO.Path.GetFileName(path);
                        if (kind == "user") kind = IsLocalAccountSid(sid) ? "local" : "domain";
                        if (name.StartsWith("AzureAD\\", StringComparison.OrdinalIgnoreCase)) kind = "entra";
                        if (!Directory.Exists(path)) continue;
                        var p = new LocalProfile
                        {
                            Sid = sid, Username = name, Path = path, Kind = kind, Loaded = w.loaded,
                            LastUseTime = w.lastUse?.ToString("o"), FullName = FullName(name, kind),
                        };
                        if (computeSizes) p.SizeBytes = FileWalker.Measure(path, sizeBudgetPerProfile).Bytes;
                        list.Add(p);
                    }
                }
            }
            return list;
        }

        private static string _machinePrefix;
        public static bool IsLocalAccountSid(string sid)
        {
            if (_machinePrefix == null) { try { _machinePrefix = Sids.MachineSidPrefix() ?? ""; } catch { _machinePrefix = ""; } }
            return _machinePrefix.Length > 0 && sid.StartsWith(_machinePrefix + "-", StringComparison.OrdinalIgnoreCase);
        }

        private static string FullName(string account, string kind)
        {
            if (kind != "local") return "";
            try
            {
                var user = account.Contains("\\") ? account.Split('\\')[1] : account;
                using (var ctx = new System.DirectoryServices.AccountManagement.PrincipalContext(System.DirectoryServices.AccountManagement.ContextType.Machine))
                using (var u = System.DirectoryServices.AccountManagement.UserPrincipal.FindByIdentity(ctx, user))
                    return u?.DisplayName ?? "";
            }
            catch { return ""; }
        }

        public static List<object> Disks()
        {
            var list = new List<object>();
            foreach (var d in DriveInfo.GetDrives())
            {
                try { if (d.DriveType == DriveType.Fixed && d.IsReady) list.Add(new { name = d.Name, size = d.TotalSize, free = d.AvailableFreeSpace }); }
                catch { }
            }
            return list;
        }

        public static long FreeBytes(string path)
        {
            var root = System.IO.Path.GetPathRoot(System.IO.Path.GetFullPath(path));
            if (root.StartsWith(@"\\")) return long.MaxValue; // UNC: cannot measure reliably, robocopy will fail loudly if full
            return new DriveInfo(root).AvailableFreeSpace;
        }

        public static object Inventory(bool computeSizes)
        {
            var profiles = GetProfiles(computeSizes, TimeSpan.FromSeconds(45));
            var browsers = new List<object>();
            foreach (var p in profiles)
                foreach (var b in Migration.Browsers.Discover(p.Path))
                    browsers.Add(new { user = p.Username, browser = b.BrowserName, profile = b.ProfileName, bookmarks = b.BookmarkCount });
            return new
            {
                hardware = Hardware(),
                profiles,
                browsers,
                extra = new { disks = Disks(), cpu = Wmi("Win32_Processor", "Name"), ramGb = Math.Round(double.TryParse(Wmi("Win32_ComputerSystem", "TotalPhysicalMemory"), out var ram) ? ram / 1073741824.0 : 0, 1) },
            };
        }
    }
}
