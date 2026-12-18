using System;
using System.Collections.Generic;
using System.DirectoryServices;
using System.IO;
using System.Linq;
using System.Management;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Threading;
using Microsoft.Win32;
using MigrationAgent.Core;

namespace MigrationAgent.Migration
{
    internal static class JoinOps
    {
        // ---------------- leaving the old directory ----------------

        /// <summary>Leave the Active Directory domain without needing domain credentials. The AD computer object is left in place.</summary>
        public static void LeaveDomain()
        {
            using (var s = new ManagementObjectSearcher("SELECT * FROM Win32_ComputerSystem"))
                foreach (ManagementObject cs in s.Get())
                {
                    var inParams = cs.GetMethodParameters("UnjoinDomainOrWorkgroup");
                    inParams["Password"] = null;
                    inParams["UserName"] = null;
                    inParams["FUnjoinOptions"] = 0; // do not disable/delete the computer account (no credentials needed)
                    var res = cs.InvokeMethod("UnjoinDomainOrWorkgroup", inParams, null);
                    var rc = Convert.ToInt32(res["ReturnValue"]);
                    if (rc != 0) throw new Exception($"Leaving the domain failed (error {rc})");
                    Log.Info("Left the Active Directory domain (takes effect after restart)");
                    return;
                }
        }

        /// <summary>Leave the old Entra ID tenant and remove its Intune enrollment, after backing up the enrollment registry.</summary>
        public static void LeaveEntra(string safetyDir)
        {
            var dir = Path.Combine(safetyDir, "registry");
            Directory.CreateDirectory(dir);
            try { RegistryUtil.Export(@"HKLM\SOFTWARE\Microsoft\Enrollments", Path.Combine(dir, "Enrollments.reg")); } catch { }
            foreach (var id in MdmEnrollmentIds()) RemoveMdmEnrollment(id);
            var r = Proc.Run(Proc.Sys("dsregcmd.exe"), "/leave", 300);
            Log.Info("dsregcmd /leave: " + (r.Output ?? "").Trim());
            var js = SystemInfo.GetJoinState();
            if (js.EntraJoined) throw new Exception("The computer is still joined to the old Entra ID tenant after leaving");
        }

        public static List<string> MdmEnrollmentIds()
        {
            var ids = new List<string>();
            using (var k = SystemInfo.Hklm.OpenSubKey(@"SOFTWARE\Microsoft\Enrollments"))
            {
                if (k == null) return ids;
                foreach (var sub in k.GetSubKeyNames())
                    using (var e = k.OpenSubKey(sub))
                        if ((e?.GetValue("ProviderID") as string) == "MS DM Server") ids.Add(sub);
            }
            return ids;
        }

        public static bool IsMdmEnrolled(out string upn)
        {
            upn = null;
            using (var k = SystemInfo.Hklm.OpenSubKey(@"SOFTWARE\Microsoft\Enrollments"))
            {
                if (k == null) return false;
                foreach (var sub in k.GetSubKeyNames())
                    using (var e = k.OpenSubKey(sub))
                    {
                        if ((e?.GetValue("ProviderID") as string) != "MS DM Server") continue;
                        var state = e.GetValue("EnrollmentState");
                        if (state is int st && st == 1) { upn = e.GetValue("UPN") as string; return true; }
                    }
            }
            return false;
        }

        private static void RemoveMdmEnrollment(string id)
        {
            Log.Info($"Removing old MDM enrollment {id}");
            Proc.PowerShell($@"Get-ScheduledTask -TaskPath '\Microsoft\Windows\EnterpriseMgmt\{id}\*' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue", 120);
            foreach (var key in new[]
            {
                $@"SOFTWARE\Microsoft\Enrollments\{id}", $@"SOFTWARE\Microsoft\Enrollments\Status\{id}",
                $@"SOFTWARE\Microsoft\EnterpriseResourceManager\Tracked\{id}", $@"SOFTWARE\Microsoft\PolicyManager\AdmxInstalled\{id}",
                $@"SOFTWARE\Microsoft\PolicyManager\Providers\{id}", $@"SOFTWARE\Microsoft\Provisioning\OMADM\Accounts\{id}",
                $@"SOFTWARE\Microsoft\Provisioning\OMADM\Logger\{id}", $@"SOFTWARE\Microsoft\Provisioning\OMADM\Sessions\{id}",
            })
            {
                try { using (var h = SystemInfo.Hklm) h.DeleteSubKeyTree(key, false); } catch (Exception e) { Log.Debug($"delete {key}: {e.Message}"); }
            }
        }

        // ---------------- joining the new tenant ----------------

