using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using Microsoft.Win32;
using MigrationAgent.Core;

namespace MigrationAgent.Migration
{
    internal static class RegistryUtil
    {
        public static void CopyKey(RegistryKey src, RegistryKey dst)
        {
            foreach (var name in src.GetValueNames())
                dst.SetValue(name, src.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames), src.GetValueKind(name));
            foreach (var sub in src.GetSubKeyNames())
                using (var s = src.OpenSubKey(sub))
                using (var d = dst.CreateSubKey(sub))
                    CopyKey(s, d);
        }

        public static void Export(string key, string file)
        {
            var r = Proc.Run(Proc.Sys("reg.exe"), $"export {Proc.Quote(key)} {Proc.Quote(file)} /y", 120);
            if (!r.Ok) throw new Exception($"reg export {key} failed: {r.Output.Trim()}");
        }

        public static void Import(string file)
        {
            var r = Proc.Run(Proc.Sys("reg.exe"), $"import {Proc.Quote(file)}", 120);
            if (!r.Ok) throw new Exception($"reg import failed: {r.Output.Trim()}");
        }

        /// <summary>Save a loaded hive (HKU\SID) to a file. Works while the user is signed in.</summary>
        public static bool SaveHive(string key, string file)
        {
            var r = Proc.Run(Proc.Sys("reg.exe"), $"save {Proc.Quote(key)} {Proc.Quote(file)} /y", 600);
            return r.Ok;
        }

        public static string LoadHive(string hiveFile, string mountName)
        {
            var mount = $@"HKU\{mountName}";
            var r = Proc.Run(Proc.Sys("reg.exe"), $"load {mount} {Proc.Quote(hiveFile)}", 120);
            if (!r.Ok) throw new Exception($"Could not load {Path.GetFileName(hiveFile)}: {r.Output.Trim()}");
            return mountName;
        }

        public static void UnloadHive(string mountName)
        {
            for (var i = 0; i < 10; i++)
            {
                GC.Collect();
                GC.WaitForPendingFinalizers();
                var r = Proc.Run(Proc.Sys("reg.exe"), $@"unload HKU\{mountName}", 60);
                if (r.Ok) return;
                Thread.Sleep(1000 * (i + 1));
            }
            Log.Warn($"Registry hive HKU\\{mountName} could not be unloaded yet; Windows releases it at the next restart.");
        }

        /// <summary>
        /// Give <paramref name="targetSid"/> the same access to every key in the hive that <paramref name="sourceSid"/> has.
        /// Rules are only ever added, never removed, so the original account keeps working (needed for rollback).
        /// </summary>
        public static (int keys, int updated, int errors) MirrorHiveAcl(RegistryKey root, string sourceSid, string targetSid)
        {
            var src = new SecurityIdentifier(sourceSid);
            var dst = new SecurityIdentifier(targetSid);
            int keys = 0, updated = 0, errors = 0;
            void Walk(RegistryKey k, bool isRoot)
            {
                keys++;
                try
                {
                    var acl = k.GetAccessControl(AccessControlSections.Access);
                    var changed = false;
                    var hasTarget = false;
                    foreach (RegistryAccessRule rule in acl.GetAccessRules(true, false, typeof(SecurityIdentifier)))
                        if (rule.IdentityReference.Equals(dst)) hasTarget = true;
                    if (!hasTarget)
                    {
                        foreach (RegistryAccessRule rule in acl.GetAccessRules(true, false, typeof(SecurityIdentifier)))
                        {
                            if (!rule.IdentityReference.Equals(src)) continue;
                            acl.AddAccessRule(new RegistryAccessRule(dst, rule.RegistryRights, rule.InheritanceFlags, rule.PropagationFlags, rule.AccessControlType));
                            changed = true;
                        }
                        if (isRoot && !changed)
                        {
                            acl.AddAccessRule(new RegistryAccessRule(dst, RegistryRights.FullControl, InheritanceFlags.ContainerInherit, PropagationFlags.None, AccessControlType.Allow));
                            changed = true;
                        }
                    }
                    if (changed) { k.SetAccessControl(acl); updated++; }
                }
                catch (Exception e) { errors++; Log.Debug($"ACL {k.Name}: {e.Message}"); }

                string[] subs;
                try { subs = k.GetSubKeyNames(); } catch { errors++; return; }
                foreach (var s in subs)
                {
                    try
                    {
                        using (var sk = k.OpenSubKey(s, RegistryKeyPermissionCheck.ReadWriteSubTree,
                                   RegistryRights.ReadKey | RegistryRights.ChangePermissions | RegistryRights.ReadPermissions))
                            if (sk != null) Walk(sk, false);
                    }
                    catch (Exception e) { errors++; Log.Debug($"open {k.Name}\\{s}: {e.Message}"); }
                }
            }
            Walk(root, true);
            return (keys, updated, errors);
        }
    }
}
