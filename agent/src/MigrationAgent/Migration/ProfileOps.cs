using System;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using Microsoft.Win32;
using MigrationAgent.Core;

namespace MigrationAgent.Migration
{
    /// <summary>
    /// In-place profile reassignment: the existing profile folder is handed to the new account by
    ///   1. adding the new account to the folder and registry hive permissions (old permissions are kept), and
    ///   2. pointing the new account's ProfileList entry at the existing folder.
    /// No file is moved, copied or deleted. Every registry change is backed up first and can be reversed.
    /// </summary>
    internal static class ProfileOps
    {
        public static string MigratedSuffix => ".migrated";

        public static bool IsHiveLoaded(string sid)
        {
            using (var k = Registry.Users.OpenSubKey(sid)) return k != null;
        }

        public static string ProfilePathFor(string sid)
        {
            using (var k = SystemInfo.Hklm.OpenSubKey($@"{SystemInfo.ProfileListKey}\{sid}"))
                return k == null ? null : Environment.ExpandEnvironmentVariables(k.GetValue("ProfileImagePath") as string ?? "");
        }

        public static bool SamePath(string a, string b) =>
            a != null && b != null && string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);

        /// <summary>Back up everything reassignment touches. Safe to call while the user is signed in.</summary>
        public static void BackupRegistry(UserMapping m, string safetyDir)
        {
            var dir = Path.Combine(safetyDir, "registry");
            Directory.CreateDirectory(dir);
            RegistryUtil.Export($@"HKLM\{SystemInfo.ProfileListKey}", Path.Combine(dir, "ProfileList.reg"));
            try { RegistryUtil.Export(@"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileGuid", Path.Combine(dir, "ProfileGuid.reg")); } catch { }
            try { RegistryUtil.Export(@"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Authentication\LogonUI", Path.Combine(dir, "LogonUI.reg")); } catch { }
            RegistryUtil.Export($@"HKLM\{SystemInfo.ProfileListKey}\{m.SourceSid}", Path.Combine(dir, $"ProfileList-{m.SourceSid}.reg"));

            var hives = Path.Combine(safetyDir, "hives", m.SourceSid);
            Directory.CreateDirectory(hives);
            var path = m.SourcePath;
            if (IsHiveLoaded(m.SourceSid))
            {
                if (!RegistryUtil.SaveHive($@"HKU\{m.SourceSid}", Path.Combine(hives, "NTUSER.DAT")))
                    throw new Exception("Could not save a copy of the user's registry (NTUSER.DAT)");
                RegistryUtil.SaveHive($@"HKU\{m.SourceSid}_Classes", Path.Combine(hives, "UsrClass.dat"));
            }
            else
            {
                File.Copy(Path.Combine(path, "NTUSER.DAT"), Path.Combine(hives, "NTUSER.DAT"), true);
                var cls = Path.Combine(path, @"AppData\Local\Microsoft\Windows\UsrClass.dat");
                if (File.Exists(cls)) File.Copy(cls, Path.Combine(hives, "UsrClass.dat"), true);
            }
            var acl = Proc.Run(Proc.Sys("icacls.exe"), $"{Proc.Quote(path)} /save {Proc.Quote(Path.Combine(hives, "root-acl.txt"))} /C", 120);
            if (!acl.Ok) Log.Debug("icacls /save: " + acl.Output);
        }

