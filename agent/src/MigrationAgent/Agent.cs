using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using MigrationAgent.Core;
using MigrationAgent.Migration;
using MigrationAgent.Native;
using Newtonsoft.Json.Linq;

namespace MigrationAgent
{
    /// <summary>The service's main loop: enroll, heartbeat, run commands, resume migrations, self-update.</summary>
    internal static class Agent
    {
        private static PortalClient _portal;
        private static AgentConfig _cfg;
        private static Thread _worker;
        private static readonly object WorkerGate = new object();
        private static volatile bool _uninstallRequested;
        private static string _uninstallReason;
        private static readonly AutoResetEvent Wake = new AutoResetEvent(false);
        private static DateTime _lastInventory = DateTime.MinValue;

        public static void Run(CancellationToken stop)
        {
            Paths.EnsureDirs();
            Log.Info($"Migration agent {Paths.Version} starting");
            Win32.EnableBackupRestorePrivileges();

            _cfg = EnrollUntilDone(stop);
            if (_cfg == null) return;
            _portal = new PortalClient(_cfg.ServerUrl, _cfg.DeviceId, _cfg.AgentKey);
            Reporter.Client = _portal;

            // Resume an interrupted migration first - nothing else matters more.
            var journal = Journal.Load();
            if (journal != null && journal.IsActive)
            {
                Log.Info($"Resuming migration {journal.MigrationId} at step '{journal.NextStep}'");
                StartWorker(() => new MigrationRunner(journal, _portal, stop).Run());
            }
            else if (journal != null)
            {
                journal.Archive();
            }

            var poll = 30;
            while (!stop.IsCancellationRequested)
            {
                try
                {
                    Reporter.Flush();
                    Reporter.FlushLogs();
                    var hb = Heartbeat();
                    poll = Math.Max(5, Math.Min(300, hb.PollSeconds));
                    foreach (var c in hb.Commands) Handle(c, stop);
                    if (hb.Update != null && !Busy) SelfUpdate(hb.Update);
                    MaybeInventory(stop);
                    ResumeIfLoggedOn(stop);
                    ResumeIfStalled(stop);
                }
                catch (PortalException e) when (e.Status == 401)
                {
                    Log.Error("The portal no longer accepts this agent's credentials (it may have been removed). Waiting.");
                    poll = 300;
                }
                catch (Exception e)
                {
                    Log.Debug("Heartbeat failed: " + e.Message);
                }
                // never remove the agent (and its journal) in the middle of a migration, e.g. while waiting for the user to sign in
                if (_uninstallRequested && !Busy && Journal.Load()?.IsActive != true) { Uninstaller.Begin(_cfg, _uninstallReason); return; }
                var interval = MigrationWaitingForLogon ? 5 : poll;
                WaitHandle.WaitAny(new[] { stop.WaitHandle, Wake }, TimeSpan.FromSeconds(interval));
            }
            Log.Info("Agent stopping");
        }

        public static bool Busy
        {
            get { lock (WorkerGate) return _worker != null && _worker.IsAlive; }
        }

        private static bool MigrationWaitingForLogon
        {
            get { var j = Journal.Load(); return j != null && j.Status == "awaiting_logon"; }
        }

        // ---------------------------------------------------------------- enrollment
        private static AgentConfig EnrollUntilDone(CancellationToken stop)
        {
            var cfg = AgentConfig.Load();
            if (cfg?.DeviceId != null && cfg.ProtectedKey != null) return cfg;
            var delay = 15;
            while (!stop.IsCancellationRequested)
            {
                var info = EnrollInfo.Load();
                if (info == null)
                {
                    Log.Error($"Not enrolled and no enrollment file found at {Paths.EnrollFile}. Reinstall the agent with the script from the portal.");
                    stop.WaitHandle.WaitOne(TimeSpan.FromMinutes(5));
                    continue;
                }
                try
                {
                    var client = new PortalClient(info.ServerUrl);
                    var res = client.Post("/api/agent/register", new { enrollmentToken = info.EnrollmentToken, profileId = info.ProfileId, hardware = SystemInfo.Hardware() });
                    cfg = new AgentConfig { ServerUrl = info.ServerUrl, DeviceId = (string)res["deviceId"], TenantName = (string)res["tenantName"] };
                    cfg.AgentKey = (string)res["agentKey"];
                    cfg.Save();
                    File.Delete(Paths.EnrollFile); // the enrollment token is no longer needed on this PC
                    Log.Info($"Registered with the portal as device {cfg.DeviceId} ({cfg.TenantName})");
                    return cfg;
                }
                catch (Exception e)
                {
                    Log.Warn($"Registration failed: {e.Message}. Retrying in {delay}s");
                    stop.WaitHandle.WaitOne(TimeSpan.FromSeconds(delay));
                    delay = Math.Min(300, delay * 2);
                }
            }
            return null;
        }

