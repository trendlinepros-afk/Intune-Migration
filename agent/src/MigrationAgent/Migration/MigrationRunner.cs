using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using MigrationAgent.Core;
using MigrationAgent.Native;
using MigrationAgent.Ui;

namespace MigrationAgent.Migration
{
    internal enum Outcome { Succeeded, Warning, Skipped, Reboot, Wait }

    internal sealed class StepResult
    {
        public Outcome Outcome;
        public string Message;
        public object Details;
        public static StepResult Ok(string m, object d = null) => new StepResult { Outcome = Outcome.Succeeded, Message = m, Details = d };
        public static StepResult Warn(string m, object d = null) => new StepResult { Outcome = Outcome.Warning, Message = m, Details = d };
        public static StepResult Skip(string m) => new StepResult { Outcome = Outcome.Skipped, Message = m };
        public static StepResult Reboot(string m) => new StepResult { Outcome = Outcome.Reboot, Message = m };
        public static StepResult Wait(string m) => new StepResult { Outcome = Outcome.Wait, Message = m };
    }

    /// <summary>
    /// Runs a migration as a resumable sequence of steps. Rules that keep user data safe:
    ///  - no step deletes or moves user files;
    ///  - every registry change is preceded by a backup;
    ///  - any failure stops the migration, undoes the profile reassignment if it had started, and reports why;
    ///  - progress is persisted after every step and resumes after a restart.
    /// </summary>
    internal sealed class MigrationRunner
    {
        private readonly Journal _j;
        private readonly PortalClient _portal;
        private readonly CancellationToken _stop;
        private ProfileConfig Cfg => _j.Payload.Profile;

        public MigrationRunner(Journal j, PortalClient portal, CancellationToken stop)
        {
            _j = j; _portal = portal; _stop = stop;
        }

        public static bool IsRunning { get; private set; }

        /// <summary>Run until finished, a restart is needed, or it is waiting for the user to sign in.</summary>
        public void Run()
        {
            IsRunning = true;
            Log.CurrentMigrationId = _j.MigrationId;
            try
            {
                // A restart was requested but has not happened yet (still the same boot): ask again after a few minutes
                if (_j.RebootAfterStep != null && _j.Get("bootTime") == BootTimeKey())
                {
                    var requested = DateTime.Parse(_j.Get("rebootRequestedUtc") ?? DateTime.UtcNow.ToString("o")).ToUniversalTime();
                    if (DateTime.UtcNow - requested > TimeSpan.FromMinutes(5))
                    {
                        _j.Set("rebootRequestedUtc", DateTime.UtcNow.ToString("o"));
                        Restart("Restart did not happen yet - trying again");
                    }
                    return;
                }
                // Coming back from a restart that a step asked for
                if (_j.RebootAfterStep != null)
                {
                    var key = _j.RebootAfterStep;
                    _j.RebootAfterStep = null;
                    // reassign_profile asks for a restart *instead of* doing its work (the old profile was still in use):
                    // it must run again, never be marked done
                    if (key == "reassign_profile") _j.Save();
                    else Finish(key, StepResult.Ok(key == "restart" ? "Restarted" : _j.Step(key).Message + " (restarted)"));
                }
                ReportStatus(_j.Status == "awaiting_logon" ? "awaiting_logon" : "running");

                while (!_stop.IsCancellationRequested)
                {
                    var key = _j.NextStep;
                    if (key == null) { Complete(); return; }
                    if (_j.Step(key).Status == "failed") return;
                    Begin(key);
                    StepResult res;
                    try { res = Execute(key); }
                    catch (Exception e)
                    {
                        Fail(key, e);
                        return;
                    }
                    if (res.Outcome == Outcome.Wait)
                    {
                        UpdateStep(key, "running", res.Message);
                        return; // the agent loop calls Run() again when the condition is met
                    }
                    if (res.Outcome == Outcome.Reboot)
                    {
                        _j.RebootAfterStep = key;
                        _j.RebootCount++;
                        if (_j.RebootCount > 5) { Fail(key, new Exception("Too many restarts - stopping to be safe")); return; }
                        UpdateStep(key, "running", res.Message);
                        _j.Data["bootTime"] = BootTimeKey();
                        _j.Data["rebootRequestedUtc"] = DateTime.UtcNow.ToString("o");
                        _j.Save();
                        Reporter.Flush();
                        Restart(res.Message);
                        return;
                    }
                    Finish(key, res);
                }
            }
            finally
            {
                IsRunning = false;
            }
        }

        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        private static extern ulong GetTickCount64();

        /// <summary>Identifies the current boot (boot time to the minute), to tell whether a requested restart has happened.</summary>
        private static string BootTimeKey()
        {
            try
            {
                using (var q = new System.Management.ManagementObjectSearcher("SELECT LastBootUpTime FROM Win32_OperatingSystem"))
                    foreach (System.Management.ManagementObject o in q.Get()) return (string)o["LastBootUpTime"];
            }
            catch { }
            // fallback: boot time rounded to 10 minutes (avoids jitter at a boundary being mistaken for a restart)
            var boot = DateTime.UtcNow.AddMilliseconds(-(double)GetTickCount64());
            return new DateTime(boot.Year, boot.Month, boot.Day, boot.Hour, boot.Minute / 10 * 10, 0).ToString("yyyyMMddHHmm");
        }