        public static void Reassign(UserMapping m, Action<string> progress)
        {
            Win32Privileges();
            var path = m.SourcePath;
            var currentSourcePath = ProfilePathFor(m.SourceSid);
            var currentTargetPath = ProfilePathFor(m.TargetSid);
            var alreadyPointed = SamePath(currentTargetPath, path);

            if (!Directory.Exists(path)) throw new Exception($"Profile folder {path} does not exist");
            if (!File.Exists(Path.Combine(path, "NTUSER.DAT"))) throw new Exception($"{path} has no NTUSER.DAT - not a valid profile");
            if (currentSourcePath != null && !SamePath(currentSourcePath, path))
                throw new Exception($"The profile for {m.SourceUsername} now points at {currentSourcePath}, not {path}. Run a new readiness check.");
            if (currentSourcePath == null && !alreadyPointed)
                throw new Exception($"No profile registration found for {m.SourceUsername}");
            if (IsHiveLoaded(m.SourceSid)) throw new Exception($"{m.SourceUsername} is still signed in (profile is in use)");
            if (IsHiveLoaded(m.TargetSid)) throw new Exception($"{m.TargetUpn} is already signed in on this computer");

            // A different profile already exists for the new account (it signed in before migration):
            // set its registration aside (its folder is kept untouched) so the old profile can be used.
            if (currentTargetPath != null && !alreadyPointed)
            {
                Log.Warn($"{m.TargetUpn} already had a profile at {currentTargetPath}. Keeping that folder untouched and setting its registration aside.");
                MoveKey($@"{SystemInfo.ProfileListKey}\{m.TargetSid}", $@"{SystemInfo.ProfileListKey}\{m.TargetSid}.premigration-{DateTime.UtcNow:yyyyMMddHHmmss}");
            }

            // 1) registry hives
            progress("Updating registry permissions");
            MirrorHive(Path.Combine(path, "NTUSER.DAT"), m, "IMA_NTUSER");
            var cls = Path.Combine(path, @"AppData\Local\Microsoft\Windows\UsrClass.dat");
            if (File.Exists(cls)) MirrorHive(cls, m, "IMA_CLASSES");

            // 2) file permissions: add the new account to the whole tree (existing permissions are kept)
            progress("Updating file permissions - this can take a while on large profiles");
            GrantTree(path, m.TargetSid);

            // 3) profile registration (fast, last, so a sign-in during step 2 cannot create a second profile... the
            //    LogonUI notice discourages sign-in meanwhile)
            progress("Registering profile with the new account");
            if (!alreadyPointed)
            {
                using (var pl = SystemInfo.Hklm.OpenSubKey(SystemInfo.ProfileListKey, true))
                {
                    using (var src = pl.OpenSubKey(m.SourceSid))
                    using (var dst = pl.CreateSubKey(m.TargetSid))
                    {
                        RegistryUtil.CopyKey(src, dst);
                        dst.SetValue("Sid", Sids.ToBinary(m.TargetSid), RegistryValueKind.Binary);
                        dst.SetValue("State", 0, RegistryValueKind.DWord);
                        dst.SetValue("ProfileImagePath", path, RegistryValueKind.ExpandString);
                        if (dst.GetValue("Guid") != null) dst.DeleteValue("Guid", false);
                        foreach (var v in new[] { "RefCount", "LocalProfileLoadTimeHigh", "LocalProfileLoadTimeLow", "LocalProfileUnloadTimeHigh", "LocalProfileUnloadTimeLow" })
                            if (dst.GetValue(v) != null) dst.DeleteValue(v, false);
                    }
                }
                // keep the old registration under a name Windows ignores (restored on rollback)
                MoveKey($@"{SystemInfo.ProfileListKey}\{m.SourceSid}", $@"{SystemInfo.ProfileListKey}\{m.SourceSid}{MigratedSuffix}");
            }
            else if (currentSourcePath != null)
            {
                // an earlier attempt registered the new account but stopped before setting the old registration aside
                MoveKey($@"{SystemInfo.ProfileListKey}\{m.SourceSid}", $@"{SystemInfo.ProfileListKey}\{m.SourceSid}{MigratedSuffix}");
            }
            if (!SamePath(ProfilePathFor(m.TargetSid), path)) throw new Exception("Verification failed: new profile registration does not point at the profile folder");
        }

        private static void MirrorHive(string file, UserMapping m, string mountName)
        {
            // a stale mount from an earlier interrupted attempt (the handle must be closed before unloading)
            bool stale;
            using (var k = Registry.Users.OpenSubKey(mountName)) stale = k != null;
            if (stale) RegistryUtil.UnloadHive(mountName);
            RegistryUtil.LoadHive(file, mountName);
            try
            {
                (int keys, int updated, int errors) r;
                using (var root = Registry.Users.OpenSubKey(mountName, RegistryKeyPermissionCheck.ReadWriteSubTree,
                           RegistryRights.ReadKey | RegistryRights.ChangePermissions | RegistryRights.ReadPermissions))
                    r = RegistryUtil.MirrorHiveAcl(root, m.SourceSid, m.TargetSid);
                Log.Info($"{Path.GetFileName(file)}: {r.keys} keys checked, {r.updated} updated, {r.errors} skipped");
                if (r.keys > 0 && r.errors > r.keys / 10) throw new Exception($"Too many registry permission errors in {Path.GetFileName(file)} ({r.errors})");
            }
            finally { RegistryUtil.UnloadHive(mountName); }
            // file ACL on the hive files themselves
            var g = Proc.Run(Proc.Sys("icacls.exe"), $"{Proc.Quote(file)} /grant *{m.TargetSid}:F /C /Q", 120);
            if (!g.Ok) throw new Exception($"Could not set permissions on {Path.GetFileName(file)}: {g.Output.Trim()}");
        }

        public static void GrantTree(string path, string sid)
        {
            var r = Proc.Run(Proc.Sys("icacls.exe"), $"{Proc.Quote(path)} /grant *{sid}:(OI)(CI)F /T /C /Q", 4 * 3600);
            if (r.TimedOut) throw new Exception("Timed out while updating file permissions");
            var failures = (r.Output ?? "").Split('\n').Where(l => l.Contains(":") && !l.TrimStart().StartsWith("Successfully", StringComparison.OrdinalIgnoreCase) && l.Trim().Length > 0).ToList();
            if (r.ExitCode != 0 || failures.Count > 0)
            {
                Log.Warn($"icacls reported {failures.Count} item(s) it could not update; retrying those with ownership fix-up");
                foreach (var line in failures.Take(500))
                {
                    var item = line.Substring(0, line.LastIndexOf(':')).Trim();
                    if (!File.Exists(item) && !Directory.Exists(item)) continue;
                    Proc.Run(Proc.Sys("icacls.exe"), $"{Proc.Quote(item)} /setowner *S-1-5-18 /C /Q", 60);
                    var g = Proc.Run(Proc.Sys("icacls.exe"), $"{Proc.Quote(item)} /grant *{sid}:F /C /Q", 60);
                    if (!g.Ok) Log.Warn($"Could not grant access to {item}");
                }
            }
            Proc.Run(Proc.Sys("icacls.exe"), $"{Proc.Quote(path)} /setowner *{sid} /C /Q", 120);
        }