        private static HeartbeatResponse Heartbeat()
        {
            var j = Journal.Load();
            var js = SystemInfo.GetJoinState();
            var res = _portal.Post("/api/agent/heartbeat", new
            {
                agentVersion = Paths.Version,
                hostname = Environment.MachineName,
                joinType = js.Type,
                domainName = js.DisplayName,
                busy = Busy || (j != null && j.IsActive),
                activeMigrationId = j != null && j.IsActive ? j.MigrationId : null,
            }, attempts: 1);
            return J.Convert<HeartbeatResponse>(res) ?? new HeartbeatResponse();
        }

        // ---------------------------------------------------------------- commands
        private static HashSet<string> LoadProcessed()
        {
            try { return File.Exists(Paths.ProcessedCommandsFile) ? new HashSet<string>(J.Deserialize<List<string>>(File.ReadAllText(Paths.ProcessedCommandsFile))) : new HashSet<string>(); }
            catch { return new HashSet<string>(); }
        }

        private static void MarkProcessed(string id)
        {
            var set = LoadProcessed();
            set.Add(id);
            Fs.WriteAllTextAtomic(Paths.ProcessedCommandsFile, J.Serialize(set.Skip(Math.Max(0, set.Count - 500)).ToList()));
        }

        private static void Handle(Command c, CancellationToken stop)
        {
            if (LoadProcessed().Contains(c.Id))
            {
                Ack(c.Id); // re-delivered: tell the portal again
                return;
            }
            Log.Info($"Command received: {c.Type}");
            switch (c.Type)
            {
                case "readiness_check":
                    if (Busy) { Fail(c.Id, "Agent is busy"); MarkProcessed(c.Id); return; }
                    MarkProcessed(c.Id);
                    StartWorker(() => RunReadiness(c));
                    break;

                case "start_migration":
                {
                    var existing = Journal.Load();
                    if (existing != null && existing.IsActive && existing.MigrationId == (string)c.Payload?["migrationId"])
                    {
                        MarkProcessed(c.Id); // re-delivered after a crash between saving the journal and acknowledging: it is already running
                        Ack(c.Id);
                        return;
                    }
                    if (existing != null && existing.IsActive) { Fail(c.Id, "Another migration is already running on this computer"); MarkProcessed(c.Id); return; }
                    if (Busy) { return; } // try again on next heartbeat (e.g. a readiness check is still running)
                    var payload = J.Convert<StartMigrationPayload>(c.Payload);
                    var j = new Journal { MigrationId = payload.MigrationId, CommandId = c.Id, Payload = payload };
                    foreach (var k in Journal.StepOrder) j.Step(k);
                    j.Data["brandName"] = payload.Branding?.Name ?? "IT Support";
                    j.Data["brandColor"] = payload.Branding?.Color ?? "#2563eb";
                    j.Data["supportText"] = payload.Branding?.SupportText ?? "";
                    j.Save();             // persisted before acknowledging: a crash now still resumes the migration
                    MarkProcessed(c.Id);
                    Ack(c.Id);
                    StartWorker(() => new MigrationRunner(j, _portal, stop).Run());
                    break;
                }

                case "rollback":
                {
                    if (Busy) return;
                    MarkProcessed(c.Id);
                    var migrationId = (string)c.Payload?["migrationId"];
                    StartWorker(() =>
                    {
                        Log.CurrentMigrationId = migrationId;
                        try
                        {
                            var j = Journal.LoadArchived(migrationId) ?? throw new Exception("No local record of that migration was found on this computer");
                            var msg = MigrationRunner.RollbackMigration(j);
                            Log.Info("Rollback complete: " + msg);
                            Reporter.Enqueue($"/api/agent/migrations/{migrationId}/status", new { status = "rolled_back", error = (string)null, summary = new { rollback = msg }, commandId = c.Id });
                        }
                        catch (Exception e)
                        {
                            Log.Error("Rollback failed", e);
                            Reporter.Enqueue($"/api/agent/commands/{c.Id}/result", new { status = "failed", message = e.Message });
                        }
                    });
                    break;
                }

                case "uninstall":
                    MarkProcessed(c.Id);
                    Ack(c.Id);
                    RequestSelfUninstall("Removed from the portal");
                    break;

                default:
                    MarkProcessed(c.Id);
                    Fail(c.Id, "Unknown command " + c.Type);
                    break;
            }
        }