        // ------------------------------------------------------------------ plumbing
        private void Begin(string key)
        {
            var s = _j.Step(key);
            s.Status = "running";
            s.StartedUtc = s.StartedUtc ?? DateTime.UtcNow;
            _j.Save();
            Log.Info($"Step: {Journal.StepNames[key]}");
            Reporter.Enqueue($"/api/agent/migrations/{_j.MigrationId}/step", new { key, status = "running", message = s.Message ?? "" });
            UiStatus.Publish(_j, UiPhase(), Journal.StepNames[key]);
        }

        private void UpdateStep(string key, string status, string message, object details = null)
        {
            var s = _j.Step(key);
            s.Status = status;
            s.Message = message ?? "";
            if (status != "running") s.FinishedUtc = DateTime.UtcNow;
            _j.Save();
            Reporter.Enqueue($"/api/agent/migrations/{_j.MigrationId}/step", new { key, status, message = s.Message, details });
            UiStatus.Publish(_j, UiPhase(), message);
        }

        private void Progress(string key, string message)
        {
            Log.Info($"  {message}");
            UpdateStep(key, "running", message);
        }

        private void Finish(string key, StepResult r)
        {
            var status = r.Outcome == Outcome.Warning ? "warning" : r.Outcome == Outcome.Skipped ? "skipped" : "succeeded";
            if (r.Outcome == Outcome.Warning) Log.Warn($"{Journal.StepNames[key]}: {r.Message}");
            else Log.Info($"{Journal.StepNames[key]}: {r.Message}");
            UpdateStep(key, status, r.Message, r.Details);
        }

        private string UiPhase() => _j.Status == "awaiting_logon" ? "waiting_logon" : _j.Step("post_logon").Status == "running" ? "post_logon" : "running";

        private void ReportStatus(string status, string error = null, object summary = null)
        {
            Reporter.Enqueue($"/api/agent/migrations/{_j.MigrationId}/status", new { status, error, summary, commandId = _j.CommandId });
        }

        private void Fail(string key, Exception e)
        {
            var msg = e.Message;
            Log.Error($"{Journal.StepNames[key]} failed", e);
            UpdateStep(key, "failed", msg);

            var undo = new List<string>();
            // Undo a partially-applied profile reassignment so the original account keeps working
            if (Journal.StepOrder.ToList().IndexOf(key) >= Journal.StepOrder.ToList().IndexOf("reassign_profile") && Cfg.InPlace && key != "verify" && key != "cleanup" && key != "post_logon")
            {
                foreach (var m in _j.Mappings)
                {
                    try { undo.Add(ProfileOps.Rollback(m, _j.SafetyDir)); }
                    catch (Exception re) { undo.Add($"could not restore {m.SourceUsername}: {re.Message}"); Log.Error("Automatic rollback failed", re); }
                }
            }
            try { ProfileOps.ClearSignInNotice(); } catch { }

            var leftDomain = _j.Get("leftDomain") == "1" && !SystemInfo.GetJoinState().EntraJoined;
            var detail = $"{Journal.StepNames[key]}: {msg}";
            if (undo.Count > 0) detail += $" | Profile restored to the original account ({string.Join("; ", undo)})";
            if (leftDomain) detail += " | The PC has left the domain but is not joined to Entra ID: sign in with the recovery admin account.";
            _j.Status = "failed";
            _j.Error = detail;
            _j.FinishedUtc = DateTime.UtcNow;
            _j.Save();
            UiStatus.Publish(_j, "failed", "Something went wrong, so the move was stopped safely. Your files have not been changed or deleted. Your IT team has been notified.");
            ReportStatus("failed", detail);
            _j.Archive();
        }

        private void Complete()
        {
            _j.Status = "succeeded";
            _j.FinishedUtc = DateTime.UtcNow;
            _j.Save();
            var summary = BuildSummary();
            ReportStatus("succeeded", null, summary);
            _j.Archive();
            Log.Info("Migration completed and verified");
            if (Cfg.PostMigration.AutoUninstallAgent) Agent.RequestSelfUninstall("Automatic removal after a successful migration");
        }

        private Dictionary<string, object> BuildSummary()
        {
            var s = new Dictionary<string, object>
            {
                ["mode"] = Cfg.InPlace ? "In place" : "Copy",
                ["accounts"] = string.Join(", ", _j.Mappings.Select(m => $"{m.SourceUsername} → {m.TargetUpn}")),
                ["duration"] = $"{(DateTime.UtcNow - _j.StartedUtc).TotalMinutes:N0} min",
                ["restarts"] = _j.RebootCount,
            };
            foreach (var k in new[] { "filesBefore", "filesAfter", "bookmarksExported", "bookmarksImported", "fullBackup", "joinedTenant", "mdm", "bitlocker", "drives", "printers" })
                if (_j.Get(k) != null) s[k] = _j.Get(k);
            return s;
        }

