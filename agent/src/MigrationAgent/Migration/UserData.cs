using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Win32;
using MigrationAgent.Core;

namespace MigrationAgent.Migration
{
    internal sealed class UserSettingsExport
    {
        public List<MappedDrive> Drives { get; set; } = new List<MappedDrive>();
        public List<string> Printers { get; set; } = new List<string>();
        public string DefaultPrinter { get; set; }
        public Dictionary<string, string> ShellFolders { get; set; } = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    }

    internal sealed class MappedDrive
    {
        public string Letter { get; set; }
        public string RemotePath { get; set; }
    }

    internal static class UserData
    {
        /// <summary>Read drives, printers and folder locations from a copy of the user's registry hive (never the live one).</summary>
        public static UserSettingsExport ReadHive(string hiveFile, string profilePath)
        {
            var result = new UserSettingsExport();
            const string mount = "IMA_EXPORT";
            bool stale;
            using (var k = Registry.Users.OpenSubKey(mount)) stale = k != null; // close the handle before unloading
            if (stale) RegistryUtil.UnloadHive(mount);
            RegistryUtil.LoadHive(hiveFile, mount);
            try
            {
                using (var root = Registry.Users.OpenSubKey(mount))
                {
                    using (var net = root.OpenSubKey("Network"))
                        if (net != null)
                            foreach (var letter in net.GetSubKeyNames())
                                using (var d = net.OpenSubKey(letter))
                                    result.Drives.Add(new MappedDrive { Letter = letter.ToUpperInvariant(), RemotePath = d?.GetValue("RemotePath") as string });

                    using (var pc = root.OpenSubKey(@"Printers\Connections"))
                        if (pc != null)
                            foreach (var p in pc.GetSubKeyNames()) result.Printers.Add(p.Replace(',', '\\'));

                    using (var w = root.OpenSubKey(@"Software\Microsoft\Windows NT\CurrentVersion\Windows"))
                    {
                        var dev = w?.GetValue("Device") as string; // "Name,winspool,Ne00:"
                        if (!string.IsNullOrEmpty(dev)) result.DefaultPrinter = dev.Split(',')[0];
                    }

                    using (var usf = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"))
                        if (usf != null)
                            foreach (var n in usf.GetValueNames())
                            {
                                var raw = usf.GetValue(n, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
                                if (string.IsNullOrEmpty(raw)) continue;
                                result.ShellFolders[n] = raw.Replace("%USERPROFILE%", profilePath).Replace("%userprofile%", profilePath);
                            }
                }
            }
            finally { RegistryUtil.UnloadHive(mount); }
            return result;
        }

        // Registry names (and GUIDs) for the known folders in "User Shell Folders"
        private static readonly (string option, string[] names, string fallback)[] KnownFolders =
        {
            ("desktop", new[] { "Desktop" }, "Desktop"),
            ("documents", new[] { "Personal" }, "Documents"),
            ("downloads", new[] { "{374DE290-123F-4565-9164-39C4925E467B}" }, "Downloads"),
            ("pictures", new[] { "My Pictures" }, "Pictures"),
            ("music", new[] { "My Music" }, "Music"),
            ("videos", new[] { "My Video" }, "Videos"),
            ("favorites", new[] { "Favorites" }, "Favorites"),
        };

        public static List<(string label, string path)> DataFolders(ProfileConfig cfg, UserSettingsExport s, string profilePath)
        {
            var list = new List<(string, string)>();
            bool On(string o)
            {
                switch (o)
                {
                    case "desktop": return cfg.Data.Desktop; case "documents": return cfg.Data.Documents; case "downloads": return cfg.Data.Downloads;
                    case "pictures": return cfg.Data.Pictures; case "music": return cfg.Data.Music; case "videos": return cfg.Data.Videos;
                    case "favorites": return cfg.Data.Favorites;
                }
                return false;
            }
            foreach (var (option, names, fallback) in KnownFolders)
            {
                if (!On(option)) continue;
                string path = null;
                foreach (var n in names) if (s != null && s.ShellFolders.TryGetValue(n, out var p)) { path = p; break; }
                list.Add((fallback, path ?? Path.Combine(profilePath, fallback)));
            }
            foreach (var c in cfg.Data.CustomPaths.Where(x => !string.IsNullOrWhiteSpace(x)))
                list.Add((c, c.Replace("%USERPROFILE%", profilePath).Replace("%userprofile%", profilePath)));
            return list;
        }

        /// <summary>Settings files copied in Copy mode (relative to the profile folder). Folders are copied recursively.</summary>
        public static List<(string label, string rel)> SettingsPaths(SettingsOptions s)
        {
            var l = new List<(string, string)>();
            if (s.OutlookSignatures) l.Add(("Outlook signatures", @"AppData\Roaming\Microsoft\Signatures"));
            if (s.CustomDictionary) l.Add(("Office custom dictionary", @"AppData\Roaming\Microsoft\UProof"));
            if (s.OfficeRecentFiles) l.Add(("Office recent files", @"AppData\Roaming\Microsoft\Office\Recent"));
            if (s.StickyNotes) l.Add(("Sticky Notes", @"AppData\Local\Packages\Microsoft.MicrosoftStickyNotes_8wekyb3d8bbwe\LocalState"));
            if (s.QuickAccess) l.Add(("Quick Access pins", @"AppData\Roaming\Microsoft\Windows\Recent\AutomaticDestinations"));
            if (s.TaskbarPins) l.Add(("Taskbar shortcuts", @"AppData\Roaming\Microsoft\Internet Explorer\Quick Launch\User Pinned"));
            if (s.TeamsBackgrounds)
            {
                l.Add(("Teams backgrounds (classic)", @"AppData\Roaming\Microsoft\Teams\Backgrounds\Uploads"));
                l.Add(("Teams backgrounds", @"AppData\Local\Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams\Backgrounds\Uploads"));
            }
            if (s.Wallpaper) l.Add(("Wallpaper", @"AppData\Roaming\Microsoft\Windows\Themes"));
            return l;
        }

        /// <summary>
        /// Copy a folder with robocopy. Never deletes, never overwrites anything already in the destination,
        /// skips OneDrive cloud-only files (they would be downloaded otherwise). Returns (ok, message).
        /// </summary>
        public static (bool ok, string message, int exitCode) Robocopy(string src, string dst, IEnumerable<string> excludeFiles, string logFile, bool backupMode)
        {
            if (!Directory.Exists(src)) return (true, "not present", 0);
            var xf = string.Join(" ", (excludeFiles ?? Enumerable.Empty<string>()).Select(Proc.Quote));
            var args = $"{Proc.Quote(src.TrimEnd('\\'))} {Proc.Quote(dst.TrimEnd('\\'))} /E /COPY:DAT /DCOPY:T /XJ /XA:O /XC /XN /XO /R:1 /W:1 /MT:8 /NP /NDL /UNILOG+:{Proc.Quote(logFile)}"
                       + (backupMode ? " /B" : "") + (xf.Length > 0 ? " /XF " + xf : "");
            var r = Proc.Run(Proc.Sys("robocopy.exe"), args, 6 * 3600);
            // robocopy: 0-7 success (with nuances), 8+ = some files failed
            if (r.TimedOut) return (false, "timed out", -1);
            if (r.ExitCode >= 8) return (false, $"some files could not be copied (robocopy code {r.ExitCode}) - see {logFile}", r.ExitCode);
            return (true, "copied", r.ExitCode);
        }
    }
}