        private static void RunReadiness(Command c)
        {
            try
            {
                var p = J.Convert<ReadinessPayload>(c.Payload) ?? new ReadinessPayload();
                Log.Info("Running readiness check");
                try { SendInventory(); } catch (Exception e) { Log.Debug("inventory: " + e.Message); }
                var (ready, checks) = Readiness.Run(p.Profile, p.Mappings, p.HasPpkg, _cfg.ServerUrl);
                Reporter.Enqueue("/api/agent/readiness", new { ready, checks, commandId = c.Id });
                Log.Info($"Readiness check finished: {(ready ? "ready" : "not ready")}");
            }
            catch (Exception e)
            {
                Log.Error("Readiness check failed", e);
                Fail(c.Id, e.Message);
            }
        }

        private static void Ack(string id) { try { _portal.Post($"/api/agent/commands/{id}/result", new { status = "acknowledged" }); } catch { } }
        private static void Fail(string id, string msg) => Reporter.Enqueue($"/api/agent/commands/{id}/result", new { status = "failed", message = msg });

        private static void StartWorker(Action a)
        {
            lock (WorkerGate)
            {
                if (_worker != null && _worker.IsAlive) throw new InvalidOperationException("worker busy");
                _worker = new Thread(() =>
                {
                    try { a(); }
                    catch (Exception e) { Log.Error("Background task crashed", e); }
                    finally { Wake.Set(); }
                }) { IsBackground = true, Name = "agent-worker" };
                _worker.Start();
            }
        }

        /// <summary>Called by the main loop: once the new user signs in, continue the waiting migration.</summary>
        private static void ResumeIfLoggedOn(CancellationToken stop)
        {
            if (Busy) return;
            var j = Journal.Load();
            if (j == null || j.Status != "awaiting_logon") return;
            var targets = new HashSet<string>(j.Mappings.Select(m => m.TargetSid), StringComparer.OrdinalIgnoreCase);
            if (Win32.GetUserSessions().Any(s => s.UserSid != null && targets.Contains(s.UserSid)))
                StartWorker(() => new MigrationRunner(j, _portal, stop).Run());
        }

        /// <summary>Safety net: an active migration with no worker running (e.g. a restart that has not happened yet) is picked up again.</summary>
        private static void ResumeIfStalled(CancellationToken stop)
        {
            if (Busy) return;
            var j = Journal.Load();
            if (j == null || j.Status != "running") return;
            StartWorker(() => new MigrationRunner(j, _portal, stop).Run());
        }

        // ---------------------------------------------------------------- inventory
        private static void MaybeInventory(CancellationToken stop)
        {
            if (Busy || DateTime.UtcNow - _lastInventory < TimeSpan.FromHours(6)) return;
            _lastInventory = DateTime.UtcNow;
            StartWorker(SendInventory);
        }

        private static void SendInventory()
        {
            var inv = SystemInfo.Inventory(computeSizes: true);
            _portal.Post("/api/agent/inventory", inv);
            Log.Debug("Inventory sent");
        }

        // ---------------------------------------------------------------- UI
        public static void EnsureUiInSessions(List<Win32.SessionInfo> sessions)
        {
            foreach (var s in sessions)
            {
                try
                {
                    var running = Process.GetProcessesByName("MigrationAgent").Any(p => { try { return p.SessionId == s.SessionId; } catch { return false; } });
                    if (!running) Win32.StartInSession(s.SessionId, Paths.ExePath, "ui");
                }
                catch (Exception e) { Log.Debug($"Could not show progress window in session {s.SessionId}: {e.Message}"); }
            }
        }

        // ---------------------------------------------------------------- update / uninstall
        public static void RequestSelfUninstall(string reason)
        {
            _uninstallRequested = true;
            _uninstallReason = reason;
            Wake.Set();
        }

        private static void SelfUpdate(UpdateInfo u)
        {
            try
            {
                if (Journal.Load()?.IsActive == true) return; // never update during a migration
                Log.Info($"Updating agent {Paths.Version} → {u.Version}");
                var zip = Path.Combine(Paths.UpdatesDir, $"{u.Version}.zip");
                _portal.Download(u.Url, zip, u.Sha256);
                Updater.Begin(zip, u.Version);
            }
            catch (Exception e) { Log.Warn("Self-update failed: " + e.Message); }
        }
    }
}
