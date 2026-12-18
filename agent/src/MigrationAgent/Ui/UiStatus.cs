using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using MigrationAgent.Core;
using MigrationAgent.Migration;

namespace MigrationAgent.Ui
{
    internal sealed class UiStep
    {
        public string Key { get; set; }
        public string Name { get; set; }
        public string Status { get; set; }
        public string Message { get; set; }
    }

    /// <summary>The state the end-user progress window displays. Written by the service, read by the window.</summary>
    internal sealed class UiStatus
    {
        public string MigrationId { get; set; }
        public string BrandName { get; set; } = "IT Support";
        public string BrandColor { get; set; } = "#2563eb";
        public string SupportText { get; set; } = "";
        public string Phase { get; set; } = "running"; // countdown | running | signout | waiting_logon | post_logon | done | failed | rolled_back
        public DateTime? CountdownEndsUtc { get; set; }
        public string Headline { get; set; } = "Moving you to your work account";
        public string Message { get; set; } = "";
        public List<UiStep> Steps { get; set; } = new List<UiStep>();
        public List<string> Notices { get; set; } = new List<string>();
        public string CompletionMessage { get; set; } = "";
        public List<string> Summary { get; set; } = new List<string>();
        public DateTime UpdatedUtc { get; set; } = DateTime.UtcNow;

        // steps the user does not need to see
        private static readonly HashSet<string> Hidden = new HashSet<string> { "recovery_admin", "inventory_files", "await_logon" };

        public static void Publish(Journal j, string phase, string message = null, IEnumerable<string> summary = null, DateTime? countdownEnds = null)
        {
            try
            {
                var brand = j.Get("brandName") ?? "IT Support";
                var s = new UiStatus
                {
                    MigrationId = j.MigrationId,
                    BrandName = brand,
                    BrandColor = j.Get("brandColor") ?? "#2563eb",
                    SupportText = j.Get("supportText") ?? "",
                    Phase = phase,
                    CountdownEndsUtc = countdownEnds,
                    Message = message ?? "",
                    CompletionMessage = j.Payload?.Profile?.UserExperience?.CompletionMessage ?? "",
                    Steps = Journal.StepOrder.Where(k => !Hidden.Contains(k)).Select(k => new UiStep { Key = k, Name = Journal.StepNames[k], Status = j.Step(k).Status, Message = j.Step(k).Message }).ToList(),
                    Notices = new List<string>
                    {
                        "Please save your work. Your computer will restart during the move.",
                        "All your files stay on this computer. Nothing is deleted.",
                        "Saved website passwords in Edge or Chrome are not moved. Turn on browser sync to keep them.",
                        "You will need to set up your Windows Hello PIN again.",
                    },
                    Summary = summary?.ToList() ?? new List<string>(),
                    UpdatedUtc = DateTime.UtcNow,
                };
                Fs.WriteAllTextAtomic(Paths.UiStatusFile, J.Serialize(s, true));
            }
            catch (Exception e) { Log.Debug("ui status: " + e.Message); }
        }

        public static UiStatus Read()
        {
            try { return File.Exists(Paths.UiStatusFile) ? J.Deserialize<UiStatus>(File.ReadAllText(Paths.UiStatusFile)) : null; }
            catch { return null; }
        }
    }
}
