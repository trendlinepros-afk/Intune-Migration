using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using MigrationAgent.Core;

namespace MigrationAgent.Migration
{
    internal sealed class StepState
    {
        public string Status { get; set; } = "pending"; // pending | running | succeeded | warning | failed | skipped
        public string Message { get; set; } = "";
        public DateTime? StartedUtc { get; set; }
        public DateTime? FinishedUtc { get; set; }
    }

    /// <summary>
    /// Durable record of a migration in progress. Written to disk after every step so the migration
    /// resumes exactly where it stopped after a restart, crash or power cut.
    /// </summary>
    internal sealed class Journal
    {
        public string MigrationId { get; set; }
        public string CommandId { get; set; }
        public StartMigrationPayload Payload { get; set; }
        public string Status { get; set; } = "running"; // running | awaiting_logon | succeeded | failed | rolled_back
        public string Error { get; set; }
        public Dictionary<string, StepState> Steps { get; set; } = new Dictionary<string, StepState>();
        public Dictionary<string, string> Data { get; set; } = new Dictionary<string, string>();
        public string RebootAfterStep { get; set; }
        public int RebootCount { get; set; }
        public DateTime StartedUtc { get; set; } = DateTime.UtcNow;
        public DateTime? FinishedUtc { get; set; }

        public static readonly string[] StepOrder =
        {
            "precheck", "notify_user", "recovery_admin", "backup_registry", "export_user_data", "inventory_files", "full_backup",
            "leave_source", "join_entra", "restart", "reassign_profile", "prepare_logon", "await_logon", "post_logon", "verify", "cleanup",
        };

        public static readonly Dictionary<string, string> StepNames = new Dictionary<string, string>
        {
            ["precheck"] = "Final safety checks", ["notify_user"] = "Notify user", ["recovery_admin"] = "Create recovery admin account",
            ["backup_registry"] = "Back up profile registry", ["export_user_data"] = "Export bookmarks & settings", ["inventory_files"] = "Count files for verification",
            ["full_backup"] = "Full profile backup", ["leave_source"] = "Leave old domain / tenant", ["join_entra"] = "Join Entra ID & enroll in Intune",
            ["restart"] = "Restart computer", ["reassign_profile"] = "Move profile to new account", ["prepare_logon"] = "Prepare first sign-in",
            ["await_logon"] = "Waiting for user to sign in", ["post_logon"] = "Import bookmarks, drives & printers", ["verify"] = "Verify nothing was lost",
            ["cleanup"] = "Clean up",
        };

        public bool IsActive => Status == "running" || Status == "awaiting_logon";
        public string SafetyDir => Paths.SafetyDir(MigrationId);
        public StepState Step(string key) => Steps.TryGetValue(key, out var s) ? s : (Steps[key] = new StepState());
        public string NextStep => StepOrder.FirstOrDefault(k => !new[] { "succeeded", "warning", "skipped" }.Contains(Step(k).Status));
        public IEnumerable<UserMapping> Mappings => Payload.Mappings.Where(m => m.Enabled);

        private static readonly object Gate = new object();

        public void Save()
        {
            lock (Gate) Fs.WriteAllTextAtomic(Paths.JournalFile, J.Serialize(this, true));
        }

        public static Journal Load()
        {
            for (var i = 0; ; i++)
            {
                if (!File.Exists(Paths.JournalFile)) return null;
                try { return J.Deserialize<Journal>(File.ReadAllText(Paths.JournalFile)); }
                catch (IOException) when (i < 10) { System.Threading.Thread.Sleep(100 * (i + 1)); } // being replaced right now
                catch (Exception e)
                {
                    Log.Error("Migration journal could not be read", e);
                    return null;
                }
            }
        }

        /// <summary>Move a finished journal into its safety folder (kept for rollback and audit).</summary>
        public void Archive()
        {
            lock (Gate)
            {
                Directory.CreateDirectory(SafetyDir);
                Fs.WriteAllTextAtomic(Path.Combine(SafetyDir, "journal.json"), J.Serialize(this, true));
                if (File.Exists(Paths.JournalFile)) File.Delete(Paths.JournalFile);
            }
        }

        public static Journal LoadArchived(string migrationId)
        {
            var f = Path.Combine(Paths.SafetyDir(migrationId), "journal.json");
            if (File.Exists(f)) return J.Deserialize<Journal>(File.ReadAllText(f));
            var live = Load();
            return live?.MigrationId == migrationId ? live : null;
        }

        public void Set(string key, string value) { Data[key] = value; Save(); }
        public string Get(string key) => Data.TryGetValue(key, out var v) ? v : null;
    }
}
