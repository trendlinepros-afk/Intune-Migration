using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Threading;
using MigrationAgent.Core;
using MigrationAgent.Migration;

namespace MigrationAgent
{
    internal static class Installer
    {
        public static int Install()
        {
            Paths.EnsureDirs();
            SecureDataDir();
            var exe = Paths.ExePath;
            var existing = ServiceController.GetServices().FirstOrDefault(s => s.ServiceName == Paths.ServiceName);
            if (existing == null)
            {
                Sc($"create {Paths.ServiceName} binPath= \"\\\"{exe}\\\"\" start= auto obj= LocalSystem DisplayName= \"{Paths.ServiceDisplayName}\"");
            }
            else
            {
                Sc($"config {Paths.ServiceName} binPath= \"\\\"{exe}\\\"\" start= auto obj= LocalSystem");
            }
            Sc($"description {Paths.ServiceName} \"Moves user profiles to Microsoft Entra ID accounts when instructed by your IT provider. Makes no changes until a migration is started.\"");
            Sc($"failure {Paths.ServiceName} reset= 86400 actions= restart/30000/restart/60000/restart/120000");
            using (var sc = new ServiceController(Paths.ServiceName))
            {
                if (sc.Status != ServiceControllerStatus.Running)
                {
                    sc.Start();
                    sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(60));
                }
            }
            Console.WriteLine("Migration agent service installed and running.");
            return 0;
        }

        private static void Sc(string args)
        {
            var r = Proc.Run(Proc.Sys("sc.exe"), args, 60);
            if (!r.Ok) throw new Exception($"sc.exe {args.Split(' ')[0]} failed: {r.Output.Trim()}");
        }