        private void Restart(string reason)
        {
            Log.Info($"Restarting the computer: {reason}");
            Reporter.Flush();
            Reporter.FlushLogs();
            var r = Proc.Run(Proc.Sys("shutdown.exe"), $"/r /t 30 /d p:4:1 /c \"{(_j.Get("brandName") ?? "IT").Replace("\"", "'")}: restarting to continue moving you to your work account. Please do not turn off the computer.\"", 30);
            if (!r.Ok) Log.Warn("shutdown.exe: " + r.Output);
        }

        // ------------------------------------------------------------------ steps
        private StepResult Execute(string key)
        {
            switch (key)
            {
                case "precheck": return Precheck();
                case "notify_user": return NotifyUser();
                case "recovery_admin": return RecoveryAdmin();
                case "backup_registry": return BackupRegistry();
                case "export_user_data": return ExportUserData();
                case "inventory_files": return InventoryFiles();
                case "full_backup": return FullBackup();
                case "leave_source": return LeaveSource();
                case "join_entra": return JoinEntra();
                case "restart": return RestartStep();
                case "reassign_profile": return Reassign();
                case "prepare_logon": return PrepareLogon();
                case "await_logon": return AwaitLogon();
                case "post_logon": return PostLogon();
                case "verify": return Verify();
                case "cleanup": return Cleanup();
            }
            throw new Exception("Unknown step " + key);
        }

        private StepResult Precheck()
        {
            var (ready, checks) = Readiness.Run(Cfg, _j.Payload.Mappings, hasPpkg: _j.Payload.Ppkg?.Sha256 != null, serverUrl: _portal.BaseUrl);
            Reporter.Enqueue("/api/agent/readiness", new { ready, checks });
            if (!ready) throw new Exception("Readiness check failed: " + string.Join("; ", checks.Where(c => c.Status == "fail").Select(c => $"{c.Name}: {c.Message}")));
            var warns = checks.Count(c => c.Status == "warn");
            return warns > 0 ? StepResult.Ok($"All safety checks passed ({warns} warning(s))") : StepResult.Ok("All safety checks passed");
        }

        private StepResult NotifyUser()
        {
            var ux = Cfg.UserExperience;
            var sessions = Win32.GetUserSessions();
            if (ux.ShowProgressWindow) Agent.EnsureUiInSessions(sessions);
            if (!ux.NotifyBeforeStart || ux.NotifyCountdownMinutes <= 0 || sessions.Count == 0)
                return StepResult.Ok(sessions.Count == 0 ? "No one is signed in" : "Progress window shown");

            var endsIso = _j.Get("countdownEnds");
            var ends = endsIso != null ? DateTime.Parse(endsIso).ToUniversalTime() : DateTime.UtcNow.AddMinutes(ux.NotifyCountdownMinutes);
            _j.Set("countdownEnds", ends.ToString("o"));
            var flag = Path.Combine(Paths.InboxDir, "start-now.flag");
            if (File.Exists(flag)) File.Delete(flag);
            while (DateTime.UtcNow < ends && !_stop.IsCancellationRequested)
            {
                UiStatus.Publish(_j, "countdown", "Please save your work and close your apps.", countdownEnds: ends);
                if (File.Exists(flag)) { try { File.Delete(flag); } catch { } return StepResult.Ok("User chose to start now"); }
                Thread.Sleep(2000);
            }
            _stop.ThrowIfCancellationRequested();
            return StepResult.Ok($"User was given {ux.NotifyCountdownMinutes} minute(s) notice");
        }

        private StepResult RecoveryAdmin()
        {
            if (!Cfg.Safety.CreateRecoveryAdmin) return StepResult.Skip("Turned off in profile");
            var pw = JoinOps.CreateRecoveryAdmin();
            _j.Set("recoveryAdmin", "1");
            try
            {
                _portal.Post("/api/agent/recovery-admin", new { username = JoinOps.RecoveryAdminName, password = pw }, attempts: 5);
            }
            catch (Exception e)
            {
                throw new Exception("Could not store the recovery admin password in the portal: " + e.Message);
            }
            return StepResult.Ok($"Local account .\\{JoinOps.RecoveryAdminName} created; password stored in the portal");
        }

        private StepResult BackupRegistry()
        {
            Directory.CreateDirectory(_j.SafetyDir);
            ProtectFolder(Paths.DataDir + "\\backups");
            foreach (var m in _j.Mappings) ProfileOps.BackupRegistry(m, _j.SafetyDir);
            return StepResult.Ok($"Saved to {_j.SafetyDir}");
        }

        private StepResult ExportUserData()
        {
            var notes = new List<string>();
            var totalBookmarks = 0;
            foreach (var m in _j.Mappings)
            {
                var dir = Path.Combine(_j.SafetyDir, "browsers", m.SourceSid);
                var sum = Browsers.Export(m.SourcePath, dir, Cfg.Browsers);
                totalBookmarks += Browsers.Discover(m.SourcePath).Where(b => Cfg.Browsers.For(b.BrowserKey).Enabled && b.BookmarkCount > 0).Sum(b => b.BookmarkCount);
                notes.Add($"{m.SourceUsername}: {sum.Count} browser profile(s)");

                var hive = Path.Combine(_j.SafetyDir, "hives", m.SourceSid, "NTUSER.DAT");
                try
                {
                    var settings = UserData.ReadHive(hive, m.SourcePath);
                    Fs.WriteAllTextAtomic(Path.Combine(_j.SafetyDir, $"settings-{m.SourceSid}.json"), J.Serialize(settings, true));
                    notes.Add($"{settings.Drives.Count} drive(s), {settings.Printers.Count} printer(s)");
                    _j.Set("drives", settings.Drives.Count.ToString());
                    _j.Set("printers", settings.Printers.Count.ToString());
                }
                catch (Exception e) { notes.Add($"settings not read: {e.Message}"); Log.Warn("Reading user settings: " + e.Message); }
            }
            if (Cfg.Settings.WifiProfiles)
            {
                var wifi = Path.Combine(_j.SafetyDir, "wifi");
                Directory.CreateDirectory(wifi);
                Proc.Run(Proc.Sys("netsh.exe"), $"wlan export profile folder={Proc.Quote(wifi)}", 60); // no key=clear: passwords are not written to disk
            }
            _j.Set("bookmarksExported", totalBookmarks.ToString());
            return StepResult.Ok($"{totalBookmarks} bookmarks backed up · " + string.Join(" · ", notes));
        }

        private StepResult InventoryFiles()
        {
            if (!Cfg.Safety.VerifyFileCounts) return StepResult.Skip("Turned off in profile");
            long total = 0;
            foreach (var m in _j.Mappings)
            {
                var settings = LoadSettings(m);
                var folders = UserData.DataFolders(Cfg, settings, m.SourcePath).Select(f => f.path).ToList();
                var manifest = FileWalker.Manifest(folders, TimeSpan.FromMinutes(10));
                Fs.WriteAllTextAtomic(Path.Combine(_j.SafetyDir, $"manifest-{m.SourceSid}.json"), J.Serialize(manifest, true));
                total += manifest.Values.Sum(w => w.Files);
            }
            _j.Set("filesBefore", total.ToString());
            return StepResult.Ok($"{total:N0} files counted in the selected folders");
        }

        private StepResult FullBackup()
        {
            var mode = Cfg.Safety.FullBackup;
            if (mode == "never") return StepResult.Skip("Turned off in profile");
            var root = Readiness.BackupRoot(Cfg);
            var results = new List<string>();
            var warn = false;
            foreach (var m in _j.Mappings)
            {
                var size = FileWalker.Measure(m.SourcePath, TimeSpan.FromMinutes(5), skipDir: FileWalker.IsCacheDir).Bytes;
                var free = SystemInfo.FreeBytes(root.StartsWith(@"\\") ? root : Path.GetPathRoot(root));
                var buffer = (long)Cfg.Safety.MinFreeSpaceGb * 1073741824L;
                if (free < size + buffer)
                {
                    if (mode == "always") throw new Exception($"Not enough space for the full backup ({size / 1073741824.0:N1} GB needed)");
                    results.Add($"{m.SourceUsername}: skipped (not enough space - in-place method keeps the files)");
                    warn = true;
                    continue;
                }
                var dest = Path.Combine(root, $"{Environment.MachineName}-{SafeName(m.SourceUsername)}-{_j.StartedUtc:yyyyMMdd-HHmm}");
                Directory.CreateDirectory(dest);
                if (!root.StartsWith(@"\\")) ProtectFolder(root);
                Progress("full_backup", $"Copying {m.SourceUsername}'s profile ({size / 1073741824.0:N1} GB) to {dest}");
                var (ok, msg, code) = UserData.Robocopy(m.SourcePath, dest, new[] { "*.ost", "NTUSER.DAT*", "UsrClass.dat*" }, Path.Combine(_j.SafetyDir, $"backup-{m.SourceSid}.log"), backupMode: true);
                File.WriteAllText(Path.Combine(dest, "_MIGRATION-BACKUP.txt"),
                    $"Safety copy of {m.SourcePath} ({m.SourceUsername}) taken before migrating to {m.TargetUpn} on {DateTime.Now}.\r\nMigration id: {_j.MigrationId}\r\nKeep until: {(Cfg.Safety.KeepBackupDays > 0 ? DateTime.Now.AddDays(Cfg.Safety.KeepBackupDays).ToShortDateString() : "forever")}\r\n");
                if (!ok) { warn = true; results.Add($"{m.SourceUsername}: {msg} (files in use are expected while signed in)"); }
                else results.Add($"{m.SourceUsername}: copied to {dest}");
                _j.Set("fullBackup", dest);
            }
            return warn ? StepResult.Warn(string.Join(" · ", results)) : StepResult.Ok(string.Join(" · ", results));
        }

        private StepResult LeaveSource()
        {
            var js = SystemInfo.GetJoinState();
            var did = new List<string>();
            var needReboot = false;
            var sc = Cfg.Scenario;
            if (js.DomainJoined)
            {
                if (!Cfg.Join.LeaveDomain) throw new Exception("PC is domain joined but the profile does not allow leaving the domain");
                SetSignInNotice();
                JoinOps.LeaveDomain();
                _j.Set("leftDomain", "1");
                did.Add($"left domain {js.DomainName}");
                needReboot = true;
            }
            if (js.EntraJoined)
            {
                if (!Cfg.Join.LeaveSourceEntra) throw new Exception("PC is joined to another Entra ID tenant but the profile does not allow leaving it");
                SetSignInNotice();
                JoinOps.LeaveEntra(_j.SafetyDir);
                _j.Set("leftEntra", js.EntraTenantName);
                did.Add($"left tenant {js.EntraTenantName}");
                needReboot = true;
            }
            if (did.Count == 0) return StepResult.Skip(sc == "auto" ? "Workgroup PC - nothing to leave" : "Nothing to leave");
            return needReboot ? StepResult.Reboot(string.Join(", ", did) + " - restarting") : StepResult.Ok(string.Join(", ", did));
        }

        private StepResult JoinEntra()
        {
            var js = SystemInfo.GetJoinState();
            if (!js.EntraJoined)
            {
                var ppkg = Path.Combine(Paths.PackagesDir, _j.MigrationId + ".ppkg");
                if (!File.Exists(ppkg) || !string.Equals(Fs.Sha256File(ppkg), _j.Payload.Ppkg.Sha256, StringComparison.OrdinalIgnoreCase))
                {
                    Progress("join_entra", "Downloading provisioning package");
                    _portal.Download($"/api/agent/ppkg/{_j.Payload.ProfileVersionId}", ppkg, _j.Payload.Ppkg.Sha256);
                }
                Progress("join_entra", "Applying provisioning package");
                JoinOps.InstallProvisioningPackage(ppkg);
                js = JoinOps.WaitForEntraJoin(TimeSpan.FromMinutes(Cfg.Join.WaitForJoinMinutes), m => Progress("join_entra", m));
                if (!js.EntraJoined) throw new Exception($"The PC did not join Entra ID within {Cfg.Join.WaitForJoinMinutes} minutes. Check that the provisioning package's bulk token is valid and the device limit has not been reached.");
            }
            _j.Set("joinedTenant", js.EntraTenantName);
            DeletePackage();
            return StepResult.Ok($"Joined Entra ID tenant {js.EntraTenantName}");
        }

        private StepResult RestartStep()
        {
            SetSignInNotice();
            // the profile must not be in use when it is reassigned: sign users out and restart
            var sessions = Win32.GetUserSessions();
            if (sessions.Count > 0)
            {
                UiStatus.Publish(_j, "signout", "Your computer will restart in about a minute to finish the move. Please save your work now.");
                Thread.Sleep(TimeSpan.FromSeconds(60));
            }
            return StepResult.Reboot("Restarting so the profile can be moved while no one is signed in");
        }

        private StepResult Reassign()
        {
            if (!Cfg.InPlace) return StepResult.Skip("Copy mode: files are copied after the first sign-in");
            SetSignInNotice();
            // wait briefly for profiles to be released after boot (e.g. services finishing)
            var until = DateTime.UtcNow.AddMinutes(5);
            while (_j.Mappings.Any(m => ProfileOps.IsHiveLoaded(m.SourceSid)) && DateTime.UtcNow < until) Thread.Sleep(5000);
            var loaded = _j.Mappings.Where(m => ProfileOps.IsHiveLoaded(m.SourceSid)).ToList();
            if (loaded.Count > 0)
            {
                if (_j.RebootCount < 4) return StepResult.Reboot($"{string.Join(", ", loaded.Select(m => m.SourceUsername))} still signed in - restarting again");
                throw new Exception("The old profile is still in use after restarting");
            }
            var done = new List<string>();
            foreach (var m in _j.Mappings)
            {
                ProfileOps.Reassign(m, msg => Progress("reassign_profile", $"{m.SourceUsername}: {msg}"));
                done.Add($"{m.SourceUsername} → {m.TargetUpn}");
            }
            return StepResult.Ok(string.Join(", ", done));
        }

        private StepResult PrepareLogon()
        {
            var first = _j.Mappings.First();
            if (Cfg.UserExperience.SetLastLoggedOnUser) ProfileOps.SetLastLoggedOnUser(first);
            ProfileOps.ClearSignInNotice();
            _j.Status = "awaiting_logon";
            _j.Save();
            ReportStatus("awaiting_logon");
            return StepResult.Ok($"Sign-in screen set to {first.TargetUpn}");
        }

        private StepResult AwaitLogon()
        {
            var targets = new HashSet<string>(_j.Mappings.Select(m => m.TargetSid), StringComparer.OrdinalIgnoreCase);
            var s = Win32.GetUserSessions().FirstOrDefault(x => x.UserSid != null && targets.Contains(x.UserSid));
            if (s == null) return StepResult.Wait($"Waiting for {string.Join(" or ", _j.Mappings.Select(m => m.TargetUpn))} to sign in");
            _j.Set("logonSessionId", s.SessionId.ToString());
            _j.Set("logonSid", s.UserSid);
            _j.Status = "running";
            _j.Save();
            ReportStatus("running");
            if (Cfg.UserExperience.ShowProgressWindow) Agent.EnsureUiInSessions(new List<Win32.SessionInfo> { s });
            return StepResult.Ok($"{s.UserName} signed in");
        }

        private StepResult PostLogon()
        {
            var sid = _j.Get("logonSid");
            var m = _j.Mappings.FirstOrDefault(x => x.TargetSid.Equals(sid, StringComparison.OrdinalIgnoreCase)) ?? _j.Mappings.First();
            // Resumed after a restart or sign-out: the recorded session is gone, so the helper cannot be started in it.
            // Go back to waiting for the user to sign in instead of failing a migration whose profile is already in place.
            var recordedSession = int.Parse(_j.Get("logonSessionId") ?? "-1");
            if (!Win32.GetUserSessions().Any(x => x.SessionId == recordedSession && x.UserSid != null && x.UserSid.Equals(sid, StringComparison.OrdinalIgnoreCase)))
            {
                UpdateStep("await_logon", "pending", "Waiting for the user to sign in again");
                _j.Status = "awaiting_logon";
                _j.Save();
                ReportStatus("awaiting_logon");
                return StepResult.Wait("Waiting for the user to sign in again");
            }
            var notes = new List<string>();
            var warn = false;

            // Copy mode: copy data into the brand-new profile
            if (!Cfg.InPlace)
            {
                var newPath = ProfileOps.ProfilePathFor(m.TargetSid);
                if (newPath == null || !Directory.Exists(newPath)) throw new Exception("The new profile folder was not found");
                if (ProfileOps.SamePath(newPath, m.SourcePath)) throw new Exception("Copy mode: new profile unexpectedly points at the old folder");
                var settings = LoadSettings(m);
                var excl = Cfg.Data.ExcludePatterns.Concat(new[] { "*.ost", "desktop.ini" }).ToList();
                var log = Path.Combine(_j.SafetyDir, $"copy-{m.SourceSid}.log");
                foreach (var (label, srcPath) in UserData.DataFolders(Cfg, settings, m.SourcePath))
                {
                    var rel = srcPath.StartsWith(m.SourcePath, StringComparison.OrdinalIgnoreCase) ? srcPath.Substring(m.SourcePath.Length).TrimStart('\\') : null;
                    if (rel == null) { notes.Add($"{label}: outside the profile ({srcPath}) - left in place"); continue; }
                    Progress("post_logon", $"Copying {label}");
                    var (ok, msg, _) = UserData.Robocopy(srcPath, Path.Combine(newPath, rel), excl, log, backupMode: true);
                    if (!ok) { warn = true; notes.Add($"{label}: {msg}"); }
                }
                foreach (var (label, rel) in UserData.SettingsPaths(Cfg.Settings))
                {
                    var (ok, msg, _) = UserData.Robocopy(Path.Combine(m.SourcePath, rel), Path.Combine(newPath, rel), null, log, backupMode: true);
                    if (!ok) { warn = true; notes.Add($"{label}: {msg}"); }
                }
                foreach (var bp in Browsers.Discover(m.SourcePath).Where(b => b.BrowserKey == "firefox" && Cfg.Browsers.Firefox.Enabled))
                {
                    var dest = Path.Combine(newPath, @"AppData\Roaming\Mozilla\Firefox");
                    if (!Directory.Exists(dest))
                    {
                        Progress("post_logon", "Copying Firefox profile");
                        UserData.Robocopy(Path.Combine(m.SourcePath, @"AppData\Roaming\Mozilla\Firefox"), dest, null, log, backupMode: true);
                    }
                    break;
                }
                // the copied files must belong to the new user
                ProfileOps.GrantTree(newPath, m.TargetSid);
                notes.Add("files copied into the new profile");
            }

            // Hand the user-context work (bookmarks, drives, printers, OneDrive) to a helper running as the user
            var handoff = PrepareHandoff(m);
            var sessionId = int.Parse(_j.Get("logonSessionId") ?? "0");
            Progress("post_logon", "Importing bookmarks, drives and printers");
            var resultFile = Path.Combine(handoff, "result.json");
            if (File.Exists(resultFile)) File.Delete(resultFile);
            try { Win32.StartInSession(sessionId, Paths.ExePath, $"postlogon \"{handoff}\""); }
            catch (Exception e) { throw new Exception("Could not start the sign-in helper: " + e.Message); }

            var deadline = DateTime.UtcNow.AddMinutes(20);
            while (!File.Exists(resultFile) && DateTime.UtcNow < deadline && !_stop.IsCancellationRequested) Thread.Sleep(3000);
            _stop.ThrowIfCancellationRequested();
            if (!File.Exists(resultFile)) return StepResult.Warn("The sign-in helper did not report back within 20 minutes. " + string.Join(" · ", notes));
            if (!OwnedBy(resultFile, m.TargetSid) && !OwnedBy(resultFile, "S-1-5-18")) throw new Exception("Sign-in helper result has an unexpected owner");
            var res = Newtonsoft.Json.Linq.JObject.Parse(File.ReadAllText(resultFile));
            foreach (var line in res["lines"] ?? new Newtonsoft.Json.Linq.JArray()) notes.Add((string)line);
            if ((bool?)res["warnings"] == true) warn = true;
            if (res["bookmarksImported"] != null) _j.Set("bookmarksImported", (string)res["bookmarksImported"]);
            return warn ? StepResult.Warn(string.Join(" · ", notes)) : StepResult.Ok(string.Join(" · ", notes));
        }

        private StepResult Verify()
        {
            var problems = new List<string>();
            var warnings = new List<string>();
            var info = new List<string>();

            var js = SystemInfo.GetJoinState();
            if (!js.EntraJoined) problems.Add("PC is not joined to Entra ID");
            else info.Add($"Entra ID joined ({js.EntraTenantName})");

            if (Cfg.Join.RequireMdmEnrollment)
            {
                Progress("verify", "Checking Intune enrollment");
                if (JoinOps.WaitForMdm(TimeSpan.FromMinutes(10))) { info.Add("Intune enrolled"); _j.Set("mdm", "enrolled"); }
                else { problems.Add("PC is not showing as enrolled in Intune"); _j.Set("mdm", "not enrolled"); }
            }

            long after = 0, before = 0;
            foreach (var m in _j.Mappings)
            {
                var target = ProfileOps.ProfilePathFor(m.TargetSid);
                if (Cfg.InPlace)
                {
                    if (!ProfileOps.SamePath(target, m.SourcePath)) problems.Add($"{m.TargetUpn} is not using the migrated profile ({target ?? "none"})");
                    if (!HasAce(m.SourcePath, m.TargetSid)) problems.Add($"{m.TargetUpn} does not have access to {m.SourcePath}");
                }
                if (!Cfg.Safety.VerifyFileCounts) continue;
                var mf = Path.Combine(_j.SafetyDir, $"manifest-{m.SourceSid}.json");
                if (!File.Exists(mf)) continue;
                var manifest = J.Deserialize<Dictionary<string, WalkResult>>(File.ReadAllText(mf));
                foreach (var kv in manifest)
                {
                    var srcPath = kv.Key;
                    var checkPath = srcPath;
                    if (!Cfg.InPlace && target != null && srcPath.StartsWith(m.SourcePath, StringComparison.OrdinalIgnoreCase))
                        checkPath = target + srcPath.Substring(m.SourcePath.TrimEnd('\\').Length);
                    var now = FileWalker.Measure(checkPath, TimeSpan.FromMinutes(10));
                    before += kv.Value.Files;
                    after += now.Files;
                    var expected = Cfg.InPlace ? kv.Value.Files : kv.Value.Files - kv.Value.CloudOnly;
                    if (now.Files < expected)
                        warnings.Add($"{Path.GetFileName(srcPath)}: {expected - now.Files} fewer files than before ({now.Files} vs {expected}){(Cfg.InPlace ? " - the original folder is untouched, so the user may have deleted them" : "")}");
                }
            }
            if (Cfg.Safety.VerifyFileCounts) { _j.Set("filesAfter", after.ToString()); info.Add($"{after:N0} files present ({before:N0} before)"); }

            if (Cfg.PostMigration.EscrowBitLocker)
            {
                try { var b = JoinOps.EscrowBitLocker(); _j.Set("bitlocker", b); info.Add(b); }
                catch (Exception e) { warnings.Add("BitLocker key backup: " + e.Message); }
            }

            if (problems.Count > 0) throw new Exception(string.Join("; ", problems));
            var msg = string.Join(" · ", info.Concat(warnings));
            return warnings.Count > 0 ? StepResult.Warn(msg) : StepResult.Ok(msg);
        }

        private StepResult Cleanup()
        {
            var notes = new List<string>();
            ProfileOps.ClearSignInNotice();
            DeletePackage();
            if (_j.Get("recoveryAdmin") == "1" && Cfg.PostMigration.CleanupRecoveryAdmin)
            {
                JoinOps.RemoveRecoveryAdmin();
                try { _portal.Post("/api/agent/recovery-admin", new { username = JoinOps.RecoveryAdminName, password = (string)null }); } catch { }
                notes.Add("recovery admin removed");
            }
            if (Cfg.PostMigration.RemoveOldCachedAccounts)
            {
                foreach (var m in _j.Mappings)
                {
                    try
                    {
                        using (var h = SystemInfo.Hklm)
                            h.DeleteSubKeyTree($@"{SystemInfo.ProfileListKey}\{m.SourceSid}{ProfileOps.MigratedSuffix}", false);
                        notes.Add($"old sign-in entry for {m.SourceUsername} removed (backup kept)");
                    }
                    catch (Exception e) { Log.Warn("Removing old registration: " + e.Message); }
                }
            }
            var handoffRoot = Path.Combine(Paths.DataDir, "handoff");
            try { if (Directory.Exists(handoffRoot)) Directory.Delete(handoffRoot, true); } catch { }
            notes.Add($"safety backup kept in {_j.SafetyDir}");
            UiStatus.Publish(_j, "done", Cfg.UserExperience.CompletionMessage, BuildSummary().Select(kv => $"{kv.Key}: {kv.Value}"));
            return StepResult.Ok(string.Join(" · ", notes));
        }

        // ------------------------------------------------------------------ helpers
        private void SetSignInNotice()
        {
            if (!Cfg.UserExperience.BlockSignInDuringMigration) return;
            ProfileOps.SetSignInNotice($"{_j.Get("brandName") ?? "IT"}: migration in progress",
                "This computer is being moved to your work account. Please do not sign in until this message has gone - the computer may restart by itself. Your files are safe.");
        }

        private UserSettingsExport LoadSettings(UserMapping m)
        {
            var f = Path.Combine(_j.SafetyDir, $"settings-{m.SourceSid}.json");
            return File.Exists(f) ? J.Deserialize<UserSettingsExport>(File.ReadAllText(f)) : null;
        }

        private string PrepareHandoff(UserMapping m)
        {
            var dir = Path.Combine(Paths.DataDir, "handoff", m.TargetSid);
            Directory.CreateDirectory(dir);
            // only SYSTEM, Administrators and the new user can see their own hand-off
            var sec = new DirectorySecurity();
            sec.SetAccessRuleProtection(true, false);
            sec.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-5-18"), FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            sec.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-5-32-544"), FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            sec.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(m.TargetSid), FileSystemRights.Modify, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(dir, sec);

            var browsersSrc = Path.Combine(_j.SafetyDir, "browsers", m.SourceSid);
            var bookmarks = new List<object>();
            if (Directory.Exists(browsersSrc) && Cfg.Browsers.ImportIntoNewProfile)
            {
                foreach (var f in Directory.GetFiles(browsersSrc, "Bookmarks.json", SearchOption.AllDirectories))
                {
                    var profileDir = Path.GetFileName(Path.GetDirectoryName(f));
                    var browser = Path.GetFileName(Path.GetDirectoryName(Path.GetDirectoryName(f)));
                    var copy = Path.Combine(dir, $"{browser}-{profileDir}-Bookmarks.json");
                    File.Copy(f, copy, true);
                    bookmarks.Add(new { browser, profile = profileDir, file = copy });
                }
            }
            var settings = LoadSettings(m) ?? new UserSettingsExport();
            var plan = new
            {
                migrationId = _j.MigrationId,
                targetUpn = m.TargetUpn,
                inPlace = Cfg.InPlace,
                bookmarks,
                drives = Cfg.Settings.MappedDrives ? settings.Drives : new List<MappedDrive>(),
                printers = Cfg.Settings.Printers ? settings.Printers : new List<string>(),
                defaultPrinter = Cfg.Settings.DefaultPrinter ? settings.DefaultPrinter : null,
                setupOneDrive = Cfg.PostMigration.SetupOneDrive,
            };
            Fs.WriteAllTextAtomic(Path.Combine(dir, "plan.json"), J.Serialize(plan, true));
            return dir;
        }

        private static bool OwnedBy(string file, string sid)
        {
            try { return File.GetAccessControl(file).GetOwner(typeof(SecurityIdentifier)).Value.Equals(sid, StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        }

        private static bool HasAce(string path, string sid)
        {
            try
            {
                var acl = Directory.GetAccessControl(path);
                foreach (FileSystemAccessRule r in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                    if (r.IdentityReference.Value.Equals(sid, StringComparison.OrdinalIgnoreCase) && r.AccessControlType == AccessControlType.Allow) return true;
            }
            catch { }
            return false;
        }

        private void DeletePackage()
        {
            // the package contains an enrollment token - never leave it lying around
            try { foreach (var f in Directory.GetFiles(Paths.PackagesDir, "*.ppkg")) File.Delete(f); } catch { }
        }

        public static void ProtectFolder(string dir)
        {
            try
            {
                Directory.CreateDirectory(dir);
                var sec = new DirectorySecurity();
                sec.SetAccessRuleProtection(true, false);
                sec.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-5-18"), FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                sec.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-5-32-544"), FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                Directory.SetAccessControl(dir, sec);
            }
            catch (Exception e) { Log.Debug($"protect {dir}: {e.Message}"); }
        }

        private static string SafeName(string s) => string.Concat((s ?? "user").Split('\\').Last().Select(c => char.IsLetterOrDigit(c) || c == '.' || c == '-' ? c : '_'));

        // ------------------------------------------------------------------ rollback (portal command)
        public static string RollbackMigration(Journal j)
        {
            Log.CurrentMigrationId = j.MigrationId;
            var notes = new List<string>();
            if (j.Payload.Profile.InPlace)
                foreach (var m in j.Payload.Mappings.Where(x => x.Enabled))
                    notes.Add(ProfileOps.Rollback(m, j.SafetyDir));
            else notes.Add("Copy mode: the original profile was never changed; the copied files in the new profile are left in place");
            try { ProfileOps.ClearSignInNotice(); } catch { }
            using (var k = SystemInfo.Hklm.CreateSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Authentication\LogonUI"))
            {
                var f = Path.Combine(j.SafetyDir, "registry", "LogonUI.reg");
                if (File.Exists(f)) try { RegistryUtil.Import(f); } catch { }
            }
            if (j.Get("leftDomain") == "1") notes.Add("The PC left the domain during migration - re-join it to the domain manually if needed");
            j.Status = "rolled_back";
            j.FinishedUtc = DateTime.UtcNow;
            j.Archive();
            return string.Join(" · ", notes);
        }
    }
}