        public static void MoveKey(string fromRel, string toRel)
        {
            using (var hklm = SystemInfo.Hklm)
            {
                using (var src = hklm.OpenSubKey(fromRel))
                {
                    if (src == null) return;
                    using (var dst = hklm.CreateSubKey(toRel)) RegistryUtil.CopyKey(src, dst);
                }
                hklm.DeleteSubKeyTree(fromRel, false);
            }
        }

        /// <summary>Undo a reassignment. Never touches files.</summary>
        public static string Rollback(UserMapping m, string safetyDir)
        {
            var path = m.SourcePath;
            var targetPath = ProfilePathFor(m.TargetSid);
            if (IsHiveLoaded(m.TargetSid)) throw new Exception($"{m.TargetUpn} is signed in. Sign them out (or restart) and roll back again.");
            using (var hklm = SystemInfo.Hklm)
            {
                var migratedRel = $@"{SystemInfo.ProfileListKey}\{m.SourceSid}{MigratedSuffix}";
                using (var src = hklm.OpenSubKey($@"{SystemInfo.ProfileListKey}\{m.SourceSid}"))
                using (var mig = hklm.OpenSubKey(migratedRel))
                {
                    if (src == null)
                    {
                        if (mig != null) { mig.Dispose(); MoveKey(migratedRel, $@"{SystemInfo.ProfileListKey}\{m.SourceSid}"); }
                        else
                        {
                            var reg = Path.Combine(safetyDir, "registry", $"ProfileList-{m.SourceSid}.reg");
                            if (!File.Exists(reg)) throw new Exception("No backup of the original profile registration was found");
                            RegistryUtil.Import(reg);
                        }
                    }
                }
                if (targetPath != null && SamePath(targetPath, path))
                    hklm.DeleteSubKeyTree($@"{SystemInfo.ProfileListKey}\{m.TargetSid}", false);
            }
            // the new account had its own profile before migration and Reassign set its registration aside: put it back
            if (ProfilePathFor(m.TargetSid) == null)
            {
                string aside;
                using (var pl = SystemInfo.Hklm.OpenSubKey(SystemInfo.ProfileListKey))
                    aside = pl?.GetSubKeyNames().Where(n => n.StartsWith(m.TargetSid + ".premigration-", StringComparison.OrdinalIgnoreCase))
                        .OrderByDescending(n => n, StringComparer.Ordinal).FirstOrDefault();
                if (aside != null) MoveKey($@"{SystemInfo.ProfileListKey}\{aside}", $@"{SystemInfo.ProfileListKey}\{m.TargetSid}");
            }
            if (!SamePath(ProfilePathFor(m.SourceSid), path)) throw new Exception("Rollback verification failed");
            return $"{m.SourceUsername} points at {path} again";
        }

        public static void SetLastLoggedOnUser(UserMapping m)
        {
            using (var k = SystemInfo.Hklm.CreateSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Authentication\LogonUI"))
            {
                k.SetValue("LastLoggedOnUser", $@"AzureAD\{m.TargetUpn}");
                k.SetValue("LastLoggedOnSAMUser", $@"AzureAD\{m.TargetUpn}");
                k.SetValue("LastLoggedOnDisplayName", m.TargetUpn);
                k.SetValue("LastLoggedOnUserSID", m.TargetSid);
                k.SetValue("SelectedUserSID", m.TargetSid);
            }
        }

        private const string PolicyKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System";

        /// <summary>Show a notice on the sign-in screen while the profile is being moved. Previous values are saved and restored.</summary>
        public static void SetSignInNotice(string caption, string text)
        {
            using (var k = SystemInfo.Hklm.CreateSubKey(PolicyKey))
            {
                var saved = Path.Combine(Paths.StateDir, "legalnotice.json");
                if (!File.Exists(saved))
                    Fs.WriteAllTextAtomic(saved, J.Serialize(new { caption = k.GetValue("legalnoticecaption") as string, text = k.GetValue("legalnoticetext") as string }));
                k.SetValue("legalnoticecaption", caption);
                k.SetValue("legalnoticetext", text);
            }
        }

        public static void ClearSignInNotice()
        {
            var saved = Path.Combine(Paths.StateDir, "legalnotice.json");
            if (!File.Exists(saved)) return;
            var prev = Newtonsoft.Json.Linq.JObject.Parse(File.ReadAllText(saved));
            using (var k = SystemInfo.Hklm.CreateSubKey(PolicyKey))
            {
                k.SetValue("legalnoticecaption", (string)prev["caption"] ?? "");
                k.SetValue("legalnoticetext", (string)prev["text"] ?? "");
            }
            File.Delete(saved);
        }

        private static void Win32Privileges() => Native.Win32.EnableBackupRestorePrivileges();
    }
}