        /// <summary>
        /// ProgramData\MigrationAgent: SYSTEM + Administrators only, except
        ///   ui\    readable by users (progress window), and
        ///   inbox\ where users may create files (the "Start now" button).
        /// </summary>
        public static void SecureDataDir()
        {
            var system = new SecurityIdentifier("S-1-5-18");
            var admins = new SecurityIdentifier("S-1-5-32-544");
            var users = new SecurityIdentifier("S-1-5-32-545");
            const InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;

            var root = new DirectorySecurity();
            root.SetAccessRuleProtection(true, false);
            root.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            root.AddAccessRule(new FileSystemAccessRule(admins, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            root.AddAccessRule(new FileSystemAccessRule(users, FileSystemRights.Traverse, InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(Paths.DataDir, root);

            var ui = Directory.GetAccessControl(Paths.UiDir);
            ui.AddAccessRule(new FileSystemAccessRule(users, FileSystemRights.ReadAndExecute, inherit, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(Paths.UiDir, ui);

            var inbox = Directory.GetAccessControl(Paths.InboxDir);
            inbox.AddAccessRule(new FileSystemAccessRule(users, FileSystemRights.CreateFiles | FileSystemRights.ReadAndExecute, InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(Paths.InboxDir, inbox);

            var handoff = Path.Combine(Paths.DataDir, "handoff");
            Directory.CreateDirectory(handoff);
            var h = Directory.GetAccessControl(handoff);
            h.AddAccessRule(new FileSystemAccessRule(users, FileSystemRights.Traverse, InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(handoff, h);
        }

        /// <summary>Copy this exe and its libraries to a temp folder and run a mode from there (so the install folder can be replaced/removed).</summary>
        public static void RunDetached(string args)
        {
            var tmp = Path.Combine(Path.GetTempPath(), "ima-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(tmp);
            foreach (var f in Directory.GetFiles(Paths.InstallDir))
                File.Copy(f, Path.Combine(tmp, Path.GetFileName(f)), true);
            Process.Start(new ProcessStartInfo(Path.Combine(tmp, "MigrationAgent.exe"), args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = tmp });
        }
    }

    internal static class Updater
    {
        public static void Begin(string zip, string version)
        {
            var staging = Path.Combine(Paths.UpdatesDir, version);
            if (Directory.Exists(staging)) Directory.Delete(staging, true);
            ZipFile.ExtractToDirectory(zip, staging);
            if (!File.Exists(Path.Combine(staging, "MigrationAgent.exe"))) throw new Exception("Update package does not contain MigrationAgent.exe");
            Log.Info($"Update {version} staged - handing over to the updater");
            Reporter.FlushLogs();
            Installer.RunDetached($"apply-update \"{staging}\" \"{Paths.InstallDir}\"");
        }

        /// <summary>Runs from a temp copy: stop service, swap files (keeping the previous version), start, roll back if it does not come up.</summary>
        public static int Apply(string staging, string installDir)
        {
            var prev = Path.Combine(Paths.UpdatesDir, "previous");
            try
            {
                StopService();
                if (Directory.Exists(prev)) Directory.Delete(prev, true);
                Directory.CreateDirectory(prev);
                foreach (var f in Directory.GetFiles(installDir)) File.Copy(f, Path.Combine(prev, Path.GetFileName(f)), true);
                foreach (var f in Directory.GetFiles(staging)) CopyWithRetry(f, Path.Combine(installDir, Path.GetFileName(f)));
                if (StartService(TimeSpan.FromSeconds(90))) { Log.Info("Update applied"); return 0; }
                throw new Exception("service did not start after update");
            }
            catch (Exception e)
            {
                Log.Error("Update failed - restoring previous version", e);
                try
                {
                    StopService();
                    foreach (var f in Directory.GetFiles(prev)) CopyWithRetry(f, Path.Combine(installDir, Path.GetFileName(f)));
                }
                catch (Exception re) { Log.Error("Restore after failed update", re); }
                StartService(TimeSpan.FromSeconds(90));
                return 1;
            }
        }

        private static void CopyWithRetry(string src, string dst)
        {
            for (var i = 0; ; i++)
            {
                try { File.Copy(src, dst, true); return; }
                catch when (i < 10) { Thread.Sleep(1000); }
            }
        }

        public static void StopService()
        {
            using (var sc = new ServiceController(Paths.ServiceName))
            {
                try
                {
                    if (sc.Status != ServiceControllerStatus.Stopped)
                    {
                        sc.Stop();
                        sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(60));
                    }
                }
                catch (InvalidOperationException) { /* not installed */ }
            }
            foreach (var p in Process.GetProcessesByName("MigrationAgent"))
                try { if (p.Id != Process.GetCurrentProcess().Id && !p.MainModule.FileName.StartsWith(Path.GetTempPath(), StringComparison.OrdinalIgnoreCase)) p.Kill(); } catch { }
        }

        private static bool StartService(TimeSpan wait)
        {
            try
            {
                using (var sc = new ServiceController(Paths.ServiceName))
                {
                    sc.Start();
                    sc.WaitForStatus(ServiceControllerStatus.Running, wait);
                    Thread.Sleep(10000);
                    sc.Refresh();
                    return sc.Status == ServiceControllerStatus.Running;
                }
            }
            catch (Exception e) { Log.Error("Starting service", e); return false; }
        }
    }

    internal static class Uninstaller
    {
        public static void Begin(AgentConfig cfg, string reason)
        {
            Log.Info($"Uninstalling agent: {reason}");
            Reporter.Flush();
            Reporter.FlushLogs();
            Installer.RunDetached($"self-uninstall");
        }

        /// <summary>Runs from a temp copy. Safety backups and logs are always kept.</summary>
        public static int Run()
        {
            var cfg = AgentConfig.Load();
            try
            {
                Updater.StopService();
                Proc.Run(Proc.Sys("sc.exe"), $"delete {Paths.ServiceName}", 60);
                try { ProfileOps.ClearSignInNotice(); } catch { }

                // remove the recovery admin unless the last migration failed (then it may be the only way in)
                var lastFailed = false;
                try
                {
                    var backups = Path.Combine(Paths.DataDir, "backups");
                    var latest = Directory.Exists(backups) ? Directory.GetDirectories(backups).Select(d => Path.Combine(d, "journal.json")).Where(File.Exists)
                        .Select(f => J.Deserialize<Journal>(File.ReadAllText(f))).OrderByDescending(j => j.StartedUtc).FirstOrDefault() : null;
                    lastFailed = latest?.Status == "failed";
                }
                catch { }
                if (!lastFailed) JoinOps.RemoveRecoveryAdmin();

                var installDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "MigrationAgent");
                for (var i = 0; i < 10 && Directory.Exists(installDir); i++)
                {
                    try { Directory.Delete(installDir, true); } catch { Thread.Sleep(1000); }
                }
                foreach (var d in new[] { Paths.UpdatesDir, Paths.PackagesDir, Paths.UiDir, Paths.InboxDir, Path.Combine(Paths.DataDir, "handoff") })
                    try { if (Directory.Exists(d)) Directory.Delete(d, true); } catch { }

                if (cfg != null)
                {
                    try
                    {
                        new PortalClient(cfg.ServerUrl, cfg.DeviceId, cfg.AgentKey).Post("/api/agent/uninstalled",
                            new { backupsKept = Directory.Exists(Path.Combine(Paths.DataDir, "backups")), message = lastFailed ? "Agent removed (recovery admin kept because the last migration failed)" : "Agent removed" });
                    }
                    catch (Exception e) { Log.Warn("Could not tell the portal about the uninstall: " + e.Message); }
                }
                foreach (var f in new[] { Paths.ConfigFile, Paths.EnrollFile, Paths.JournalFile, Paths.ProcessedCommandsFile })
                    try { if (File.Exists(f)) File.Delete(f); } catch { }
                try { if (Directory.Exists(Paths.StateDir)) Directory.Delete(Paths.StateDir, true); } catch { }
                Log.Info("Agent uninstalled. Safety backups and logs were kept in " + Paths.DataDir);
                return 0;
            }
            catch (Exception e)
            {
                Log.Error("Uninstall failed", e);
                return 1;
            }
        }
    }
}