        public static void InstallProvisioningPackage(string ppkgPath)
        {
            var script = $@"Install-ProvisioningPackage -PackagePath '{ppkgPath.Replace("'", "''")}' -ForceInstall -QuietInstall | Out-String";
            var r = Proc.PowerShell(script, 900);
            Log.Info("Install-ProvisioningPackage: " + (r.Output ?? "").Trim());
            if (!r.Ok) throw new Exception("The provisioning package could not be applied: " + Last(r.Output));
        }

        public static JoinState WaitForEntraJoin(TimeSpan timeout, Action<string> progress)
        {
            var until = DateTime.UtcNow + timeout;
            JoinState js;
            while (true)
            {
                js = SystemInfo.GetJoinState();
                if (js.EntraJoined) return js;
                if (DateTime.UtcNow > until) return js;
                progress($"Waiting for Entra ID join to complete ({(int)(until - DateTime.UtcNow).TotalMinutes} min left)");
                Thread.Sleep(15000);
            }
        }

        public static bool WaitForMdm(TimeSpan timeout)
        {
            var until = DateTime.UtcNow + timeout;
            while (DateTime.UtcNow < until)
            {
                if (IsMdmEnrolled(out _)) return true;
                Thread.Sleep(15000);
            }
            return IsMdmEnrolled(out _);
        }

        public static string EscrowBitLocker()
        {
            var script = @"
$v = Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction SilentlyContinue
if (-not $v -or $v.ProtectionStatus -ne 'On') { 'BitLocker is not enabled on the system drive'; exit 0 }
$kp = $v.KeyProtector | Where-Object { $_.KeyProtectorType -eq 'RecoveryPassword' } | Select-Object -First 1
if (-not $kp) { 'No recovery password protector found'; exit 0 }
BackupToAAD-BitLockerKeyProtector -MountPoint $env:SystemDrive -KeyProtectorId $kp.KeyProtectorId | Out-Null
'Recovery key backed up to Entra ID'";
            var r = Proc.PowerShell(script, 300);
            if (!r.Ok) throw new Exception(Last(r.Output));
            return Last(r.Output);
        }

        // ---------------- recovery admin ----------------
        public const string RecoveryAdminName = "MigrationRecovery";

        public static string CreateRecoveryAdmin()
        {
            var password = RandomPassword(20);
            using (var machine = new DirectoryEntry($"WinNT://{Environment.MachineName},computer"))
            {
                DirectoryEntry user = null;
                try { user = machine.Children.Find(RecoveryAdminName, "user"); } catch { }
                if (user == null)
                {
                    user = machine.Children.Add(RecoveryAdminName, "user");
                    user.Invoke("SetPassword", password);
                    user.Properties["Description"].Value = "Temporary account created by the migration agent. Removed after migration.";
                    user.Properties["UserFlags"].Value = 0x10000 | 0x0040; // DONT_EXPIRE_PASSWD | PASSWD_CANT_CHANGE
                    user.CommitChanges();
                }
                else
                {
                    user.Invoke("SetPassword", password);
                    user.CommitChanges();
                }
                var adminsName = new SecurityIdentifier("S-1-5-32-544").Translate(typeof(NTAccount)).Value.Split('\\').Last();
                using (var group = machine.Children.Find(adminsName, "group"))
                {
                    try { group.Invoke("Add", user.Path); } catch (System.Reflection.TargetInvocationException) { /* already a member */ }
                }
                user.Dispose();
            }
            // hide from the sign-in screen so end users are not confused by it
            using (var k = SystemInfo.Hklm.CreateSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList"))
                k.SetValue(RecoveryAdminName, 0, RegistryValueKind.DWord);
            return password;
        }

        public static void RemoveRecoveryAdmin()
        {
            using (var machine = new DirectoryEntry($"WinNT://{Environment.MachineName},computer"))
            {
                try
                {
                    var u = machine.Children.Find(RecoveryAdminName, "user");
                    machine.Children.Remove(u);
                    Log.Info("Removed the temporary recovery admin account");
                }
                catch { }
            }
            try
            {
                using (var k = SystemInfo.Hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList", true))
                    k?.DeleteValue(RecoveryAdminName, false);
            }
            catch { }
        }

        private static string RandomPassword(int len)
        {
            const string upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", lower = "abcdefghijkmnpqrstuvwxyz", digits = "23456789", sym = "!#%+=?@";
            var all = upper + lower + digits + sym;
            var bytes = new byte[len];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            var chars = bytes.Select(b => all[b % all.Length]).ToArray();
            chars[0] = upper[bytes[0] % upper.Length]; chars[1] = lower[bytes[1] % lower.Length];
            chars[2] = digits[bytes[2] % digits.Length]; chars[3] = sym[bytes[3] % sym.Length];
            return new string(chars);
        }

        private static string Last(string output)
        {
            var lines = (output ?? "").Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).ToList();
            return lines.Count == 0 ? "" : string.Join(" ", lines.Skip(Math.Max(0, lines.Count - 3)));
        }
    }
}
